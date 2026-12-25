using System.Globalization;
using System.Net;
using System.Text.Json;
using Dapper;
using MimeKit;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    internal const string InvoiceEmailEvent = "CLIENT_BILLING.INVOICE_SEND";
    internal const string InvoiceEmailPending = "InvoicePending";
    internal const string InvoiceEmailRetry = "InvoiceRetry";
    private const string InvoiceMailResource = "ClientBillingInvoice";
    private const string SealedInvoiceMailResource = "SealedClientBillingInvoice";

    private static string ClientEmailAddress(string? value) =>
        !string.IsNullOrWhiteSpace(value) && value.IndexOfAny(['\r','\n']) < 0 && MailboxAddress.TryParse(value, out var mailbox)
            ? mailbox.Address : "";

    private async Task<(ClientInvoiceEmailOptions Options, long InvoiceId)> ReadInvoiceEmailOptionsAsync(MySqlConnection db, MySqlTransaction? tx, int clientId, string month, int? regionId)
    {
        var email = await db.QuerySingleOrDefaultAsync<string>(
            "SELECT COALESCE(Email,'') FROM clients WHERE Id=@clientId AND IsActive=TRUE" + (tx is null ? "" : " FOR UPDATE"),
            new { clientId }, tx) ?? throw new KeyNotFoundException("Select an active client.");
        var invoice = await db.QuerySingleOrDefaultAsync<(long Id, string? RegionEmail)>("""
            SELECT Id,JSON_UNQUOTE(JSON_EXTRACT(SnapshotJson,'$.template.regionEmail')) RegionEmail FROM client_billing_invoices
            WHERE ClientId=@clientId AND PayrollMonth=@month AND WorkLocationId <=> @regionId AND SnapshotJson IS NOT NULL
                AND Status IN ('Issued','Sent','Approved','Posted','Partially paid','Paid')
            """, new { clientId, month, regionId }, tx);
        if (invoice.Id == 0) throw new InvalidOperationException("Issue the invoice for this billing scope and month before emailing it.");

        var delivery = await db.QueryFirstOrDefaultAsync<NotificationQueueItem>("""
            SELECT Id,Status,ResourceType,ToJson,CcJson FROM notification_queue WHERE ClientId=@clientId AND EventCode=@evt
              AND ResourceType IN (@plain,@sealedResource) AND ResourceId=@resourceId AND RuleId IS NULL ORDER BY Id LIMIT 1
            """, new { clientId, resourceId = invoice.Id.ToString(CultureInfo.InvariantCulture), evt = InvoiceEmailEvent,
                plain = InvoiceMailResource, sealedResource = SealedInvoiceMailResource }, tx);
        var smtp = await db.QueryFirstOrDefaultAsync<NotificationSmtpSetting>("""
            SELECT FromEmail,FromName,IsEnabled,DeliveryPaused,Host FROM notification_smtp_settings WHERE Id=1
            """, transaction: tx);
        var recipient = ClientEmailAddress(regionId.HasValue ? invoice.RegionEmail : email);
        var organization = delivery == null ? await OrganizationRepository.GetInvoiceIssuerAsync(db, tx, false) : null;
        var previousCc = delivery == null ? await db.QueryFirstOrDefaultAsync<string>("""
            SELECT q.CcJson FROM notification_queue q JOIN client_billing_invoices i ON i.Id=CAST(q.ResourceId AS UNSIGNED) AND i.ClientId=q.ClientId
            WHERE q.ClientId=@clientId AND q.EventCode=@evt AND q.RuleId IS NULL AND i.WorkLocationId <=> @regionId
                AND q.ResourceType IN (@plain,@sealedResource) AND q.Status IN ('Sent','Delivered')
            ORDER BY q.Id DESC LIMIT 1
            """, new { clientId, regionId, evt = InvoiceEmailEvent, plain = InvoiceMailResource, sealedResource = SealedInvoiceMailResource }, tx) : null;
        var suggestedCc = new[] { organization?.BillingEmail, organization?.SecondaryBillingEmail }
            .Concat(JsonSerializer.Deserialize<string[]>(previousCc ?? "[]") ?? []).Select(ClientEmailAddress)
            .Where(address => address.Length > 0 && !address.Equals(recipient, StringComparison.OrdinalIgnoreCase))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var reason = delivery is not null ? "An email has already been queued for this invoice."
            : recipient.Length == 0 ? regionId.HasValue ? "The issued invoice has no regional billing email." : "Enter a valid email for this client in Settings → Clients."
            : configuration.GetValue<bool>("OutboundDelivery:Suppressed") ? "Outbound delivery is suppressed for this application instance."
            : smtp is not { IsEnabled: true, DeliveryPaused: false } || string.IsNullOrWhiteSpace(smtp.Host) || ClientEmailAddress(smtp.FromEmail).Length == 0
                ? "Configure or resume the existing sender profile in Email settings." : "";
        var receipt = delivery is null ? null : new ClientInvoiceEmailReceipt(delivery.Id, delivery.Status switch
        {
            InvoiceEmailPending => "Pending",
            InvoiceEmailRetry => "Retry",
            _ => delivery.Status
        }, JsonSerializer.Deserialize<string[]>(delivery.ToJson)?.SingleOrDefault() ?? "", delivery.ResourceType == SealedInvoiceMailResource,
            JsonSerializer.Deserialize<string[]>(delivery.CcJson) ?? []);
        return (new(recipient, smtp?.FromEmail ?? "", smtp?.FromName ?? "", reason.Length == 0, reason, receipt, suggestedCc), invoice.Id);
    }

    public async Task<ClientInvoiceEmailOptions> GetInvoiceEmailOptionsAsync(int clientId, string month, int? regionId = null)
    {
        await using var db = Connection();
        return (await ReadInvoiceEmailOptionsAsync(db, null, clientId, InvoiceMonth(month), regionId)).Options;
    }

    public async Task<ClientInvoiceEmailReceipt> QueueInvoiceEmailAsync(int clientId, int actorId, ClientInvoiceEmailRequest request)
    {
        var month = InvoiceMonth(request.Month);
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.ReadCommitted);
        // The same client lock serializes issue, seal capture and concurrent send clicks.
        var (options, invoiceId) = await ReadInvoiceEmailOptionsAsync(db, tx, clientId, month, request.RegionId);
        if (options.Delivery is { } previous) return previous;
        if (!options.Ready) throw new InvalidOperationException(options.Reason);
        if (!string.Equals(options.RecipientEmail, request.RecipientEmail?.Trim(), StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("The client's email has changed. Reopen the email preview before sending.");
        if (request.FromEmail != null && !string.Equals(options.FromEmail.Trim(), request.FromEmail.Trim(), StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("The invoice sender has changed. Reopen the email preview before sending.");
        var recipients = NotificationRepository.NormalizeDirectRecipients(options.RecipientEmail, request.Cc, null);

        var saved = await ReadIssuedInvoice(db, tx, clientId, month, request.ApplySeal, request.RegionId);
        if (request.ApplySeal) saved = await SealedCopy(db, tx, saved, actorId, true);
        var doc = saved.Invoice ?? throw new InvalidOperationException("Reopen the issued invoice before sending.");
        var body = $"<p>Please find attached invoice <strong>{WebUtility.HtmlEncode(doc.InvoiceNumber)}</strong> for {month}.</p><p>{WebUtility.HtmlEncode(doc.Issuer.Name)}</p>";
        var id = await NotificationRepository.InsertDirectEmailAsync(db, tx, recipients,
            $"Invoice {doc.InvoiceNumber} · {doc.ClientCode} · {month}", body, new NotificationEvent
            {
                ClientId = clientId, EventCode = InvoiceEmailEvent, ActorUserId = actorId,
                ResourceType = request.ApplySeal ? SealedInvoiceMailResource : InvoiceMailResource, ResourceId = invoiceId.ToString(CultureInfo.InvariantCulture)
            }, InvoiceEmailPending);
        await tx.CommitAsync();
        return new(id, "Pending", options.RecipientEmail, request.ApplySeal, recipients.Cc);
    }

    internal static string InvoicePdfName(ClientInvoiceDocument doc)
    {
        static string Part(string value) => string.Concat(value.Select(c => char.IsLetterOrDigit(c) || c is '-' or '_' or '.' ? c : '-'));
        return $"{Part(doc.ClientCode)}-{doc.Month}-{Part(doc.InvoiceNumber)}.pdf";
    }

    internal static async Task AttachIssuedInvoiceAsync(MySqlConnection db, NotificationQueueItem queue, BodyBuilder builder)
    {
        if (queue.ClientId is not int clientId || !long.TryParse(queue.ResourceId, NumberStyles.None, CultureInfo.InvariantCulture, out var invoiceId)
            || queue.RuleId.HasValue || queue.Status is not (InvoiceEmailPending or InvoiceEmailRetry)
            || queue.ResourceType is not (InvoiceMailResource or SealedInvoiceMailResource))
            throw new InvalidOperationException("This message is not an issued invoice delivery.");
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        var invoice = await db.QuerySingleOrDefaultAsync<(string Email, string Month, int? RegionId, string? RegionEmail)>("""
            SELECT c.Email,i.PayrollMonth,i.WorkLocationId,JSON_UNQUOTE(JSON_EXTRACT(i.SnapshotJson,'$.template.regionEmail'))
            FROM clients c JOIN client_billing_invoices i ON i.ClientId=c.Id
            WHERE c.Id=@clientId AND c.IsActive=TRUE AND i.Id=@invoiceId AND i.SnapshotJson IS NOT NULL
              AND i.Status IN ('Issued','Sent','Approved','Posted','Partially paid','Paid')
            """, new { clientId, invoiceId }, tx);
        var recipient = ClientEmailAddress(invoice.RegionId.HasValue ? invoice.RegionEmail : invoice.Email);
        var to = JsonSerializer.Deserialize<string[]>(queue.ToJson) ?? [];
        if (to.Length != 1 || recipient.Length == 0 || !to[0].Equals(recipient, StringComparison.OrdinalIgnoreCase)
            || JsonSerializer.Deserialize<string[]>(queue.BccJson)?.Length != 0)
            throw new InvalidOperationException("The issued invoice or client email has changed. Review this delivery.");
        var cc = JsonSerializer.Deserialize<string[]>(queue.CcJson) ?? [];
        var normalized = NotificationRepository.NormalizeDirectRecipients(recipient, cc, null);
        if (!cc.SequenceEqual(normalized.Cc, StringComparer.OrdinalIgnoreCase))
            throw new InvalidOperationException("The queued invoice CC list is invalid.");
        var sealedCopy = queue.ResourceType == SealedInvoiceMailResource;
        var saved = await ReadIssuedInvoice(db, tx, clientId, invoice.Month, sealedCopy, invoice.RegionId);
        if (sealedCopy) saved = await SealedCopy(db, tx, saved, 0, false);
        var doc = saved.Invoice;
        if (doc is null || doc.ClientId != clientId || doc.Month != invoice.Month || doc.RegionId != invoice.RegionId)
            throw new InvalidOperationException("The saved invoice does not match the queued client and month.");
        await tx.CommitAsync();
        builder.Attachments.Add(InvoicePdfName(doc), ClientBillingInvoicePdf.Render(doc), new ContentType("application", "pdf"));
    }
}
