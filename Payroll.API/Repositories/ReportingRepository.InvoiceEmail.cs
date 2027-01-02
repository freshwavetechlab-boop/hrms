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


    private const string WorkbookResource = "BillingWorkbook";
    private const string OfficeResource = "BillingConsolidated";
    private sealed record MailScope(string Key, string Month, bool Office, ClientInvoiceDocument[] Documents,
        BillingContact Contact, int Revision, Dictionary<int, int[]> SourceRuns);

    // Resolve recipients from the issued scope, never from a client-supplied list of sites.
    private static async Task<MailScope> MailScopeAsync(MySqlConnection db, MySqlTransaction? tx, int clientId,
        string month, int? regionId, bool office)
    {
        if (office && regionId.HasValue) throw new ArgumentException("Choose either head office or one region.");
        var client = await ReadInvoiceClient(db, tx, clientId) ?? throw new KeyNotFoundException("Select an active client.");
        var email = await db.ExecuteScalarAsync<string>("SELECT COALESCE(Email,'') FROM clients WHERE Id=@clientId", new { clientId }, tx);
        var invoices = (await db.QueryAsync<(long Id, int? RegionId, string SnapshotJson, string? Runs)>("""
            SELECT Id,WorkLocationId RegionId,CAST(SnapshotJson AS CHAR),CAST(PayRunIdsJson AS CHAR) FROM client_billing_invoices
            WHERE ClientId=@clientId AND PayrollMonth=@month AND SnapshotJson IS NOT NULL
              AND ((@office=1 AND WorkLocationId IS NOT NULL) OR (@office=0 AND WorkLocationId <=> @regionId))
              AND Status IN ('Issued','Sent','Approved','Posted','Partially paid','Paid')
            ORDER BY WorkLocationId,Id
            """, new { clientId, month, regionId, office }, tx)).ToList();
        if (invoices.Count == 0) throw new InvalidOperationException("Issue the invoice for this billing scope and month before emailing it.");
        if (invoices.Select(i => i.RegionId).Distinct().Count() != invoices.Count)
            throw new InvalidOperationException("Review duplicate invoices for this month.");
        var docs = invoices.Select(i =>
        {
            var doc = JsonSerializer.Deserialize<ClientInvoiceDocument>(i.SnapshotJson, InvoiceJson);
            if (doc == null || doc.ClientId != clientId || doc.Month != month || doc.RegionId != i.RegionId)
                throw new InvalidOperationException("The saved invoice does not match the requested scope.");
            return doc with { SealDataUrl = null };
        }).ToArray();
        var settings = ContactsFrom(client);
        var sites = (await ReadBillingLocations(db, tx, clientId)).ToList();
        var ids = regionId is int id ? RegionLocations(id, docs[0].Template) : sites.Select(s => s.Id).ToList();
        var contact = ResolveContact(settings, sites, regionId, ids, regionId != null ? docs[0].Template.RegionEmail : email, office);
        var runs = invoices.ToDictionary(i => i.RegionId ?? 0, i => JsonSerializer.Deserialize<int[]>(i.Runs ?? "[]") ?? []);
        return new(office ? "HQ-" + month : invoices[0].Id.ToString(CultureInfo.InvariantCulture),
            month, office, docs, contact, settings.Revision, runs);
    }

    private async Task<(ClientInvoiceEmailOptions Options, MailScope Scope)> ReadInvoiceEmailOptionsAsync(
        MySqlConnection db, MySqlTransaction? tx, int clientId, string month, int? regionId, bool office)
    {
        if (tx != null) await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
        var scope = await MailScopeAsync(db, tx, clientId, month, regionId, office);
        var recipient = scope.Contact.Email;
        var delivery = await db.QueryFirstOrDefaultAsync<NotificationQueueItem>("""
            SELECT Id,Status,ResourceType,ResourceId,ToJson,CcJson FROM notification_queue
            WHERE ClientId=@clientId AND EventCode=@evt AND RuleId IS NULL
              AND ResourceType IN @resources AND (ResourceId=@key OR ResourceId LIKE CONCAT(@key,':%'))
            ORDER BY Id LIMIT 1
            """, new { clientId, scope.Key, evt = InvoiceEmailEvent,
                resources = new[] { InvoiceMailResource, SealedInvoiceMailResource, WorkbookResource, OfficeResource } }, tx);
        var smtp = await db.QueryFirstOrDefaultAsync<NotificationSmtpSetting>("""
            SELECT FromEmail,FromName,IsEnabled,DeliveryPaused,Host FROM notification_smtp_settings WHERE Id=1
            """, transaction: tx);
        var organization = delivery == null ? await OrganizationRepository.GetInvoiceIssuerAsync(db, tx, false) : null;
        var previousCc = delivery == null && !office ? await db.QueryFirstOrDefaultAsync<string>("""
            SELECT q.CcJson FROM notification_queue q JOIN client_billing_invoices i
              ON i.Id=CAST(SUBSTRING_INDEX(q.ResourceId,':',1) AS UNSIGNED) AND i.ClientId=q.ClientId
            WHERE q.ClientId=@clientId AND q.EventCode=@evt AND q.RuleId IS NULL AND i.WorkLocationId <=> @regionId
                AND q.ResourceType IN @resources AND q.Status IN ('Sent','Delivered')
            ORDER BY q.Id DESC LIMIT 1
            """, new { clientId, regionId, evt = InvoiceEmailEvent,
                resources = new[] { InvoiceMailResource, SealedInvoiceMailResource, WorkbookResource } }, tx) : null;
        var suggestedCc = new[] { organization?.BillingEmail, organization?.SecondaryBillingEmail }
            .Concat(JsonSerializer.Deserialize<string[]>(previousCc ?? "[]") ?? []).Select(ClientEmailAddress)
            .Where(address => address.Length > 0 && !address.Equals(recipient, StringComparison.OrdinalIgnoreCase))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var reason = delivery is not null ? "An email has already been queued for this invoice."
            : recipient.Length == 0 ? "Set a billing contact for this scope before sending."
            : configuration.GetValue<bool>("OutboundDelivery:Suppressed") ? "Outbound delivery is suppressed for this application instance."
            : smtp is not { IsEnabled: true, DeliveryPaused: false } || string.IsNullOrWhiteSpace(smtp.Host) || ClientEmailAddress(smtp.FromEmail).Length == 0
                ? "Configure or resume the existing sender profile in Email settings." : "";
        var flags = delivery?.ResourceId?.Split(':').ElementAtOrDefault(1) ?? "";
        var receipt = delivery is null ? null : new ClientInvoiceEmailReceipt(delivery.Id, delivery.Status switch
        {
            InvoiceEmailPending => "Pending",
            InvoiceEmailRetry => "Retry",
            _ => delivery.Status
        }, JsonSerializer.Deserialize<string[]>(delivery.ToJson)?.SingleOrDefault() ?? "",
            delivery.ResourceType == SealedInvoiceMailResource || flags.Contains('S'),
            JsonSerializer.Deserialize<string[]>(delivery.CcJson) ?? [], flags.Contains('X'), flags.Contains('I'));
        return (new(recipient, smtp?.FromEmail ?? "", smtp?.FromName ?? "", reason.Length == 0, reason, receipt,
            suggestedCc, scope.Contact.Name, scope.Contact.Cc, scope.Documents.Select(i => i.InvoiceNumber).ToArray(),
            scope.Revision, office ? "Head office" : scope.Documents[0].Template.RegionName ?? "Client"), scope);
    }

    public async Task<ClientInvoiceEmailOptions> GetInvoiceEmailOptionsAsync(int clientId, string month, int? regionId = null, bool consolidated = false)
    {
        await using var db = Connection();
        return (await ReadInvoiceEmailOptionsAsync(db, null, clientId, InvoiceMonth(month), regionId, consolidated)).Options;
    }

    private static async Task<List<BillingEmailWorkbook.Sheet>> MailSheetsAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, MailScope scope, bool identifiers)
    {
        var client = await ReadInvoiceClient(db, tx, clientId) ?? throw new KeyNotFoundException("Select an active client.");
        var regions = ReadRegionTemplates(client);
        foreach (var doc in scope.Documents)
        {
            if (doc.RegionId is int id)
            {
                if (!regions.TryGetValue(id, out var current) || current.RegionName != doc.Template.RegionName ||
                    !RegionLocations(id, current).SequenceEqual(RegionLocations(id, doc.Template)))
                    throw new InvalidOperationException("Region membership or name changed after issue. Review the issued scope before attaching a workbook.");
            }
            else if (regions.Count != 0) throw new InvalidOperationException("This client now uses regional invoices. Review the original billing scope.");
        }
        var sourceRuns = new Dictionary<int, HashSet<int>>();
        var report = await ReadClientBillingAsync(db, tx, new ReportFilter
            { ClientId = clientId, Month = scope.Month, BillingRegionId = scope.Office ? null : scope.Documents[0].RegionId }, true, mailSources: sourceRuns);
        VerifyMailSources(scope.SourceRuns, sourceRuns);
        return BillingEmailWorkbook.Sheets(report, scope.Documents, identifiers);
    }

    internal static void VerifyMailSources(Dictionary<int, int[]> issued, Dictionary<int, HashSet<int>> actual)
    {
        if (issued.Count != actual.Count || issued.Any(pair => !actual.TryGetValue(pair.Key, out var runs) ||
            runs.Count == 0 || !runs.SetEquals(pair.Value)))
            throw new InvalidOperationException("The approved payroll runs differ from the issued invoice. Check the month and billing regions.");
    }

    // Keep a content fingerprint on the existing queue reference. Retries fail closed if
    // contact assignments, approved line items or the issued document set have changed.
    private static string MailReference(MailScope scope, string flags, List<BillingEmailWorkbook.Sheet>? sheets)
    {
        var payload = JsonSerializer.SerializeToUtf8Bytes(new { scope.Documents, scope.Contact, sheets }, InvoiceJson);
        return scope.Key + ":" + flags + ":" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(payload));
    }

    public async Task<ClientInvoiceEmailReceipt> QueueInvoiceEmailAsync(int clientId, int actorId, ClientInvoiceEmailRequest request)
    {
        var month = InvoiceMonth(request.Month);
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        var (options, scope) = await ReadInvoiceEmailOptionsAsync(db, tx, clientId, month, request.RegionId, request.Consolidated);
        if (options.Delivery is { } previous) return previous;
        if (!options.Ready) throw new InvalidOperationException(options.Reason);
        if (!string.Equals(options.RecipientEmail, request.RecipientEmail?.Trim(), StringComparison.OrdinalIgnoreCase)
            || request.FromEmail != null && !string.Equals(options.FromEmail.Trim(), request.FromEmail.Trim(), StringComparison.OrdinalIgnoreCase)
            || request.ContactRevision.HasValue && request.ContactRevision != options.ContactRevision
            || request.InvoiceNumbers != null && !options.InvoiceNumbers.SequenceEqual(request.InvoiceNumbers))
            throw new InvalidOperationException("Billing contacts or invoices changed. Reopen the email preview.");
        if ((request.IncludeExcel || request.Consolidated) && (request.InvoiceNumbers == null || !request.ContactRevision.HasValue))
            throw new InvalidOperationException("Review the current invoice attachments and contacts first.");
        if (request.Consolidated && !request.IncludeExcel || request.IncludeIdentifiers && !request.IncludeExcel)
            throw new ArgumentException("Include the billing workbook for this delivery.");
        var recipients = NotificationRepository.NormalizeDirectRecipients(options.RecipientEmail, request.Cc, null);
        var sheets = request.IncludeExcel ? await MailSheetsAsync(db, tx, clientId, scope, request.IncludeIdentifiers) : null;
        if (request.ApplySeal)
            foreach (var invoice in scope.Documents)
                await SealedCopy(db, tx, await ReadIssuedInvoice(db, tx, clientId, month, true, invoice.RegionId), actorId, true);
        var flags = "P" + (request.ApplySeal ? "S" : "") + (request.IncludeExcel ? "X" : "") + (request.IncludeIdentifiers ? "I" : "");
        var doc = scope.Documents[0];
        var label = scope.Office ? "Regional invoices" : "Invoice " + doc.InvoiceNumber;
        var body = $"<p>Please find attached {WebUtility.HtmlEncode(label)} for {month}{(sheets == null ? "" : " and the billing workbook")}.</p><p>{WebUtility.HtmlEncode(doc.Issuer.Name)}</p>";
        var id = await NotificationRepository.InsertDirectEmailAsync(db, tx, recipients,
            $"{label} · {doc.ClientCode} · {month}", body, new NotificationEvent
            {
                ClientId = clientId, EventCode = InvoiceEmailEvent, ActorUserId = actorId,
                ResourceType = scope.Office ? OfficeResource : WorkbookResource, ResourceId = MailReference(scope, flags, sheets)
            }, InvoiceEmailPending);
        await tx.CommitAsync();
        return new(id, "Pending", options.RecipientEmail, request.ApplySeal, recipients.Cc, request.IncludeExcel, request.IncludeIdentifiers);
    }

    internal static string InvoicePdfName(ClientInvoiceDocument doc)
    {
        static string Part(string value) => string.Concat(value.Select(c => char.IsLetterOrDigit(c) || c is '-' or '_' or '.' ? c : '-'));
        return $"{Part(doc.ClientCode)}-{doc.Month}-{Part(doc.InvoiceNumber)}.pdf";
    }

    internal static async Task AttachIssuedInvoiceAsync(MySqlConnection db, NotificationQueueItem queue, BodyBuilder builder)
    {
        if (queue.ClientId is not int clientId || queue.RuleId.HasValue || queue.Status is not (InvoiceEmailPending or InvoiceEmailRetry)
            || queue.ResourceType is not (InvoiceMailResource or SealedInvoiceMailResource or WorkbookResource or OfficeResource))
            throw new InvalidOperationException("This message is not an issued invoice delivery.");
        var reference = queue.ResourceId.Split(':');
        var office = queue.ResourceType == OfficeResource;
        var legacy = queue.ResourceType is InvoiceMailResource or SealedInvoiceMailResource;
        if (reference.Length != (legacy ? 1 : 3)) throw new InvalidOperationException("Check the invoice reference.");
        var flags = legacy ? queue.ResourceType == SealedInvoiceMailResource ? "PS" : "P" : reference[1];
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        string month;
        int? region = null;
        if (office && reference[0].StartsWith("HQ-", StringComparison.Ordinal)) month = InvoiceMonth(reference[0][3..]);
        else if (long.TryParse(reference[0], NumberStyles.None, CultureInfo.InvariantCulture, out var invoiceId))
        {
            (month, region) = await db.QuerySingleOrDefaultAsync<(string, int?)>(
                "SELECT PayrollMonth,WorkLocationId FROM client_billing_invoices WHERE ClientId=@clientId AND Id=@invoiceId",
                new { clientId, invoiceId }, tx);
            if (string.IsNullOrEmpty(month)) throw new InvalidOperationException("Issued invoice not found.");
        }
        else throw new InvalidOperationException("Check the queued invoice scope.");
        var scope = await MailScopeAsync(db, tx, clientId, month, region, office);
        var recipient = scope.Contact.Email;
        var to = JsonSerializer.Deserialize<string[]>(queue.ToJson) ?? [];
        if (scope.Key != reference[0] || to.Length != 1 || recipient.Length == 0 || !to[0].Equals(recipient, StringComparison.OrdinalIgnoreCase)
            || JsonSerializer.Deserialize<string[]>(queue.BccJson)?.Length != 0)
            throw new InvalidOperationException("The issued invoice or client email has changed. Review this delivery.");
        var cc = JsonSerializer.Deserialize<string[]>(queue.CcJson) ?? [];
        var normalized = NotificationRepository.NormalizeDirectRecipients(recipient, cc, null);
        if (!cc.SequenceEqual(normalized.Cc, StringComparer.OrdinalIgnoreCase))
            throw new InvalidOperationException("The queued invoice CC list is invalid.");
        var sheets = flags.Contains('X') ? await MailSheetsAsync(db, tx, clientId, scope, flags.Contains('I')) : null;
        if (!legacy && MailReference(scope, flags, sheets) != queue.ResourceId)
            throw new InvalidOperationException("The reviewed billing data changed. Delivery stopped.");
        foreach (var invoice in scope.Documents)
        {
            var doc = invoice;
            if (flags.Contains('S'))
                doc = (await SealedCopy(db, tx, await ReadIssuedInvoice(db, tx, clientId, month, true, invoice.RegionId), 0, false)).Invoice!;
            builder.Attachments.Add(InvoicePdfName(doc), ClientBillingInvoicePdf.Render(doc), new ContentType("application", "pdf"));
        }
        if (sheets != null)
        {
            var name = office ? $"Consolidated-{month}" : Path.GetFileNameWithoutExtension(InvoicePdfName(scope.Documents[0]));
            builder.Attachments.Add(name + ".xlsx", BillingEmailWorkbook.Create(sheets),
                new ContentType("application", "vnd.openxmlformats-officedocument.spreadsheetml.sheet"));
        }
        await tx.CommitAsync();
    }
}
