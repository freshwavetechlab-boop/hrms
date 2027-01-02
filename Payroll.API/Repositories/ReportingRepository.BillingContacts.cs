using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    public sealed record BillingContact(string Scope, string Name, string Mobile, string Email, string[] Cc);
    public sealed record BillingContacts(int Revision, BillingContact[] Contacts);

    private static BillingContacts ContactsFrom(InvoiceClient client)
    {
        if (client.TemplateJson != null)
        {
            using var json = JsonDocument.Parse(client.TemplateJson);
            if (json.RootElement.TryGetProperty("billingContacts", out var settings) && settings.ValueKind == JsonValueKind.Object)
                return settings.Deserialize<BillingContacts>(InvoiceJson) ?? throw new InvalidOperationException("Check billing contacts.");
        }
        return new(0, []);
    }

    public async Task<BillingContacts> ClientBillingContactsAsync(int clientId, BillingContacts? update = null)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        if (update != null) await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
        var client = await ReadInvoiceClient(db, tx, clientId) ?? throw new KeyNotFoundException("Select an active client.");
        var current = ContactsFrom(client);
        if (update == null) return current;
        if (update.Revision != current.Revision) throw new InvalidOperationException("Billing contacts changed. Reopen the contact list.");
        var sites = (await ReadBillingLocations(db, tx, clientId)).ToList();
        var allowed = sites.Select(s => $"location:{s.Id}").Concat(sites.Where(s => s.State.Length > 0).Select(s => $"state:{s.State}"))
            .Concat(ReadRegionTemplates(client).Keys.Select(id => $"region:{id}")).Append("office").ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (update.Contacts == null || update.Contacts.Length > allowed.Count) throw new ArgumentException("Check the number of billing contacts.");
        var contacts = new List<BillingContact>();
        foreach (var contact in update.Contacts)
        {
            if (contact == null || !allowed.Remove(contact.Scope) || string.IsNullOrWhiteSpace(contact.Name)
                || contact.Name.Length > 120 || contact.Mobile == null || contact.Mobile.Length > 30 ||
                contact.Email == null || contact.Email.Length > 254 || contact.Cc == null || contact.Cc.Any(s => s == null || s.Length > 254))
                throw new ArgumentException("Select a unique client scope, contact name and valid email addresses.");
            var recipients = NotificationRepository.NormalizeDirectRecipients(contact.Email, contact.Cc, null);
            contacts.Add(contact with { Name = contact.Name.Trim(), Mobile = contact.Mobile.Trim(), Email = recipients.To, Cc = [.. recipients.Cc] });
        }
        var result = new BillingContacts(current.Revision + 1, [.. contacts]);
        await db.ExecuteAsync("""
            UPDATE clients SET InvoiceTemplateJson=JSON_SET(COALESCE(InvoiceTemplateJson,JSON_OBJECT()),
                '$.billingContacts',CAST(@json AS JSON)) WHERE Id=@clientId
            """, new { clientId, json = JsonSerializer.Serialize(result, InvoiceJson) }, tx);
        await tx.CommitAsync();
        return result;
    }

    // Never choose the first location's recipient for a multi-site invoice.
    internal static BillingContact ResolveContact(BillingContacts settings, IReadOnlyList<BillingReportLocation> sites,
        int? regionId, IReadOnlyList<int> ids, string? fallback, bool officeOnly = false)
    {
        var contacts = settings.Contacts.ToDictionary(c => c.Scope, StringComparer.OrdinalIgnoreCase);
        var key = regionId.HasValue ? $"region:{regionId}" : "office";
        if (contacts.TryGetValue(key, out var direct)) return direct;
        if (!officeOnly && ids.Count > 0)
        {
            var resolved = ids.Select(id =>
            {
                var site = sites.FirstOrDefault(s => s.Id == id);
                return site == null ? null : contacts.GetValueOrDefault($"location:{id}") ?? contacts.GetValueOrDefault($"state:{site.State}");
            }).ToArray();
            if (resolved.Any(c => c != null))
            {
                var first = resolved[0];
                if (first == null || resolved.Any(c => c == null || !c.Email.Equals(first.Email, StringComparison.OrdinalIgnoreCase)
                    || !c.Cc.SequenceEqual(first.Cc, StringComparer.OrdinalIgnoreCase)))
                    throw new InvalidOperationException("This invoice covers different or incomplete SPOC mappings. Assign one contact to the whole billing region or head office.");
                return first;
            }
        }
        return new(key, "", "", ClientEmailAddress(fallback), []);
    }

}
