using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    internal async Task<List<MonthlySplitLine>> PreviewMonthlySplitAsync(MySqlConnection db, MySqlTransaction tx,
        MonthlySplitRequest input, List<PayrollSimulationLocationInput> sites, decimal days, CancellationToken token)
    {
        var result = await SimulateEmployeeInTransactionAsync(db, tx, new()
        {
            Mode = "Employee", ClientId = input.ClientId, EmployeeId = input.EmployeeId, PayPeriod = input.Month,
            LocationInputs = sites, PayrollDays = input.PayrollDays, PresentDays = days, PayableDays = days,
            MonthlySplitPreview = true, AllowBeforeJoiningDate = input.AllowBeforeJoiningDate
        }, token, interactive: true);
        if (!result.Complete || result.MonthlySplit is null)
            throw new InvalidOperationException(result.Issues.FirstOrDefault(i => i.Severity == "Error")?.Message
                ?? "Review the employee's active salary template and work locations.");
        return result.MonthlySplit;
    }

    // Per-site earnings already carry the native payroll rounding. Allocate only the
    // remaining shared monthly earnings by paid days, preserving the exact employee total.
    private static List<MonthlySplitLine> BuildMonthlySplitLines(PayRunSourceEmployee employee,
        List<CalculatedPayrollComponent> salary, string? bonusId)
    {
        var parts = employee.LocationParts!.Parts;
        var days = parts.Sum(p => p.PayableDays);
        if (days <= 0) throw new InvalidOperationException("Enter positive payable days for the split.");
        var earnings = salary.Where(l => IsPayableEarningCategory(l.Component.Category) && l.Component.Id != bonusId).ToList();
        var siteEarnings = earnings.Where(l => l.LocationParts?.Any(p => p.Scope == "SourceFormulaPerPart") == true).ToList();
        var shared = earnings.Except(siteEarnings).Sum(l => l.EarnedOverride ?? l.Monthly);
        decimal elapsed = 0;
        var result = new List<MonthlySplitLine>();
        foreach (var part in parts.OrderBy(p => p.WorkLocationId))
        {
            var location = employee.ManagedLocationContext!.Locations[part.WorkLocationId];
            if (string.IsNullOrWhiteSpace(location.State))
                throw new InvalidOperationException($"Set the state for {location.Name} in Work Locations before splitting attendance.");
            decimal Earned(CalculatedPayrollComponent line) => line.LocationParts!.Where(p => p.WorkLocationId == part.WorkLocationId).Sum(p => p.Earned);
            var amount = decimal.Round(shared * (elapsed + part.PayableDays) / days, 2) - decimal.Round(shared * elapsed / days, 2);
            elapsed += part.PayableDays;
            result.Add(new()
            {
                WorkLocationId = location.Id, Name = location.Name, State = location.State, PayableDays = part.PayableDays,
                Gross = siteEarnings.Sum(Earned) + amount,
                HardshipRate = employee.Hardship?.MonthlyRate(location.Id),
                HardshipAmount = siteEarnings.Where(l => ReferencesHardshipRate(l.Component.Formula)).Sum(Earned)
            });
        }
        return result;
    }
}
