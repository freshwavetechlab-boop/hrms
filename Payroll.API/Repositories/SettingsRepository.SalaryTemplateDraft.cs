using System.Data;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class SettingsRepository
{
    private const string SalaryTemplateDraftPrefix = "salary.template.draft:";
    private sealed record SalaryTemplateDraftRecord(string Version, JsonObject Template);

    private static string SalaryTemplateDraftKey(int clientId, long id) => FormattableString.Invariant($"{SalaryTemplateDraftPrefix}{clientId}:{id}");

    public async Task<SalaryTemplateSavedDraft?> GetSalaryTemplateDraftAsync(int clientId, long templateId)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true);
        var scope = await ReadDeletionScopeAsync(db, tx, clientId, templateId, locked: false);
        if (scope is null || scope.Value.Owners.Count != 1 || scope.Value.Header.ClientId > 0 && scope.Value.Header.ClientId != clientId)
            return null;

        var current = await ReadSavedTemplateContentAsync(db, tx, templateId, scope.Value.Header);
        var saved = await SalaryTemplateRevisionStore.ReadPendingAsync(db, tx, clientId, templateId);
        if (saved is not null)
            return DescribeDraft(new(saved.Version, current), current, templateId, scope.Value.Header) with { Saved = true };

        var record = await ReadSalaryTemplateDraftAsync(db, tx, clientId, templateId);
        if (record is not null || !scope.Value.Header.Active)
            return DescribeDraft(record, current, templateId, scope.Value.Header);
        var approved = await SalaryTemplateRevisionStore.ReadLatestApprovedAsync(db, tx, clientId, templateId);
        return approved is null ? DescribeDraft(null, current, templateId, scope.Value.Header)
            : DescribeDraft(new(approved.Version, current), current, templateId, scope.Value.Header) with { ApprovedEffectiveMonth = approved.EffectiveMonth };
    }

    public async Task<IReadOnlyList<SalaryTemplateDraftOption>> ListSalaryTemplateDraftsAsync(int clientId)
    {
        await using var db = Connection();
        await db.OpenAsync();
        var savedIds = (await SalaryTemplateRevisionStore.ListReviewableTemplateIdsAsync(db, clientId)).ToArray();
        IEnumerable<(long Id, string Name, string Ownership)> saved = savedIds.Length == 0 ? [] :
            await db.QueryAsync<(long Id, string Name, string Ownership)>("""
                SELECT Id,Name,COALESCE(NULLIF(TRIM(ClientRef),''),CAST(ClientId AS CHAR)) AS Ownership
                FROM salarystructures WHERE Id IN @savedIds AND Active=TRUE AND (ClientId=0 OR ClientId=@clientId)
                """, new { savedIds, clientId });
        var rows = await db.QueryAsync<(long Id, string Ownership, string Json)>("""
            SELECT s.Id, COALESCE(NULLIF(TRIM(s.ClientRef),''),CAST(s.ClientId AS CHAR)) AS Ownership,
                   CAST(m.SettingsJson AS CHAR) AS Json
            FROM modulesettings m
            JOIN salarystructures s ON s.Id=CAST(SUBSTRING_INDEX(m.ModuleCode,':',-1) AS UNSIGNED)
            WHERE m.client_id=@clientId AND m.ModuleCode LIKE @prefix AND m.IsEnabled=TRUE AND s.Active=TRUE
              AND (s.ClientId=0 OR s.ClientId=@clientId)
            ORDER BY s.Name, s.Id
            """, new { clientId, prefix = SalaryTemplateDraftPrefix + "%" });
        return saved.Where(row => IsPureClientRow(new JsonObject { ["clientId"] = row.Ownership }, clientId))
            .Select(row => new SalaryTemplateDraftOption(row.Id, row.Name))
            .Concat(rows.Where(row => IsPureClientRow(new JsonObject { ["clientId"] = row.Ownership }, clientId))
            .Select(row => new SalaryTemplateDraftOption(row.Id, ReadDraftDocument(row.Json).Template["name"]?.GetValue<string>() ?? "")))
            .DistinctBy(row => row.Id).OrderBy(row => row.Name, StringComparer.OrdinalIgnoreCase)
            .ToArray();
    }

    private static async Task<JsonObject> ReadSavedTemplateContentAsync(MySqlConnection db, MySqlTransaction tx,
        long templateId, DeletionHeader header) =>
        TemplateContent(header.Name, header.AnnualCtc, header.Active, header.PfCappingEnabled, (await ReadTemplateLinesAsync(db, tx, templateId)).Select(row => row.Line));

    private static SalaryTemplateSavedDraft DescribeDraft(SalaryTemplateDraftRecord? record, JsonObject current,
        long templateId, DeletionHeader header)
    {
        var clientRef = string.IsNullOrWhiteSpace(header.ClientRef) ? header.ClientId.ToString(CultureInfo.InvariantCulture) : header.ClientRef;
        JsonObject WithIdentity(JsonObject content)
        {
            var result = content.DeepClone().AsObject();
            result["id"] = templateId;
            result["clientId"] = clientRef;
            return result;
        }
        return new(record is null ? null : WithIdentity(record.Template), record?.Version, WithIdentity(current));
    }

    private static SalaryTemplateDraftRecord ReadDraftDocument(string json) =>
        JsonSerializer.Deserialize<SalaryTemplateDraftRecord>(json, TemplateUpdateJson)
        ?? throw new InvalidOperationException("The saved salary template draft could not be read.");

    private static async Task<SalaryTemplateDraftRecord?> ReadSalaryTemplateDraftAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, long templateId)
    {
        var json = await db.ExecuteScalarAsync<string?>("""
            SELECT CAST(SettingsJson AS CHAR) FROM modulesettings
            WHERE client_id=@clientId AND ModuleCode=@code AND IsEnabled=TRUE
            """, new { clientId, code = SalaryTemplateDraftKey(clientId, templateId) }, tx);
        return json is null ? null : ReadDraftDocument(json);
    }

    private static Task DeleteSalaryTemplateDraftAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId) =>
        db.ExecuteAsync("DELETE FROM modulesettings WHERE client_id=@clientId AND ModuleCode=@code",
            new { clientId, code = SalaryTemplateDraftKey(clientId, templateId) }, tx);
}
