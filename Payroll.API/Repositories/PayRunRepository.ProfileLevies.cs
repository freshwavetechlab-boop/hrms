using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    private static bool IsEmployeeLwfLine(PayrollComponent c) => IsDeductionCategory(c.Category)
        && (c.StatutoryType.Equals("LWF Employee", StringComparison.OrdinalIgnoreCase)
            || c.Code is "LWF" or "LWF_EE" or "LWF_EMPLOYEE" or "EMPLOYEE_LWF");

    private static bool IsEmployerLwfLine(PayrollComponent c) => c.Category == "Benefit"
        && (c.StatutoryType.Equals("LWF Employer", StringComparison.OrdinalIgnoreCase)
            || c.Code is "LWF_ER" or "LWF_EMPLOYER" or "EMPLOYER_LWF");

    private static bool IsProfileMonthlyLevy(PayrollComponent c) =>
        IsDeductionCategory(c.Category) && ReviewedPeriodProfessionalTax.IsPt(c.Code, c.StatutoryType)
        || IsEmployeeLwfLine(c) || IsEmployerLwfLine(c) || IsEsicContribution(c);

    private static bool IsMonthlyProfileRule(List<CalculatedPayrollComponent> paid)
    {
        var rule = paid[^1].Component;
        // An excluded, reviewed or explicitly supplied amount is authoritative.
        // Per-location results are already assessed in their own state scope.
        if (paid.Any(p => p.LocationParts?.Any(part => part.Scope != "Monthly") == true
            || NormalizeCalculationType(p.Component.CalculationType) is not ("Slab Based" or "Formula")
            || IsEditableTemplateInput(p.Component.CalculationType, p.Component.Formula))) return false;

        // Only consolidate ESIC rounding when every paid segment has the same
        // covered wage rule. Never infer coverage from a blended salary.
        return !IsEsicContribution(rule) || paid.All(p => p.EsicCovered == true && p.Component.Formula == rule.Formula);
    }

    private static void ApplyProfileMonthlyRules(PayRunSourceEmployee employee, string month, int divisor,
        decimal? present, decimal payable, GrossBasis gross, List<SalaryShare> shares,
        List<CalculatedPayrollComponent> salary, List<PayrollComponent> rules, List<PayrollSimulationLine>? trace)
    {
        var earnings = salary.Where(l => IsPayableEarningCategory(l.Component.Category)).ToList();
        var earnedGross = StructureGross(earnings, divisor, payable);
        var target = employee.SimulationAnnualCtc is decimal ctc ? decimal.Round(ctc / 12m, 2)
            : decimal.Round(shares.Sum(s => s.Profile.AnnualCtc * s.Weight) / 12m, 2);
        var values = new Dictionary<string, decimal>(employee.LocationOperands, StringComparer.OrdinalIgnoreCase);
        if (employee.NamedInputs is { } named)
            foreach (var input in named.Values) values[input.Key] = input.Value;
        ResolvePayrollMonths(employee.PayrollDateOfBirth, month, employee.PersonalJson).SetValues(values);
        employee.PfInputs.SetValues(values);
        values["OT_HOURS"] = employee.Overtime?.Hours ?? 0;
        values["SHIFT_HOURS"] = employee.Overtime?.ShiftHours ?? 0;
        values["GROSS"] = gross.Amount ?? earnedGross;
        values["GROSS_EARNED"] = earnedGross;
        values["EARNINGS_BEFORE_THIS"] = earnings.Sum(l => l.Monthly);
        values["FIXED_EARNINGS"] = values["FIXED_EARNINGS_BEFORE_THIS"] =
            earnings.Where(l => l.Component.PayType == "Fixed Pay").Sum(l => l.Monthly);

        void SetLine(CalculatedPayrollComponent line)
        {
            foreach (var key in new[] { line.Component.Id, line.Component.Code })
            {
                values[key] = values[key + "_MONTHLY"] = line.Monthly;
                values[key + "_EARNED"] = line.EarnedOverride ?? line.Monthly;
            }
        }
        foreach (var line in salary) SetLine(line);

        foreach (var rule in rules)
        {
            var index = salary.FindIndex(l => l.Component.Id == rule.Id);
            var component = rule with { ProRata = false };
            var formula = component.Formula;
            foreach (var token in FormulaReferences(formula).Where(EmployeeSkillFormula.IsToken))
                values.TryAdd(token, EmployeeSkillFormula.Value(token, employee.PayrollSkillCategory, employee.Designation, employee.PayrollEmploymentType));
            if (ReferencesWageRate(formula) && employee.Wages?.Resolve(payable, divisor) is decimal rate)
                values[PayrollValueCatalogue.WageRate] = rate;
            var slab = NormalizeCalculationType(component.CalculationType) == "Slab Based";
            var raw = slab ? SlabValue(formula, earnedGross)
                : EvaluateComponentFormula(component, formula, target, divisor, present ?? 0, payable, values);
            var amount = Math.Max(0, PostAmount(raw, salary[index].Precision, gross));
            salary[index] = salary[index] with { Component = component, Monthly = amount, EarnedOverride = amount };
            SetLine(salary[index]);

            if (trace is null) continue;
            var at = trace.FindIndex(t => t.ComponentId == component.Id || t.Code == component.Code);
            if (at < 0) continue;
            var resolved = PayrollValueCatalogue.Resolve(target, divisor, present ?? 0, payable, values);
            var detail = CreateSimulationTrace(component, formula, raw, amount, amount, null, payable, false, false, resolved);
            if (slab) detail.Inputs["GROSS_EARNED"] = earnedGross;
            trace[at] = detail with
            {
                Source = trace[at].Source, Rounding = RoundingDescription(salary[index].Precision),
                TemplateRoundingDigits = TemplateDigits(salary[index].Precision),
                Substituted = slab ? $"Monthly slab on earned gross {earnedGross}" : detail.Substituted,
                NamedOperands = trace[at].NamedOperands, UnroundedEarned = raw
            };
        }
    }
}
