using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

public sealed class PayRunVarianceTests
{
    [Fact]
    public void ExplainsZeroDaysAndStoppedTaxFromTheSameApprovedSnapshotAsPreviousNet()
    {
        var row = new PayRunEmployee { EmployeeId = 1, DetailsJson = "[]" };
        var run = new PayRun { RunType = "Regular", PayPeriod = "2027-01", Employees = [row] };
        PayRunRepository.ApplyPreviousRunComparison(run,
        [
            new(1, "2026-12", 3, 3, "Draft", 35000) { PayableDays = 27 },
            new(1, "2026-12", 2, 2, "Approved", 20795.64m)
            {
                PayableDays = 26, GrossPay = 20995.64m, StatutoryDeductions = 200,
                DetailsJson = """
                    [{"Id":"B","Name":"Basic","Category":"Earning","amount":20000},
                     {"Id":"LE","Name":"Leave Encashment","Category":"Earning","amount":995.64},
                     {"Id":"PT","Name":"Professional Tax","Category":"Deduction","amount":200},
                     {"Id":"ER","Name":"Employer PF","Category":"Benefit","amount":2800},
                     {"Id":"M","Name":"Attendance","Category":"Summary","amount":26}]
                    """
            }
        ]);
        Assert.Equal(-20795.64m, row.NetPayVariance);
        Assert.StartsWith("Payable days 26 → 0", row.VarianceReason);
        Assert.Contains("Leave Encashment ₹995.64 → ₹0 (−₹995.64 net)", row.VarianceReason);
        Assert.Contains("Professional Tax ₹200 → ₹0 (+₹200 net)", row.VarianceReason);
        Assert.DoesNotContain("Employer PF", row.VarianceReason);
        Assert.DoesNotContain("Unexplained", row.VarianceReason);
    }

    [Fact]
    public void GroupsSplitAmountsAndCountsAnAdjustmentOnlyOnce()
    {
        var row = new PayRunEmployee
        {
            EmployeeId = 1, PayableDays = 22, GrossPay = 1000, OneTimeEarnings = 150,
            OneTimeDeductions = 50, NetPay = 1100,
            DetailsJson = """
                [{"id":"B","name":"Basic","category":"Earning","amount":650},
                 {"Id":"b","Name":"Basic","Category":"Earning","amount":350},
                 {"Id":"T","Name":"Travel","Category":"Reimbursement","amount":150},
                 {"Id":"R","Name":"Recovery","Category":"Deduction","amount":50}]
                """
        };
        var run = new PayRun { RunType = "Regular", PayPeriod = "2026-11", Employees = [row] };
        PayRunRepository.ApplyPreviousRunComparison(run,
        [
            new(1, "2026-10", 1, 1, "Paid", 1000)
            {
                GrossPay = 1000, PayableDays = 22,
                DetailsJson = """[{"Id":"B","Name":"Basic","Category":"Earning","Amount":1000}]"""
            }
        ]);
        Assert.Equal("Travel ₹0 → ₹150 (+₹150 net)\nRecovery ₹0 → ₹50 (−₹50 net)", row.VarianceReason);
    }

    [Fact]
    public void UsesSavedTotalsForIncompleteDetailsAndExplainsZeroNetFloor()
    {
        var row = new PayRunEmployee { EmployeeId = 1, GrossPay = 100, OneTimeDeductions = 150, NetPay = 0 };
        var run = new PayRun { RunType = "Regular", PayPeriod = "2026-11", Employees = [row] };
        PayRunRepository.ApplyPreviousRunComparison(run,
            [new(1, "2026-10", 1, 1, "Approved", 100) { GrossPay = 100, DetailsJson = "bad json" }]);
        Assert.Contains("One-time deductions ₹0 → ₹150 (−₹150 net)", row.VarianceReason);
        Assert.Contains("Net pay limited to zero (+₹50 net)", row.VarianceReason);
    }

    [Fact]
    public void JuneComparesEachEmployeeToMayAndAveragesDistinctAprilAndMayRows()
    {
        var run = new PayRun
        {
            RunType = "Regular", PayPeriod = "2026-06",
            Employees = [new() { EmployeeId = 1, NetPay = 3200 }, new() { EmployeeId = 2, NetPay = 5000 }]
        };

        PayRunRepository.ApplyPreviousRunComparison(run,
        [
            new(1, "2026-05", 21, 41, "Approved", 2200),
            new(2, "2026-05", 22, 42, "Draft", 4500),
            new(1, "2026-05", 23, 43, "Draft", 9000),
            new(1, "2026-05", 24, 44, "Partially Paid", 2400),
            new(1, "2026-04", 11, 31, "Paid", 2000),
            new(2, "2026-04", 11, 32, "Paid", 3500)
        ]);

        var first = run.Employees[0];
        Assert.Equal(2400m, first.PreviousNetPay);
        Assert.Equal(2000m, first.PreviousSecondNetPay);
        Assert.Equal(800m, first.NetPayVariance);
        Assert.Equal(33.33m, first.VariancePercent);
        Assert.Equal(2200m, first.PreviousTwoMonthAverageNetPay);
        Assert.Equal(1000m, first.TwoMonthAverageVariance);
        Assert.Equal(4500m, run.Employees[1].PreviousNetPay);
        Assert.Equal(4000m, run.Employees[1].PreviousTwoMonthAverageNetPay);
    }

    [Fact]
    public void AnOlderMonthDoesNotReplaceMissingPreviousNetOrExtendTheAverageWindow()
    {
        var run = new PayRun
        {
            RunType = "Regular", PayPeriod = "2026-01",
            Employees = [new() { EmployeeId = 1, NetPay = 3000 }, new() { EmployeeId = 2, NetPay = 7000 }, new() { EmployeeId = 3, IsSkipped = true }]
        };

        PayRunRepository.ApplyPreviousRunComparison(run,
        [
            new(1, "2025-11", 51, 71, "Paid", 2000),
            new(1, "2025-10", 50, 70, "Paid", 1600),
            new(2, "2025-12", 52, 72, "Paid", 0),
            new(3, "2025-12", 52, 73, "Paid", 9000)
        ]);

        Assert.Null(run.Employees[0].PreviousNetPay);
        Assert.Null(run.Employees[0].NetPayVariance);
        Assert.Equal(2000m, run.Employees[0].PreviousTwoMonthAverageNetPay);
        Assert.Equal(0m, run.Employees[1].PreviousNetPay);
        Assert.Equal(7000m, run.Employees[1].NetPayVariance);
        Assert.Null(run.Employees[1].VariancePercent);
        Assert.Null(run.Employees[2].PreviousNetPay);
    }
}
