using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

internal static class SalaryTemplateRevisionStore
{
    private const string Prefix = "salary.revision:";
    private const string PendingPrefix = "salary.revision.pending:";
    private const string ApprovedVersionPrefix = "approved:";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private sealed record EmployeeImpact(decimal? OldCtc, decimal NewCtc, decimal? OldNet, decimal NewNet);
    private sealed record Revision(long TemplateId, string EffectiveMonth, SalaryTemplateCreateRequest Previous,
        IReadOnlyList<LocationSalaryBinding> PreviousBindings, Dictionary<int, EmployeeImpact> Employees, string? PreviousEffectiveMonth);
    internal sealed record PriorTemplate(long TemplateId, SalaryTemplateCreateRequest Previous,
        IReadOnlyList<LocationSalaryBinding> PreviousBindings, string? PreviousEffectiveMonth = null);
    internal sealed record RevisionCutover(string? PreviousEffectiveMonth, PriorTemplate? ReviewBaseline = null, PriorTemplate? EarlierBaseline = null);
    internal sealed record ApprovedCutover(string EffectiveMonth, string Version, string Snapshot);
    internal sealed record PendingTemplate(long TemplateId, string Version, SalaryTemplateCreateRequest Previous,
        IReadOnlyList<LocationSalaryBinding> PreviousBindings);
    private sealed record ImpactRecord(long Id, int ClientId, string EffectiveMonth, long TemplateId, string TemplateName,
        decimal? OldCtc, decimal NewCtc, decimal? OldNet, decimal NewNet, DateTime CreatedAt);

    private static string TemplateKey(long templateId) => Prefix + templateId.ToString(CultureInfo.InvariantCulture) + ":";
    private static string PendingKey(int clientId, long templateId) =>
        FormattableString.Invariant($"{PendingPrefix}{clientId}:{templateId}");

    internal static async Task<PendingTemplate?> ReadPendingAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, long templateId)
    {
        var document = await db.ExecuteScalarAsync<string?>("""
            SELECT CAST(SettingsJson AS CHAR) FROM modulesettings
            WHERE client_id=@clientId AND ModuleCode=@code AND IsEnabled=TRUE
            """, new { clientId, code = PendingKey(clientId, templateId) }, tx);
        return document is null ? null : JsonSerializer.Deserialize<PendingTemplate>(document, Json)
            ?? throw new InvalidOperationException("Could not read the previous salary template configuration.");
    }

    internal static async Task SavePendingAsync(MySqlConnection db, MySqlTransaction tx, int clientId,
        long templateId, SalaryTemplateCreateRequest previous)
    {
        // The template update holds the client/template locks. Retain the first
        // baseline across further saves until the employee revision is applied.
        if (await ReadPendingAsync(db, tx, clientId, templateId) is not null) return;
        var bindings = await ReadTemplateBindingsAsync(db, tx, clientId, templateId);
        var pending = new PendingTemplate(templateId, Guid.NewGuid().ToString("N"), previous, bindings);
        await db.ExecuteAsync("""
            INSERT INTO modulesettings (client_id,ModuleCode,IsEnabled,SettingsJson)
            VALUES (@clientId,@code,TRUE,CAST(@document AS JSON))
            """, new { clientId, code = PendingKey(clientId, templateId), document = JsonSerializer.Serialize(pending, Json) }, tx);
    }

    internal static Task DeletePendingAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId) =>
        db.ExecuteAsync("DELETE FROM modulesettings WHERE client_id=@clientId AND ModuleCode=@code",
            new { clientId, code = PendingKey(clientId, templateId) }, tx);

    internal static async Task<IReadOnlyList<long>> ListReviewableTemplateIdsAsync(MySqlConnection db, int clientId,
        MySqlTransaction? tx = null) =>
        (await db.QueryAsync<long>("""
            SELECT DISTINCT CAST(CASE WHEN ModuleCode LIKE @pending
                THEN SUBSTRING_INDEX(ModuleCode,':',-1)
                ELSE SUBSTRING_INDEX(SUBSTRING_INDEX(ModuleCode,':',2),':',-1) END AS SIGNED)
            FROM modulesettings
            WHERE client_id=@clientId AND IsEnabled=TRUE AND (ModuleCode LIKE @pending OR ModuleCode LIKE @approved)
            """, new { clientId, pending = PendingPrefix + "%", approved = Prefix + "%" }, tx)).ToArray();

    internal static bool IsApprovedVersion(string? version) => version?.StartsWith(ApprovedVersionPrefix, StringComparison.Ordinal) == true;

    internal static Task<ApprovedCutover?> ReadLatestApprovedAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId) =>
        db.QuerySingleOrDefaultAsync<ApprovedCutover>("""
            SELECT RIGHT(ModuleCode,7) EffectiveMonth,
                CONCAT(@versionPrefix, RIGHT(ModuleCode,7), ':', SHA2(CAST(SettingsJson AS CHAR),256)) Version,
                CAST(JSON_REMOVE(SettingsJson,'$.employees') AS CHAR) Snapshot
            FROM modulesettings WHERE client_id=@clientId AND IsEnabled=TRUE AND ModuleCode LIKE @pattern
            ORDER BY ModuleCode DESC LIMIT 1
            """, new { clientId, versionPrefix = ApprovedVersionPrefix, pattern = TemplateKey(templateId) + "%" }, tx);

    internal static async Task<bool> HasRevisionsAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId) =>
        await db.ExecuteScalarAsync<bool>("""
            SELECT EXISTS(SELECT 1 FROM modulesettings WHERE client_id=@clientId AND IsEnabled=TRUE AND ModuleCode LIKE @pattern)
            """, new { clientId, pattern = TemplateKey(templateId) + "%" }, tx);

    internal static async Task<bool> HasRevisionAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId,
        string effectiveMonth) =>
        effectiveMonth is { Length: 7 } && await db.ExecuteScalarAsync<bool>("""
            SELECT EXISTS(SELECT 1 FROM modulesettings WHERE client_id=@clientId AND IsEnabled=TRUE AND ModuleCode=@code)
            """, new { clientId, code = TemplateKey(templateId) + effectiveMonth }, tx);

    internal static async Task<RevisionCutover> ResolveCutoverAsync(MySqlConnection db, MySqlTransaction tx, int clientId,
        long templateId, string effectiveMonth)
    {
        if (!DateOnly.TryParseExact(effectiveMonth + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
            || date.ToString("yyyy-MM", CultureInfo.InvariantCulture) != effectiveMonth)
            throw new InvalidOperationException("Choose a valid effective payroll month for the salary revision.");

        var revisions = (await db.QueryAsync<(string Month, string? Snapshot)>("""
            SELECT RIGHT(ModuleCode,7), CASE WHEN RIGHT(ModuleCode,7)>=@effectiveMonth
                THEN CAST(JSON_REMOVE(SettingsJson,'$.employees') AS CHAR) END
            FROM modulesettings
            WHERE client_id=@clientId AND IsEnabled=TRUE AND ModuleCode LIKE @pattern
            ORDER BY ModuleCode
            """, new { clientId, effectiveMonth, pattern = TemplateKey(templateId) + "%" }, tx)).AsList();
        var latest = revisions.LastOrDefault().Month;
        if (latest is null || string.CompareOrdinal(effectiveMonth, latest) >= 0) return new(latest);

        // For a backdated change, the next cutover holds the template in effect
        // during the review month. A cutover on that month holds its earlier basis.
        var next = revisions.First(row => string.CompareOrdinal(row.Month, effectiveMonth) > 0);
        var atOrAfter = revisions.First(row => string.CompareOrdinal(row.Month, effectiveMonth) >= 0);
        var review = ReadPriorTemplate(next.Snapshot);
        var earlier = next.Month == atOrAfter.Month ? review : ReadPriorTemplate(atOrAfter.Snapshot);
        var previousEffectiveMonth = earlier.PreviousEffectiveMonth;
        if (review.PreviousEffectiveMonth is { } reviewFrom && string.CompareOrdinal(effectiveMonth, reviewFrom) < 0)
            review = WithoutBaseline(review);
        if (previousEffectiveMonth is { } earlierFrom && string.CompareOrdinal(effectiveMonth, earlierFrom) <= 0)
        {
            earlier = WithoutBaseline(earlier);
            previousEffectiveMonth = effectiveMonth;
        }
        return new(previousEffectiveMonth, review, earlier);
    }

    internal static async Task ReplaceAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId,
        string effectiveMonth, string? previousEffectiveMonth, SalaryTemplateCreateRequest previousTemplate, IReadOnlyList<SalaryTemplateCtcImpactRow> rows,
        IReadOnlyList<LocationSalaryBinding>? previousBindings = null, PriorTemplate? earlierBaseline = null)
    {
        var impact = rows.ToDictionary(row => row.EmployeeId,
            row => new EmployeeImpact(row.OldCtc, row.NewCtc, row.OldNet, row.NewNet));
        var canUsePrevious = rows.All(row => row.OldCtc.HasValue);
        var baseline = earlierBaseline?.Previous ?? (canUsePrevious ? previousTemplate : new SalaryTemplateCreateRequest { Name = previousTemplate.Name, Active = false });
        var bindings = earlierBaseline?.PreviousBindings ?? (canUsePrevious ? previousBindings ?? await ReadTemplateBindingsAsync(db, tx, clientId, templateId) : []);
        var code = TemplateKey(templateId) + effectiveMonth;
        var revision = new Revision(templateId, effectiveMonth, baseline, bindings, impact, previousEffectiveMonth);
        await ClearAsync(db, tx, clientId, templateId);
        await db.ExecuteAsync("""
            INSERT INTO modulesettings (client_id,ModuleCode,IsEnabled,SettingsJson)
            VALUES (@clientId,@code,TRUE,CAST(@document AS JSON))
            """, new { clientId, code, document = JsonSerializer.Serialize(revision, Json) }, tx);
    }

    internal static Task ClearAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId) =>
        db.ExecuteAsync("""
            DELETE FROM modulesettings
            WHERE client_id=@clientId AND (ModuleCode=@pending OR ModuleCode LIKE @pattern)
            """, new { clientId, pending = PendingKey(clientId, templateId), pattern = TemplateKey(templateId) + "%" }, tx);

    internal static async Task SetDateAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId,
        string month, ApprovedCutover? approved, PendingTemplate? pending)
    {
        var cutover = await ResolveCutoverAsync(db, tx, clientId, templateId, month);
        var previous = cutover.EarlierBaseline;
        if (previous is null && pending is not null && month != approved?.EffectiveMonth)
            previous = new(templateId, pending.Previous, pending.PreviousBindings, approved?.EffectiveMonth);
        if (previous is null && approved is not null)
            previous = ReadPriorTemplate(approved.Snapshot);
        previous ??= new(templateId, new() { Active = false }, [], month);
        await ReplaceAsync(db, tx, clientId, templateId, month, previous.PreviousEffectiveMonth, previous.Previous, [], earlierBaseline: previous);
    }

    private static async Task<LocationSalaryBinding[]> ReadTemplateBindingsAsync(MySqlConnection db,
        MySqlTransaction tx, int clientId, long templateId)
    {
        var rules = await LocationSalaryRulesRepository.ReadAsync(db, tx, clientId);
        var templateKey = templateId.ToString(CultureInfo.InvariantCulture);
        return rules.Bindings.Where(binding => binding.TemplateId == templateKey).ToArray();
    }

    // The saved template keeps its identity. Payroll uses the baseline of the first
    // approved cutover after the requested month, or the pending revision baseline.
    internal static async Task<IReadOnlyList<PriorTemplate>> ReadPriorTemplatesAsync(
        MySqlConnection db, MySqlTransaction? tx, int? clientId, string payPeriod)
    {
        IEnumerable<(string Snapshot, bool Pending)> snapshots;
        try
        {
            snapshots = await db.QueryAsync<(string Snapshot, bool Pending)>("""
                SELECT CAST(JSON_REMOVE(m.SettingsJson,'$.employees') AS CHAR) AS Snapshot, FALSE AS Pending
                FROM modulesettings m
                JOIN (
                    SELECT client_id, MIN(ModuleCode) AS Code FROM modulesettings
                    WHERE (@clientId IS NULL OR client_id=@clientId) AND IsEnabled=TRUE AND ModuleCode LIKE @pattern AND RIGHT(ModuleCode,7)>@payPeriod
                    GROUP BY client_id, LEFT(ModuleCode,LENGTH(ModuleCode)-7)
                ) r ON r.Code=m.ModuleCode AND r.client_id=m.client_id
                UNION ALL
                SELECT CAST(SettingsJson AS CHAR), TRUE FROM modulesettings
                WHERE (@clientId IS NULL OR client_id=@clientId) AND IsEnabled=TRUE AND ModuleCode LIKE @pendingPattern
                """, new { clientId, pattern = Prefix + "%", pendingPattern = PendingPrefix + "%", payPeriod }, tx);
        }
        catch (MySqlException error) when (error.Number == 1146) { return []; }

        return snapshots.OrderBy(row => row.Pending)
            .Select(row => ReadPriorTemplate(row.Snapshot))
            .DistinctBy(row => row.TemplateId)
            // The retained baseline only covers months from the previous cutover onward.
            .Select(row => row.PreviousEffectiveMonth is { } from && string.CompareOrdinal(payPeriod, from) < 0
                ? WithoutBaseline(row)
                : row).ToArray();
    }

    private static PriorTemplate ReadPriorTemplate(string? snapshot) =>
        (snapshot is null ? null : JsonSerializer.Deserialize<PriorTemplate>(snapshot, Json)) is { Previous: not null } prior
            ? prior : throw new InvalidOperationException("Could not read the reviewed salary template version.");

    private static PriorTemplate WithoutBaseline(PriorTemplate prior) =>
        prior with { Previous = new() { Name = prior.Previous.Name, Active = false }, PreviousBindings = [] };

    internal static async Task ApplyToSetupAsync(MySqlConnection db, MySqlTransaction? tx, JsonArray structures,
        int? clientId, string payPeriod)
    {
        var byId = (await ReadPriorTemplatesAsync(db, tx, clientId, payPeriod)).ToDictionary(row => row.TemplateId, row => row.Previous);
        foreach (var structure in structures.OfType<JsonObject>())
        {
            if (!long.TryParse(structure["id"]?.ToString(), out var id) || !byId.TryGetValue(id, out var version)) continue;
            structure["name"] = version.Name;
            structure["annualCtc"] = version.AnnualCtc;
            structure["active"] = version.Active;
            structure["pfCappingEnabled"] = version.PfCappingEnabled;
            structure["lines"] = JsonSerializer.SerializeToNode(version.Lines, Json);
        }
    }

    internal static async Task<IEnumerable<EmployeeInfotypeRecord>> ReadEmployeeHistoryAsync(MySqlConnection db, int employeeId)
    {
        // The employee lookup also binds each result to the employee's current client.
        var path = "$.employees.\"" + employeeId.ToString(CultureInfo.InvariantCulture) + "\"";
        IEnumerable<ImpactRecord> rows;
        try
        {
            rows = await db.QueryAsync<ImpactRecord>("""
                SELECT CAST(m.Id AS SIGNED) AS Id, e.ClientId, RIGHT(m.ModuleCode,7) AS EffectiveMonth,
                  CAST(JSON_UNQUOTE(JSON_EXTRACT(m.SettingsJson,'$.templateId')) AS SIGNED) AS TemplateId,
                  JSON_UNQUOTE(JSON_EXTRACT(m.SettingsJson,'$.previous.name')) AS TemplateName,
                  CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(JSON_EXTRACT(m.SettingsJson,@path),'$.oldCtc')), 'null') AS DECIMAL(18,2)) AS OldCtc,
                  CAST(JSON_UNQUOTE(JSON_EXTRACT(JSON_EXTRACT(m.SettingsJson,@path),'$.newCtc')) AS DECIMAL(18,2)) AS NewCtc,
                  CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(JSON_EXTRACT(m.SettingsJson,@path),'$.oldNet')), 'null') AS DECIMAL(18,2)) AS OldNet,
                  CAST(JSON_UNQUOTE(JSON_EXTRACT(JSON_EXTRACT(m.SettingsJson,@path),'$.newNet')) AS DECIMAL(18,2)) AS NewNet,
                  m.CreatedAt
                FROM employees e JOIN modulesettings m ON m.client_id=e.ClientId
                WHERE e.Id=@employeeId AND m.IsEnabled=TRUE AND m.ModuleCode LIKE @pattern
                  AND JSON_EXTRACT(m.SettingsJson,@path) IS NOT NULL
                """, new { employeeId, path, pattern = Prefix + "%" });
        }
        catch (MySqlException error) when (error.Number == 1146) { return []; }
        return rows.Select(row => new EmployeeInfotypeRecord
        {
            Id = -1_000_000_000_000L - row.Id,
            EmployeeId = employeeId,
            ClientId = row.ClientId,
            InfotypeCode = "0008",
            InfotypeName = "Basic Pay",
            ActionType = "Salary Template Revision",
            Status = string.CompareOrdinal(row.EffectiveMonth, EmployeeEmploymentRules.Today.ToString("yyyy-MM", CultureInfo.InvariantCulture)) > 0
                ? "Scheduled" : "Historical",
            EffectiveFrom = DateTime.ParseExact(row.EffectiveMonth + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture),
            CreatedAt = row.CreatedAt,
            DataJson = JsonSerializer.Serialize(new { SalaryStructureId = row.TemplateId, row.TemplateName,
                PreviousMonthlyCtc = row.OldCtc, CalculatedMonthlyCtc = row.NewCtc, PreviousMonthlyNet = row.OldNet,
                CalculatedMonthlyNet = row.NewNet })
        });
    }
}
