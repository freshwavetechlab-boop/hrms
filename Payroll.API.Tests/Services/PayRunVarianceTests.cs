using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

public sealed class PayRunVarianceTests
{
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
