using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed record EmployeeWhatsAppContact(int ClientId, int EmployeeId, string Phone, CommunicationProviderContext Provider);

public sealed partial class CommunicationRepository
{
    public async Task<CommunicationProviderContext?> WhatsAppSettings(long id, AuthUser user)
    {
        await using var db = Db();
        var account = await db.QuerySingleOrDefaultAsync<ProviderSecretRow>(
            "SELECT * FROM communication_provider_accounts WHERE Id=@id", new { id });
        return account != null && OpenWaGateway.Matches(account) && CanWriteClient(user, account.ClientId)
            ? ToProviderContext(account) : null;
    }

    public static string WhatsAppNumber(string? input, string prefix)
    {
        var raw = input?.Trim();
        if (string.IsNullOrEmpty(raw) || !Regex.IsMatch(raw, @"^\+?[0-9 ().-]+$")) return "";
        var digits = Digits(raw);
        if (raw.StartsWith("00")) digits = digits[2..];
        else if (!raw.StartsWith('+'))
        {
            digits = digits.TrimStart('0');
            if (digits.Length == 10) digits = Digits(prefix) + digits;
            else if (digits.Length < 11) return "";
        }
        return Regex.IsMatch(digits, @"^[1-9][0-9]{7,14}$") ? "+" + digits : "";
    }

    private static async Task<Dictionary<int, string>> UniqueWhatsAppNumbers(MySqlConnection db, CommunicationProviderAccount provider, int clientId)
    {
        // A global sender shares one WhatsApp timeline per number across clients.
        var rows = await db.QueryAsync<(int EmployeeId, int ClientId, string Mobile)>(@"
SELECT e.Id,e.ClientId,p.Mobile FROM employees e JOIN employeepersonaldetails p ON p.EmployeeId=e.Id
WHERE e.IsActive=TRUE AND (@Scope IS NULL OR e.ClientId=@Scope) AND p.Mobile IS NOT NULL",
            new { Scope = provider.ClientId });
        return rows.Select(r => (r.EmployeeId, r.ClientId, Number: WhatsAppNumber(r.Mobile, provider.DefaultCountryCode)))
            .Where(r => r.Number.Length > 0).GroupBy(r => r.Number)
            .Where(group => group.Count() == 1 && group.First().ClientId == clientId)
            .ToDictionary(group => group.First().EmployeeId, group => group.Key);
    }

    public async Task<EmployeeWhatsAppContact> WhatsAppContact(int clientId, int employeeId)
    {
        await using var db = Db();
        await db.OpenAsync();
        var provider = await FindEffectiveProviderAsync(db, clientId, CommunicationChannels.WhatsApp);
        if (provider == null || !OpenWaGateway.Matches(provider))
            throw new WhatsAppProblem("WhatsApp is not connected for this client. Ask an administrator to check Notifications → Channels.");
        var raw = await db.QuerySingleOrDefaultAsync<string>(@"SELECT p.Mobile FROM employees e
JOIN employeepersonaldetails p ON p.EmployeeId=e.Id
WHERE e.Id=@employeeId AND e.ClientId=@clientId AND e.IsActive=TRUE", new { employeeId, clientId });
        var phone = WhatsAppNumber(raw, provider.DefaultCountryCode);
        if (phone == "") throw new WhatsAppProblem("Add a valid mobile number for this active employee in Employee Master.");
        if (!(await UniqueWhatsAppNumbers(db, provider, clientId)).TryGetValue(employeeId, out var unique) || unique != phone)
            throw new WhatsAppProblem("More than one employee uses this mobile number. Correct it in Employee Master to open the right chat.");
        return new(clientId, employeeId, phone, ToProviderContext(provider));
    }

    private async Task<List<PreparedRecipient>> PrepareCampaign(MySqlConnection db, int clientId, List<CommunicationRecipientOption> selected,
        string channel, string subject, string body, CommunicationTemplate? template, AuthUser user)
    {
        if (channel != CommunicationChannels.WhatsApp || await FindEffectiveProviderAsync(db, clientId, channel) is not { } provider
            || !OpenWaGateway.Matches(provider)) return PrepareRecipients(selected, channel, subject, body, template, user);
        var phones = await UniqueWhatsAppNumbers(db, provider, clientId);
        return selected.Select(employee =>
        {
            var phone = WhatsAppNumber(employee.Mobile, provider.DefaultCountryCode);
            var row = PrepareRecipient(employee, channel, subject, body, template, user, phone);
            return row.IsEligible && phones.GetValueOrDefault(employee.EmployeeId) != phone
                ? row with { IsEligible = false, ExclusionReason = "Duplicate mobile number. More than one employee uses it." } : row;
        }).ToList();
    }

    public async Task<string> SendWhatsApp(OpenWaGateway gateway, WhatsAppSession session, EmployeeWhatsAppContact contact,
        AuthUser user, string requestKey, string text, WhatsAppFile? file, CancellationToken ct)
    {
        var body = file == null ? text : $"[{file.Name}] {text}".Trim();
        await using var db = Db();
        await db.OpenAsync(ct);
        long id;
        await using (var tx = await db.BeginTransactionAsync(ct))
        {
            var conversationId = await UpsertConversationAsync(db, tx, contact.ClientId, contact.EmployeeId,
                CommunicationChannels.WhatsApp, contact.Phone, body);
            var args = new { conversationId, Provider = contact.Provider.Account.Id, User = user.Id, requestKey, body,
                Kind = file == null ? "Text" : "Attachment" };
            var previous = await db.QuerySingleOrDefaultAsync<EmployeeCommunicationMessage>(@"
SELECT * FROM employee_communication_messages WHERE CreatedByUserId=@User AND IdempotencyKey=@requestKey FOR UPDATE", args, tx);
            if (previous != null)
            {
                if (previous.ConversationId == conversationId && previous.Body == body && previous.ProviderMessageId.Length > 0)
                    return previous.ProviderMessageId;
                throw new WhatsAppProblem("This send was already attempted. Refresh the chat to check its status before sending again.");
            }
            id = await db.ExecuteScalarAsync<long>(@"INSERT INTO employee_communication_messages
(ConversationId,ProviderAccountId,Direction,MessageType,Body,Status,CreatedByUserId,IdempotencyKey)
VALUES (@conversationId,@Provider,'Outbound',@Kind,@body,'Processing',@User,@requestKey); SELECT LAST_INSERT_ID();", args, tx);
            await tx.CommitAsync(ct);
        }
        try
        {
            var reference = await gateway.Send(contact.Provider, session, contact.Phone, text, file, requestKey, ct);
            await db.ExecuteAsync(@"UPDATE employee_communication_messages SET ProviderMessageId=@reference,Status='Sent',
SentAtUtc=UTC_TIMESTAMP() WHERE Id=@id", new { reference, id });
            return reference;
        }
        catch
        {
            await db.ExecuteAsync(@"UPDATE employee_communication_messages SET Status='Failed',ErrorCode='Unconfirmed',
ErrorMessage='Check WhatsApp before sending again.' WHERE Id=@id AND Status='Processing'", new { id });
            throw;
        }
    }

    // Persist only the selected employee's incoming messages, never the whole linked inbox.
    public async Task SyncWhatsApp(EmployeeWhatsAppContact contact, WhatsAppEntry[] entries)
    {
        var incoming = entries.Where(x => x.Direction == "inbound" && x.Status != "deleted").ToList();
        if (entries.Length == 0) return;
        await using var db = Db();
        await db.OpenAsync();
        var provider = contact.Provider.Account.Id;
        var existing = (await db.QueryAsync<EmployeeCommunicationMessage>(@"SELECT m.Id,m.ProviderMessageId,m.Status,m.CampaignRecipientId
FROM employee_communication_messages m JOIN employee_communication_conversations c ON c.Id=m.ConversationId
WHERE m.ProviderAccountId=@provider AND c.EmployeeId=@EmployeeId AND c.ClientId=@ClientId
AND m.ProviderMessageId IN @ids", new { provider, contact.EmployeeId, contact.ClientId, ids = entries.Select(m => m.Id) }))
            .ToLookup(m => m.ProviderMessageId);
        var fresh = incoming.Where(m => !existing.Contains(m.Id)).ToList();
        var receipts = entries.Where(e => e.Direction == "outbound")
            .SelectMany(e => existing[e.Id].Select(row => (Row: row, Status: NormalizeDeliveryStatus(e.Status))))
            .Where(pair => pair.Status == "Read" && pair.Row.Status is "Sent" or "Delivered" ||
                pair.Status == "Delivered" && pair.Row.Status == "Sent").ToList();
        if (fresh.Count == 0 && receipts.Count == 0) return;
        string Preview(WhatsAppEntry entry) => entry.Media == null ? entry.Text : $"[{entry.Media.Kind}] {entry.Text}".Trim();
        await using var tx = await db.BeginTransactionAsync();
        foreach (var (row, status) in receipts)
            await ApplyMessageStatusAsync(db, tx, row.Id, row.CampaignRecipientId, status, DateTime.UtcNow, "", "", row.ProviderMessageId);
        if (fresh.Count == 0) { await tx.CommitAsync(); return; }
        var conversation = await UpsertConversationAsync(db, tx, contact.ClientId, contact.EmployeeId,
            CommunicationChannels.WhatsApp, contact.Phone, Preview(entries.Last()));
        await db.ExecuteAsync(@"INSERT INTO employee_communication_messages
(ConversationId,ProviderAccountId,Direction,MessageType,Body,Status,ProviderMessageId,ReceivedAtUtc,CreatedAtUtc,IdempotencyKey)
VALUES (@conversation,@provider,'Inbound',@kind,@body,'Received',@id,@time,@time,@key)
ON DUPLICATE KEY UPDATE Id=Id", fresh.Select(m => new { conversation, provider, kind = m.Media?.Kind ?? "Text",
                body = Preview(m), id = m.Id, time = m.Time?.UtcDateTime ?? DateTime.UtcNow,
                key = "wa-in-" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes($"{provider}:{m.Id}"))) }), tx);
        await tx.CommitAsync();
    }
}
