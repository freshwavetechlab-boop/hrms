using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

public sealed class PayRunReconciliationDiagnosticsTests
{
    [Fact]
    public void GlIdentifiesSavedEmployeeShortfallsFromNetFloorWithoutChangingTheCheck()
    {
        var employees = new[]
        {
            Employee(1, gross: 0, deductions: 1849.68m),
            Employee(2, gross: 497.23m, deductions: 1853.41m),
            Employee(3, gross: 1491.68m, deductions: 1860.87m),
            Employee(4, gross: 4000m, deductions: 3000m, net: 1000m),
            Employee(5, gross: 0, deductions: 990m, skipped: true)
        };
        var check = Check("GL debit equals GL credit", 5988.91m, 9563.96m);

        PayRunRepository.AttributeSavedReconciliation(new(), employees, [check], new Dictionary<int, int>(), []);

        Assert.Collection(check.AffectedEmployees!,
            row => { Assert.Equal("SYN1", row.EmployeeCode); Assert.Equal(1849.68m, row.DifferenceAmount); },
            row => { Assert.Equal("Synthetic 2", row.EmployeeName); Assert.Equal(1356.18m, row.DifferenceAmount); },
            row => { Assert.Equal("SYN3", row.EmployeeCode); Assert.Equal(369.19m, row.DifferenceAmount); });
        Assert.All(check.AffectedEmployees!, row => Assert.Contains("floored at zero", row.Reason));
        Assert.Null(check.AttributionNote);
        Assert.Equal("Failed", check.Status);
        Assert.Equal(3575.05m, check.DifferenceAmount);
    }

    [Fact]
    public void TdsUsesSavedStaffIdentityAndEmployeeComponentLines()
    {
        var employees = new[] { Employee(1), Employee(2), Employee(3, skipped: true) };
        employees[0].DetailsJson = """[{"Id":"TDS","StatutoryType":"TDS","amount":100}]""";
        employees[1].DetailsJson = """[{"Id":"TAX_COMPONENT","StatutoryType":"TDS","amount":200}]""";
        var snapshot = Check("TDS snapshot equals stored lines", 300, 320);
        var projection = Check("TDS reviewed withholding - employee 2", 210, 200);

        PayRunRepository.AttributeSavedReconciliation(new(), employees, [snapshot, projection], new Dictionary<int, int>(),
            [new(101, "TDS", "TDS", 120), new(102, "TAX_COMPONENT", "TDS", 200), new(103, "TDS", "TDS", 850)]);

        Assert.Equal(20m, Assert.Single(snapshot.AffectedEmployees!, row => row.EmployeeId == 1).DifferenceAmount);
        Assert.Single(snapshot.AffectedEmployees!);
        Assert.Null(snapshot.AttributionNote);
        var reviewed = Assert.Single(projection.AffectedEmployees!);
        Assert.Equal("SYN2", reviewed.EmployeeCode);
        Assert.Equal(-10m, reviewed.DifferenceAmount);
        Assert.Contains("reviewed TDS withholding", reviewed.Reason);
    }

    [Fact]
    public void AttendanceUsesEmployeeDivisorAndAnUnexplainedHeaderDoesNotNameEmployees()
    {
        var employees = new[] { Employee(1), Employee(2, net: 100), Employee(3, net: 20, skipped: true) };
        employees[0].PayableDays = 28;
        employees[1].PayableDays = 30;
        var attendance = Check("Attendance payable days within period", 0, 1);
        var net = Check("Run net total equals employee net totals", 100, 117);

        PayRunRepository.AttributeSavedReconciliation(new() { TotalWorkingDays = 31 }, employees, [attendance, net],
            new Dictionary<int, int> { [1] = 27 }, []);

        var affected = Assert.Single(attendance.AffectedEmployees!);
        Assert.Equal(1, affected.EmployeeId);
        Assert.Equal("Days", affected.Unit);
        Assert.Equal(27, affected.ExpectedAmount);
        Assert.Equal(28, affected.ActualAmount);
        Assert.Null(attendance.AttributionNote);
        Assert.Null(net.AffectedEmployees);
        Assert.NotNull(net.AttributionNote);
    }

    private static PayRunEmployee Employee(int id, decimal gross = 0, decimal deductions = 0, decimal net = 0, bool skipped = false) =>
        new() { Id = 100 + id, EmployeeId = id, EmployeeCode = $"SYN{id}", EmployeeName = $"Synthetic {id}",
            GrossPay = gross, StatutoryDeductions = deductions, NetPay = net, IsSkipped = skipped };

    private static PayrollReconciliationResult Check(string name, decimal expected, decimal actual) =>
        new() { CheckName = name, Status = "Failed", ExpectedAmount = expected, ActualAmount = actual, DifferenceAmount = actual - expected };
}
