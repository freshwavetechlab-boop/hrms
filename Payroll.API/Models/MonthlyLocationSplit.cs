namespace Payroll.API.Models;

public sealed record MonthlySplitInput(int WorkLocationId, decimal PayableDays);
public sealed record MonthlySplitRequest(int ClientId, int EmployeeId, string Month, string Version,
    int PayrollDays, List<MonthlySplitInput> Rows, bool AllowBeforeJoiningDate = false);

public sealed record MonthlyLocationSplit(int PayrollDays, List<MonthlySplitInput> Rows, string PreviousSource)
{
    public List<PayrollSimulationLocationInput> Inputs(int? projectToFullMonth = null)
    {
        // CTC comparisons assume a full month. Keep the saved site proportions there
        // without treating an employee's absences as a change to the salary contract.
        var total = Rows.Sum(r => r.PayableDays);
        if (total <= 0) throw new InvalidOperationException("Review the saved split payable days.");
        decimal elapsed = 0;
        return Rows.Select(row =>
        {
            var days = projectToFullMonth is int divisor
                ? decimal.Round((elapsed + row.PayableDays) * divisor / total, 4) - decimal.Round(elapsed * divisor / total, 4)
                : row.PayableDays;
            elapsed += row.PayableDays;
            return new PayrollSimulationLocationInput(row.WorkLocationId, days, days);
        }).ToList();
    }
}

public sealed class MonthlySplitLine
{
    public int WorkLocationId { get; init; }
    public string Name { get; init; } = "";
    public string State { get; init; } = "";
    public decimal PayableDays { get; init; }
    public decimal Gross { get; init; }
    public decimal? HardshipRate { get; init; }
    public decimal HardshipAmount { get; init; }
    public decimal Pt { get; set; }
    public decimal EmployeeLwf { get; set; }
    public decimal EmployerLwf { get; set; }
}
