using System.Globalization;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    private static void ApplyMonthlySplitLevies(PayRunSourceEmployee employee, PayrollSetupData setup, string month,
        List<CalculatedPayrollComponent> salary, List<MonthlySplitLine> parts, List<PayrollSimulationLine>? trace)
    {
        var states = parts.Where(p => p.PayableDays > 0 && !string.IsNullOrWhiteSpace(p.State))
            .GroupBy(p => p.State.Trim(), StringComparer.OrdinalIgnoreCase).ToArray();
        bool WorkedIn(string state) => states.Any(g => g.Key.Equals(state, StringComparison.OrdinalIgnoreCase));
        var usePt = setup.ProfessionalTax.Enabled && setup.ProfessionalTax.Slabs.Any(s => s.Active && WorkedIn(s.State));
        var useLwf = setup.Lwf?.Any(r => WorkedIn(r.State)) == true;
        if (!usePt && !useLwf) return;

        if (salary.Any(r => IsCombinedLevy(r.Component.Code) && (r.EarnedOverride ?? r.Monthly) > 0))
            throw new InvalidOperationException("Review the combined PT/LWF/workmen deduction before applying separate work-state charges.");

        var pt = usePt ? FindLine("Professional Tax", c => IsDeductionCategory(c.Category)
            && ReviewedPeriodProfessionalTax.IsPt(c.Code, c.StatutoryType)) : null;
        var lwf = useLwf ? FindLine("LWF Employee", c => IsDeductionCategory(c.Category)
            && (c.StatutoryType.Equals("LWF Employee", StringComparison.OrdinalIgnoreCase)
                || c.Code is "LWF" or "LWF_EE" or "LWF_EMPLOYEE" or "EMPLOYEE_LWF")) : null;
        var employer = useLwf ? FindLine("LWF Employer", c => c.Category == "Benefit"
            && (c.StatutoryType.Equals("LWF Employer", StringComparison.OrdinalIgnoreCase)
                || c.Code is "LWF_ER" or "LWF_EMPLOYER" or "EMPLOYER_LWF")) : null;
        var excluded = EmployeeStatutorySelections.Excluded(employee.PersonalJson);
        var excludePt = excluded.Contains("PT") || pt is not null && excluded.Contains(pt.Id);
        var excludeLwf = excluded.Contains("LWF") || lwf is not null && excluded.Contains(lwf.Id);
        var monthNumber = DateTime.ParseExact(month, "yyyy-MM", CultureInfo.InvariantCulture).Month;

        foreach (var group in states)
        {
            var gross = group.Sum(p => p.Gross);
            // Use the actual posting state, never the employee's personal address.
            var stateEmployee = new PayRunSourceEmployee { WorkState = group.Key, Gender = employee.Gender };
            var tax = usePt && !excludePt ? CalculateProfessionalTax(stateEmployee, setup.ProfessionalTax, gross, month) : 0;
            var rule = !excludeLwf && gross > 0 ? setup.Lwf?.FirstOrDefault(r =>
                r.State.Equals(group.Key, StringComparison.OrdinalIgnoreCase) && r.DeductionMonths.Contains(monthNumber)
                && (r.WageCeiling is null || gross <= r.WageCeiling)) : null;

            // One assessment per state. Cumulative rounding reconciles the displayed site shares to the last paisa.
            var days = group.Sum(p => p.PayableDays);
            decimal elapsed = 0;
            foreach (var part in group.OrderBy(p => p.WorkLocationId))
            {
                decimal Share(decimal amount) => decimal.Round(amount * (elapsed + part.PayableDays) / days, 2)
                    - decimal.Round(amount * elapsed / days, 2);
                part.Pt = Share(tax);
                part.EmployeeLwf = Share(rule?.EmployeeAmount ?? 0);
                part.EmployerLwf = Share(rule?.EmployerAmount ?? 0);
                elapsed += part.PayableDays;
            }
        }

        if (usePt) SetLine(pt, "PT", "Professional Tax", parts.Sum(p => p.Pt), excludePt);
        if (useLwf)
        {
            SetLine(lwf, "LWF", "LWF Employee", parts.Sum(p => p.EmployeeLwf), excludeLwf);
            SetLine(employer, "LWF_ER", "LWF Employer", parts.Sum(p => p.EmployerLwf), excludeLwf, benefit: true);
        }

        PayrollComponent? FindLine(string label, Func<PayrollComponent, bool> match)
        {
            var matches = salary.Select(r => r.Component).Where(match).ToList();
            if (matches.Count > 1) throw new InvalidOperationException($"Multiple {label} components are assigned. Review the salary template.");
            return matches.SingleOrDefault();
        }

        void SetLine(PayrollComponent? existing, string code, string type, decimal amount, bool off, bool benefit = false)
        {
            var value = amount.ToString(CultureInfo.InvariantCulture);
            var component = existing is null
                ? new PayrollComponent(code, code, type, benefit ? "Benefit" : "Deduction",
                    benefit ? "Employer Contribution" : "Statutory Deduction", type, "Fixed Amount", value, "", "",
                    false, true, 999, "Fixed Pay", false)
                : existing with { ProRata = false, CalculationType = "Fixed Amount", Formula = "", Value = value };
            var updated = new CalculatedPayrollComponent(component, amount, EarnedOverride: amount);
            if (existing is null) salary.Add(updated);
            else salary[salary.FindIndex(r => r.Component.Id == component.Id)] = updated;
            if (trace is null) return;
            var line = new PayrollSimulationLine(component.Code, component.Name, component.Category, "", value, amount,
                amount, amount, false, off ? EmployeeStatutorySelections.ExclusionSource : "Statutory Setup · split work states",
                "", []) { ComponentId = existing?.Id ?? "" };
            var index = trace.FindIndex(r => r.ComponentId == component.Id || r.Code == component.Code);
            if (index < 0) trace.Add(line);
            else trace[index] = line;
        }
    }
}
