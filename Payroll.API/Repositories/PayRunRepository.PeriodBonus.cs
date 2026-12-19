using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    public sealed record PeriodBonusOption(long Id, string Name);

    public async Task<IReadOnlyList<PeriodBonusOption>> ListPeriodBonusOptionsAsync()
    {
        await using var db = CreateConnection();
        await db.OpenAsync();
        var setupJson = await PayrollDataTableStore.GetSetupJsonAsync(db);
        var policies = SettingsRepository.PoliciesFromSetup(setupJson);
        if (policies.BonusComponentId is not long componentId) return [];
        var component = ReadPayrollSetup(setupJson).Components.FirstOrDefault(row => row.Id == componentId.ToString(CultureInfo.InvariantCulture));
        return IsBonusEarning(component) ? [new(componentId, component!.Name)] : [];
    }

    private static bool IsBonusEarning(PayrollComponent? component) => component is { Active: true }
        && component.Category.Equals("Earning", StringComparison.OrdinalIgnoreCase)
        && (component.Code.Contains("bonus", StringComparison.OrdinalIgnoreCase) || component.Name.Contains("bonus", StringComparison.OrdinalIgnoreCase)
            || component.ComponentType.Contains("bonus", StringComparison.OrdinalIgnoreCase));

    internal static void ValidateStatutoryBonusComponent(long componentId, StatutoryBonusPolicy policy, string setupJson) =>
        ResolveConfiguredStatutoryBonus(componentId, policy, ReadPayrollSetup(setupJson).Components);

    private static PayrollComponent ResolveConfiguredStatutoryBonus(long id, StatutoryBonusPolicy policy, List<PayrollComponent> components)
    {
        var component = components.FirstOrDefault(row => row.Id == id.ToString(CultureInfo.InvariantCulture));
        if (id <= 0 || !IsBonusEarning(component) || component is null)
            throw new InvalidOperationException("Select an active bonus earning in Statutory Setup.");
        var code = policy.WageComponentCode;
        if (!Regex.IsMatch(code, "^[A-Z][A-Z0-9_]*$") || !components.Any(row => row.Id != component.Id && row.Code == code
                && row.Active && IsPayableEarningCategory(row.Category)))
            throw new InvalidOperationException("Select a separate active earning as the statutory bonus wage base.");
        var earned = $"{code}_EARNED";
        if (policy.CalculationCeiling is decimal ceiling)
            earned = FormattableString.Invariant($"MIN({earned},{ceiling}*PAYABLE_DAYS/PAYROLL_DAYS)");
        var formula = FormattableString.Invariant($"{earned}*{policy.Rate}%");
        if (policy.EligibilityCeiling is decimal limit)
            formula = FormattableString.Invariant($"IF({code}_MONTHLY<={limit},{formula},0)");
        return component with { CalculationType = "Formula", BaseComponent = code, Formula = formula, ProRata = false, IsCentrallyConfiguredBonus = true };
    }

    private static void ValidateRequestedStatutoryBonus(long componentId, string runType, string setupJson)
    {
        if (SettingsRepository.PoliciesFromSetup(setupJson).BonusComponentId != componentId)
            throw new InvalidOperationException("Select the bonus configured in Statutory Setup. Reload Regular Run if the setup changed.");
        ResolvePeriodBonus(componentId, runType, setupJson);
    }

    private static string ApplyStatutoryBonusSnapshot(string setupJson, PayRunBonusPolicySnapshot? snapshot)
    {
        if (snapshot is null) return setupJson;
        var root = JsonNode.Parse(setupJson)?.AsObject() ?? new JsonObject();
        var policies = root["statutoryPolicies"] as JsonObject ?? new JsonObject();
        root["statutoryPolicies"] = policies;
        policies["bonusComponentId"] = JsonSerializer.SerializeToNode(snapshot.ComponentId);
        policies["bonus"] = JsonSerializer.SerializeToNode(snapshot.Policy, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        return root.ToJsonString();
    }

    private static PayRunBonusPolicySnapshot? ReadStatutoryBonusSnapshot(string? requestJson) =>
        string.IsNullOrWhiteSpace(requestJson) ? null : JsonSerializer.Deserialize<CreatePayRunRequest>(requestJson,
            new JsonSerializerOptions { PropertyNameCaseInsensitive = true })?.StatutoryBonusSnapshot;

    private static PayrollComponent? ResolvePeriodBonus(long? componentId, string runType, string setupJson)
    {
        if (!componentId.HasValue) return null;
        if (runType != "Regular")
            throw new InvalidOperationException("A calculated period bonus can only be applied in Regular Run.");
        var id = componentId.Value.ToString(CultureInfo.InvariantCulture);
        var components = ReadPayrollSetup(setupJson).Components;
        var configured = SettingsRepository.PoliciesFromSetup(setupJson);
        if (componentId == configured.BonusComponentId && configured.Bonus is not null)
            return ResolveConfiguredStatutoryBonus(componentId.Value, configured.Bonus, components);

        var component = components.SingleOrDefault(item => item.Id == id);
        if (componentId <= 0 || !IsBonusEarning(component) || component is null
            || NormalizeCalculationType(component.CalculationType) != "Formula" || string.IsNullOrWhiteSpace(component.Formula))
            throw new InvalidOperationException("In Statutory Setup, select an active Bonus earning with a saved calculation.");
        // Existing percentage component setups can store a bare rate and a separate calculation base.
        var formula = ComponentFormula(new SalaryStructureLine(id, "", "", "", "", "", ""), component);
        return component with { Formula = formula };
    }

    private static long? SavedPeriodBonusComponentId(string? requestJson)
    {
        if (string.IsNullOrWhiteSpace(requestJson)) return null;
        using var document = JsonDocument.Parse(requestJson);
        if (document.RootElement.ValueKind != JsonValueKind.Object) return null;
        foreach (var property in document.RootElement.EnumerateObject())
            if (property.Name.Equals(nameof(CreatePayRunRequest.BonusComponentId), StringComparison.OrdinalIgnoreCase))
                return property.Value.ValueKind == JsonValueKind.Null ? null : property.Value.GetInt64();
        return null;
    }

    private static decimal SavedPeriodBonusAmount(string detailsJson)
    {
        using var document = JsonDocument.Parse(detailsJson);
        return document.RootElement.ValueKind != JsonValueKind.Array ? 0 : document.RootElement.EnumerateArray()
            .Where(line => line.ValueKind == JsonValueKind.Object && line.TryGetProperty("periodBonus", out _))
            .Sum(line => line.GetProperty("amount").GetDecimal());
    }

    private static decimal PayrollEarnedAmount(CalculatedPayrollComponent row, decimal factor, decimal payableDays) =>
        row.EarnedOverride ?? (row.DailyRate is decimal rate ? decimal.Round(rate * payableDays, 2)
            : row.Component.ProRata ? decimal.Round(row.Monthly * factor, 2) : row.Monthly);

    private static (decimal Amount, decimal Basic, string Basis) CalculatePeriodBonus(PayrollComponent bonus, PayRunSourceEmployee employee,
        IReadOnlyList<CalculatedPayrollComponent> salary, IReadOnlyList<PayrollAdjustment> adjustments,
        int payrollDays, decimal? presentDays, decimal payableDays, decimal factor, GrossBasis grossBasis)
    {
        bool SameCode(string code) => code.Equals(bonus.Code, StringComparison.OrdinalIgnoreCase);
        if (salary.Any(row => row.Component.Id == bonus.Id || SameCode(row.Component.Code))
            || adjustments.Any(row => row.Amount > 0 && IsCashAdjustmentEarning(row)
                && (row.ComponentId.ToString(CultureInfo.InvariantCulture) == bonus.Id || SameCode(row.ComponentCode))))
            return (0, 0, "");

        var values = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase);
        var earned = 0m;
        var monthly = 0m;
        var fixedMonthly = 0m;
        foreach (var row in salary)
        {
            var earnedAmount = PayrollEarnedAmount(row, factor, payableDays);
            foreach (var key in new[] { row.Component.Id, row.Component.Code })
            {
                values[key] = bonus.ProRata ? earnedAmount : row.Monthly;
                values[$"{key}_MONTHLY"] = row.Monthly;
                values[$"{key}_EARNED"] = earnedAmount;
            }
            if (!IsPayableEarningCategory(row.Component.Category)) continue;
            earned += earnedAmount;
            monthly += row.Monthly;
            if (row.Component.PayType == "Fixed Pay") fixedMonthly += row.Monthly;
        }
        var baseCode = bonus.IsCentrallyConfiguredBonus ? bonus.BaseComponent : "BASIC";
        if (!values.TryGetValue($"{baseCode}_MONTHLY", out var monthlyWage) && bonus.IsCentrallyConfiguredBonus)
            throw new InvalidOperationException($"{employee.EmployeeCode}: the selected Statutory Bonus wage base {baseCode} is missing from this salary template.");
        if (monthlyWage <= 0) return (0, 0, "");
        values["EARNINGS_BEFORE_THIS"] = monthly;
        values["FIXED_EARNINGS_BEFORE_THIS"] = values["FIXED_EARNINGS"] = fixedMonthly;
        values["GROSS_EARNED"] = earned;

        var references = FormulaReferences(bonus.Formula).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (references.Contains("GROSS")) values["GROSS"] = grossBasis.Required;
        if (!presentDays.HasValue && references.Contains("PRESENT_DAYS"))
            throw new InvalidOperationException($"{employee.EmployeeCode}: the bonus formula needs actual presence. Review the recorded attendance.");
        var amount = EvaluateFormula(bonus.Formula, employee.AnnualCtc / 12m, payrollDays, presentDays.GetValueOrDefault(), payableDays, values);
        var usesMonthly = references.Contains($"{baseCode}_MONTHLY") || references.Contains(baseCode) && !bonus.ProRata;
        var usesEarned = references.Contains($"{baseCode}_EARNED") || references.Contains(baseCode) && bonus.ProRata;
        var basis = usesEarned && usesMonthly ? "Mixed" : usesEarned ? "Earned" : usesMonthly ? "Monthly" : "Formula";
        var basic = basis == "Earned" ? values[$"{baseCode}_EARNED"] : basis == "Monthly" ? values[$"{baseCode}_MONTHLY"] : values[baseCode];
        return (Math.Max(0, decimal.Round(amount, 2)), basic, basis);
    }
}
