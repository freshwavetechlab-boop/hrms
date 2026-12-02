using System.Globalization;
using System.Text.Json;
using Dapper;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    public sealed record PeriodBonusOption(long Id, string Name);

    private sealed record PeriodBonusOptionRow(long Id, string Code, string Name, string ComponentType,
        string Category, string CalculationType, string Formula);

    public async Task<IReadOnlyList<PeriodBonusOption>> ListPeriodBonusOptionsAsync()
    {
        await using var db = CreateConnection();
        await db.OpenAsync();
        var rows = await db.QueryAsync<PeriodBonusOptionRow>("""
            SELECT Id,Code,Name,ComponentType,Category,CalculationType,Formula
            FROM salarycomponents WHERE Active=TRUE AND Category='Earning' AND TRIM(Formula)<>''
            ORDER BY Name,Id
            """);
        return rows.Where(row => IsPeriodBonusOption(row.Category, row.CalculationType, row.Formula, row.Code, row.Name, row.ComponentType))
            .Select(row => new PeriodBonusOption(row.Id, row.Name)).ToArray();
    }

    private static bool IsPeriodBonusOption(string category, string calculationType, string formula,
        string code, string name, string componentType) => category.Equals("Earning", StringComparison.OrdinalIgnoreCase)
        && NormalizeCalculationType(calculationType) == "Formula" && !string.IsNullOrWhiteSpace(formula)
        && (code.Contains("bonus", StringComparison.OrdinalIgnoreCase) || name.Contains("bonus", StringComparison.OrdinalIgnoreCase)
            || componentType.Contains("bonus", StringComparison.OrdinalIgnoreCase));

    private static PayrollComponent? ResolvePeriodBonus(long? componentId, string runType, string setupJson)
    {
        if (!componentId.HasValue) return null;
        if (runType != "Regular")
            throw new InvalidOperationException("A calculated period bonus can only be applied in Regular Run.");
        var id = componentId.Value.ToString(CultureInfo.InvariantCulture);
        var component = ReadPayrollSetup(setupJson).Components.SingleOrDefault(item => item.Id == id);
        if (componentId <= 0 || component is not { Active: true }
            || !IsPeriodBonusOption(component.Category, component.CalculationType, component.Formula, component.Code, component.Name, component.ComponentType))
            throw new InvalidOperationException("Choose an active Bonus earning with a formula in Salary Components.");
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
        int payrollDays, decimal? presentDays, decimal payableDays, decimal factor)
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
        // The selected employee needs a calculated basic salary to earn this bonus.
        if (values.GetValueOrDefault("BASIC_MONTHLY") <= 0) return (0, 0, "");
        values["EARNINGS_BEFORE_THIS"] = monthly;
        values["FIXED_EARNINGS_BEFORE_THIS"] = values["FIXED_EARNINGS"] = fixedMonthly;
        values["GROSS_EARNED"] = earned;

        var references = FormulaReferences(bonus.Formula).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (!presentDays.HasValue && references.Contains("PRESENT_DAYS"))
            throw new InvalidOperationException($"{employee.EmployeeCode}: the bonus formula needs actual presence. Review the recorded attendance.");
        var amount = EvaluateFormula(bonus.Formula, employee.AnnualCtc / 12m, payrollDays, presentDays.GetValueOrDefault(), payableDays, values);
        var usesMonthly = references.Contains("BASIC_MONTHLY") || references.Contains("BASIC") && !bonus.ProRata;
        var usesEarned = references.Contains("BASIC_EARNED") || references.Contains("BASIC") && bonus.ProRata;
        var basis = usesEarned && usesMonthly ? "Mixed" : usesEarned ? "Earned" : usesMonthly ? "Monthly" : "Formula";
        var basic = basis == "Earned" ? values["BASIC_EARNED"] : basis == "Monthly" ? values["BASIC_MONTHLY"] : values["BASIC"];
        return (Math.Max(0, decimal.Round(amount, 2)), basic, basis);
    }
}
