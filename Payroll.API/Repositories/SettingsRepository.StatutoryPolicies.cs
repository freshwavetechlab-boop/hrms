using System.Text.Json;
using System.Text.Json.Nodes;
using Dapper;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class SettingsRepository
{
    private static readonly JsonSerializerOptions StatutoryPolicyJson = new(JsonSerializerDefaults.Web);

    internal static StatutoryPolicies ReadStatutoryPolicies(string? json) =>
        string.IsNullOrWhiteSpace(json) ? new(null, null, null, null)
        : JsonSerializer.Deserialize<StatutoryPolicies>(json, StatutoryPolicyJson) ?? new(null, null, null, null);

    public async Task<StatutoryPolicies> GetStatutoryPoliciesAsync()
    {
        await using var db = Connection();
        await db.OpenAsync();
        var json = await db.ExecuteScalarAsync<string>("""
            SELECT CAST(JSON_EXTRACT(SetupJson, '$.statutoryPolicies') AS CHAR)
            FROM payrollsetups ORDER BY Id LIMIT 1
            """);
        return ReadStatutoryPolicies(json);
    }

    public async Task<StatutoryPolicies> SaveStatutoryPolicyAsync(string section, StatutoryPolicies policy)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var saved = await db.QueryFirstOrDefaultAsync<(int Id, string? Policies)>("""
            SELECT Id, CAST(JSON_EXTRACT(SetupJson, '$.statutoryPolicies') AS CHAR) Policies
            FROM payrollsetups ORDER BY Id LIMIT 1 FOR UPDATE
            """, transaction: tx);
        var current = ReadStatutoryPolicies(saved.Policies);
        var next = section switch
        {
            "esic" => current with { Esic = ValidateEsic(policy.Esic) },
            "gratuity" => current with { Gratuity = ValidateGratuity(policy.Gratuity) },
            "lwf" => current with { Lwf = ValidateLwf(policy.Lwf) },
            "bonus" => current with { BonusComponentId = policy.BonusComponentId, Bonus = policy.BonusComponentId.HasValue ? ValidateBonus(policy.Bonus) : null },
            _ => throw new InvalidOperationException("Choose a statutory policy section.")
        };
        if (section == "bonus" && policy.BonusComponentId.HasValue)
            PayRunRepository.ValidateStatutoryBonusComponent(policy.BonusComponentId.Value, next.Bonus!,
                await PayrollDataTableStore.GetSetupJsonAsync(db, tx));
        if (section == "esic" && next.Esic is { Enabled: true } esic)
            PayRunRepository.ValidateEsicWageComponents(esic, await PayrollDataTableStore.GetSetupJsonAsync(db, tx));

        var json = JsonSerializer.Serialize(next, StatutoryPolicyJson);
        if (saved.Id > 0)
            await db.ExecuteAsync("UPDATE payrollsetups SET SetupJson=JSON_SET(COALESCE(SetupJson, JSON_OBJECT()), '$.statutoryPolicies', JSON_EXTRACT(@json, '$')) WHERE Id=@Id",
                new { saved.Id, json }, tx);
        else
            await db.ExecuteAsync("INSERT INTO payrollsetups (SetupJson) VALUES (JSON_OBJECT('statutoryPolicies', JSON_EXTRACT(@json, '$')))", new { json }, tx);
        await tx.CommitAsync();
        return next;
    }

    internal static StatutoryPolicies PoliciesFromSetup(string setupJson)
    {
        var json = JsonNode.Parse(setupJson) as JsonObject;
        return ReadStatutoryPolicies(json?["statutoryPolicies"]?.ToJsonString());
    }

    private static EsicPolicy ValidateEsic(EsicPolicy? policy)
    {
        if (policy is null || policy.WageCeiling <= 0 || policy.EmployeeRate is < 0 or > 100 || policy.EmployerRate is < 0 or > 100
            || policy.WageComponentCodes is not { Count: > 0 } || policy.WageComponentCodes.Any(string.IsNullOrWhiteSpace))
            throw new InvalidOperationException("Enter an ESIC wage ceiling, valid rates and at least one wage component.");
        return policy with { WageComponentCodes = policy.WageComponentCodes.Select(code => code.Trim().ToUpperInvariant()).Distinct().ToArray() };
    }

    private static GratuityPolicy ValidateGratuity(GratuityPolicy? policy)
    {
        if (policy is null || policy.MinimumServiceYears < 0 || policy.DaysPerYear <= 0 || policy.WageDivisor <= 0 || policy.MaximumPayout <= 0)
            throw new InvalidOperationException("Enter valid gratuity service years, days per year, divisor and maximum payout.");
        return policy;
    }

    private static StatutoryBonusPolicy ValidateBonus(StatutoryBonusPolicy? policy)
    {
        if (policy is null || string.IsNullOrWhiteSpace(policy.WageComponentCode) || policy.Rate is <= 0 or > 100
            || policy.EligibilityCeiling is <= 0 || policy.CalculationCeiling is <= 0)
            throw new InvalidOperationException("Choose a bonus wage base and enter a valid rate and ceilings.");
        return policy with { WageComponentCode = policy.WageComponentCode.Trim().ToUpperInvariant() };
    }

    private static IReadOnlyList<LwfPolicy> ValidateLwf(IReadOnlyList<LwfPolicy>? policies)
    {
        if (policies is null || policies.Any(policy => policy is null || string.IsNullOrWhiteSpace(policy.State)
                || policy.DeductionMonths is not { Count: > 0 } || policy.DeductionMonths.Any(month => month is < 1 or > 12)
                || policy.WageCeiling is <= 0 || policy.EmployeeAmount < 0 || policy.EmployerAmount < 0)
            || policies.Select(policy => policy.State.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).Count() != policies.Count)
            throw new InvalidOperationException("Enter one LWF rule per state, valid deduction months and contribution amounts.");
        return policies.Select(policy => policy with { State = policy.State.Trim(), DeductionMonths = policy.DeductionMonths.Distinct().Order().ToArray() }).ToArray();
    }
}
