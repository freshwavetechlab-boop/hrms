using Payroll.API.Models;
using System.Text.RegularExpressions;

namespace Payroll.API.Services;

public static class PayrollValueCatalogue
{
    internal const string DobMonth = "DOB_MONTH";
    internal const string PayrollMonth = "PAYROLL_MONTH";
    internal const string BirthdayMonth = "BIRTHDAY_MONTH_ELIGIBLE";
    internal const string PfIncluded = "PF_INCLUDED";
    internal const string PfMonthlyCeiling = "PF_MONTHLY_CEILING";
    internal const string WageRate = "WAGE_RATE";
    public static readonly IReadOnlyList<PayrollValueDefinition> SystemValues = new List<PayrollValueDefinition>
    {
        new("CTC", "Monthly CTC target, not actual gross pay.", "Annual CTC / 12", "Amount", "300000 / 12 = 25000", "Annual salary or template target"),
        new("MONTHLY_CTC", "Same monthly target as CTC.", "Annual CTC / 12", "Amount", "300000 / 12 = 25000", "Annual salary or template target"),
        new("ANNUAL_CTC", "Annual salary target.", "Employee salary / template", "Amount", "300000 per year", "Annual salary or template target"),
        new("GROSS", "Total gross earnings for the selected payroll period.", "Payable earnings and reimbursements including period earnings", "Amount", "20000 earnings + 1000 allowance = 21000", "Payroll calculation"),
        new("PAYROLL_DAYS", "Denominator days for the employee's payroll period.", "Attendance policy / pay period", "Days", "30", "Required payroll input"),
        new("TOTAL_DAYS", "Alias of PAYROLL_DAYS.", "Attendance policy / pay period", "Days", "30", "Required payroll input"),
        new("WORKING_DAYS", "Legacy alias of PAYROLL_DAYS; does not independently exclude weekends.", "Attendance policy / pay period", "Days", "30, even with fewer calendar working days", "Required payroll input", true),
        new("PAYABLE_DAYS", "Days payable, including fractions under attendance policy.", "Attendance result", "Days", "22.5", "Required input; zero is valid"),
        new("PRESENT_DAYS", "Recorded present days, which may differ from payable days.", "Attendance result", "Days", "20 present plus 2 paid leave may mean 22 payable", "Required input; zero is valid"),
        new("LOP_DAYS", "Payroll days minus payable days, minimum zero.", "Payroll engine", "Days", "30 - 26 = 4", "Resolved attendance"),
        new("OT_HOURS", "Approved hours entered for the employee's payroll month.", "Monthly Attendance", "Hours", "12.5", "Zero when overtime is off or hours are blank"),
        new("SHIFT_HOURS", "Normal hours per shift for this employee in the attendance cycle.", "Attendance policy", "Hours", "8", "Resolved for approved overtime"),
        new(PfIncluded, "1 when employee PF is included, 0 when excluded. Independent of capping.", "Employee Basic Pay", "Flag", "IF(PF_INCLUDED, 1, 0)", "Template previews default to included"),
        new(PfMonthlyCeiling, "Full monthly statutory PF wage ceiling at the end of the selected pay month, before attendance.", "Statutory Setup / PF", "Amount", "MIN(BASIC, PF_MONTHLY_CEILING)", "Uses the dated ceiling even when employee PF is excluded"),
        new(WageRate, "Daily wage for the employee category in this payroll period.", "Salary Rules / Category / Wage Rates", "Amount", "WAGE_RATE * PAYROLL_DAYS", "Requires a client rate for the selected category when used"),
        new(DobMonth, "Birth month number (1 to 12), independent of the birthday allowance switch.", "Employee Master / date of birth", "Month", "IF(DOB_MONTH = PAYROLL_MONTH, 750, 0)", "Zero without a valid date of birth"),
        new(PayrollMonth, "Month number (1 to 12) of the selected pay period.", "Payroll month", "Month", "IF(PAYROLL_MONTH = 12, 1, PAYROLL_MONTH + 1)", "Zero without a selected payroll month"),
        new(BirthdayMonth, "1 when the birthday allowance is included and the birth month matches the payroll month, otherwise 0.", "Employee Master / payroll month", "Flag", "BIRTHDAY_MONTH_ELIGIBLE * 500", "Zero without a valid employee date of birth or payroll month"),
        new("EARNINGS_BEFORE_THIS", "Full-period earnings/reimbursements calculated before this line.", "Earlier components", "Amount", "10000 + 2000 = 12000", "Order-dependent; not final gross"),
        new("FIXED_EARNINGS_BEFORE_THIS", "Earlier full-period earnings marked Fixed Pay.", "Earlier components", "Amount", "Excludes Variable Pay incentive", "Order-dependent; not final gross"),
        new("FIXED_EARNINGS", "Alias of FIXED_EARNINGS_BEFORE_THIS.", "Earlier components", "Amount", "Excludes Variable Pay incentive", "Order-dependent; not final gross"),
        new("GROSS_EARNED", "Legacy name for earned earnings BEFORE this line. Prefer EARNED_EARNINGS_BEFORE_THIS.", "Earlier components", "Amount", "15000 wages + 1000 allowance = 16000", "Order-dependent; not final gross", true),
        new("EARNED_EARNINGS_BEFORE_THIS", "Earned earnings/reimbursements calculated before this line.", "Earlier components", "Amount", "15000 wages + 1000 allowance = 16000", "Order-dependent; not final gross"),
        new("MONTHLY_EARNINGS_BEFORE_THIS", "Explicit alias of EARNINGS_BEFORE_THIS: before attendance.", "Earlier components", "Amount", "Monthly 18000 remains 18000 here", "Order-dependent; not final gross")
    }.AsReadOnly();
    public static readonly HashSet<string> Names = SystemValues.Select(v => v.Token).ToHashSet(StringComparer.OrdinalIgnoreCase);

    public static Dictionary<string, decimal> Resolve(decimal monthly, int period, decimal present, decimal payable, Dictionary<string, decimal> calculated) => new(calculated, StringComparer.OrdinalIgnoreCase)
    {
        ["CTC"] = monthly, ["MONTHLY_CTC"] = monthly, ["ANNUAL_CTC"] = monthly * 12,
        ["PAYROLL_DAYS"] = period, ["TOTAL_DAYS"] = period, ["WORKING_DAYS"] = period,
        ["PRESENT_DAYS"] = present, ["PAYABLE_DAYS"] = payable, ["LOP_DAYS"] = Math.Max(0, period - payable),
        ["OT_HOURS"] = calculated.GetValueOrDefault("OT_HOURS"), ["SHIFT_HOURS"] = calculated.GetValueOrDefault("SHIFT_HOURS"),
        [DobMonth] = calculated.GetValueOrDefault(DobMonth),
        [PayrollMonth] = calculated.GetValueOrDefault(PayrollMonth),
        [BirthdayMonth] = calculated.GetValueOrDefault(BirthdayMonth),
        ["EARNED_EARNINGS_BEFORE_THIS"] = calculated.GetValueOrDefault("GROSS_EARNED"),
        ["MONTHLY_EARNINGS_BEFORE_THIS"] = calculated.GetValueOrDefault("EARNINGS_BEFORE_THIS")
    };

    public static IReadOnlyList<PayrollValueDefinition> Build(PayrollCatalogueRequest request)
    {
        if (request.Components is null || request.Components.Count > 2000 || request.Components.Any(c => c is null || string.IsNullOrWhiteSpace(c.Id) || c.Id.Length > 40 || c.Name is null || c.Name.Length > 200 || !Regex.IsMatch(c.Code ?? "", @"^[A-Za-z][A-Za-z0-9_]{0,79}$"))) throw new InvalidOperationException("Provide valid component names and codes (maximum 2000).");
        if (request.Components.Any(c => LocationSalaryRules.IsReservedOperandToken(c.Code)))
            throw new InvalidOperationException("LOCATION_<component>_RATE and LOCATION_<component>_VALUE are reserved for server-configured salary operands and cannot be supplied as component codes.");
        var rows = new List<PayrollValueDefinition>(SystemValues);
        rows.AddRange(EmployeeSkillFormula.StandardCategories.Select(EmployeeSkillFormula.Definition));
        foreach (var c in request.Components.Where(c => c.Active && c.Id != request.ExcludeComponentId).DistinctBy(c => c.Code.ToUpperInvariant()))
        {
            var available = request.IncludedComponentIds is null ? "Add this component to templates referencing it" : request.IncludedComponentIds.Contains(c.Id) ? "Included in this template" : "Missing from this template; add it before using";
            foreach (var suffix in new[] { "", "_MONTHLY", "_EARNED" })
                rows.Add(new(c.Code.ToUpperInvariant() + suffix, $"{c.Name}: {(suffix == "_EARNED" ? "after attendance" : "full-period value; daily rate x payroll days for daily wages")}", "Calculated component / employee salary assignment", "Amount", suffix == "_EARNED" ? "18000 x 15/30 = 9000" : "Monthly 18000; daily 700 x 30 = 21000", available, false, c.Id));
        }
        return rows;
    }
}
