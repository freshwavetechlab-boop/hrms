using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class MonthlyOvertimeTests
{
    [Theory]
    [InlineData(32)]
    [InlineData(33)]
    public void DirectPayableDaysIncreaseBasicWithoutGeneratingOvertime(int days)
    {
        var request = Scenario(new(0, 8));
        request.PayPeriod = "2026-11";
        request.PayrollDays = 31;
        request.PresentDays = 31;
        request.PayableDays = days;
        Assert.Throws<InvalidOperationException>(() => PayRunRepository.SimulateTemplate(request));
        request.AllowPayableAbovePayrollDays = true;
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
        Assert.Equal(decimal.Round(20800m * days / 31, 2), result.Net);
        Assert.Equal(0m, Assert.Single(result.Lines, line => line.Code == "OVERTIME").Earned);
        request.PresentDays = days;
        Assert.Throws<InvalidOperationException>(() => PayRunRepository.SimulateTemplate(request));
    }

    [Fact]
    public void SwitchingToDirectPayableDaysKeepsManualHoursAndRemovesOnlyThisEmployeesConvertedHours()
    {
        var saved = new MonthlyOvertimeState(1, "2026-11", true, new() { [11] = 4, [12] = 2 });
        var previous = MonthlyOvertime.PrepareImport(saved, [Imported(32, 8, 4)], _ => 8).State!;
        var row = new EmployeeMonthlyAttendance { EmployeeId = 11, WorkingDays = 31, PayableDays = 33,
            PresentDays = 31, AllowPayableAbovePayrollDays = true };
        var (direct, error) = MonthlyOvertime.PrepareImport(previous, [row], _ => throw new Exception("No shift needed"));
        Assert.Null(error);
        Assert.Empty(direct!.ImportedHours);
        Assert.Equal(4, direct.Hours[11]);
        Assert.Equal(2, direct.Hours[12]);
        Assert.Null(MonthlyOvertime.PrepareImport(direct, [row], _ => null).State);
    }

    private static EmployeeMonthlyAttendance Imported(decimal days, decimal hours, decimal saved = 0, decimal previousImport = 0) => new()
    {
        EmployeeId = 11, WorkingDays = 31, PayableDays = 31, PresentDays = 27,
        OvertimeEnabled = saved > 0, OvertimeImport = new(days, hours, saved - previousImport + hours, saved)
    };

    [Theory]
    [InlineData(32, 8, 8)]
    [InlineData(33, 8, 16)]
    [InlineData(31.5, 9, 4.5)]
    [InlineData(31.25, 8.5, 2.13)]
    public void ImportedExcessEnablesOnlyReviewedHoursAndDoesNotAccumulate(decimal days, decimal shift, decimal hours)
    {
        var row = Imported(days, hours);
        var (first, error) = MonthlyOvertime.PrepareImport(new(1, "2026-11", false, []), [row], _ => shift);
        Assert.Null(error);
        Assert.True(first!.Enabled);
        Assert.Equal(hours, first.Hours[11]);
        Assert.Equal(27, row.PresentDays);
        Assert.Equal(31, row.PayableDays);
        first.Hours[12] = 4;
        var (again, retryError) = MonthlyOvertime.PrepareImport(first,
            [Imported(days, hours, hours, hours), new() { EmployeeId = 12 }], _ => shift);
        Assert.Null(retryError);
        Assert.Equal(hours, again!.Hours[11]);
        Assert.Equal(4, again.Hours[12]);
    }

    [Fact]
    public void ImportKeepsManualHoursOnRetryAndReplacesOnlyThePreviouslyConvertedPart()
    {
        var legacy = System.Text.Json.JsonSerializer.Deserialize<MonthlyOvertimeState>(
            """{"ClientId":1,"Month":"2026-11","Enabled":true,"Hours":{"11":4}}""")!;
        var initial = MonthlyOvertime.PrepareImport(legacy, [Imported(32, 8, 4)], _ => 8).State!;
        Assert.Equal(12, initial.Hours[11]);
        Assert.Equal(8, initial.ImportedHours[11]);
        var repeat = MonthlyOvertime.PrepareImport(initial, [Imported(32, 8, 12, 8)], _ => 8).State!;
        Assert.Equal(12, repeat.Hours[11]);
        var revised = MonthlyOvertime.PrepareImport(repeat, [Imported(33, 16, 12, 8)], _ => 8).State!;
        Assert.Equal(20, revised.Hours[11]);
        revised.SetApprovedTotal(11, 22);
        Assert.Equal(22, MonthlyOvertime.PrepareImport(revised, [Imported(33, 16, 22, 16)], _ => 8).State!.Hours[11]);
        revised.SetApprovedTotal(11, 5);
        Assert.Equal(5, revised.ImportedHours[11]);
        revised.SetApprovedTotal(11, 0);
        Assert.Empty(revised.Hours);
        Assert.Empty(revised.ImportedHours);
    }

    [Fact]
    public void ImportChecksSavedHoursMonthSwitchAndPolicyBeforeChangingAnyTotal()
    {
        var saved = new MonthlyOvertimeState(1, "2026-11", true, new() { [11] = 4 });
        var reviewed = Imported(32, 8, 4);
        Assert.Equal(12, MonthlyOvertime.PrepareImport(saved, [reviewed], _ => 8).State!.Hours[11]);
        Assert.NotNull(MonthlyOvertime.PrepareImport(saved, [Imported(32, 8, 4, 4)], _ => 8).Error);
        Assert.NotNull(MonthlyOvertime.PrepareImport(saved, [Imported(121, 720, 4)], _ => 8).Error);
        Assert.NotNull(MonthlyOvertime.PrepareImport(saved, [Imported(32, 8, 3)], _ => 8).Error);
        Assert.NotNull(MonthlyOvertime.PrepareImport(saved, [reviewed], _ => 9).Error);
        Assert.NotNull(MonthlyOvertime.PrepareImport(saved, [reviewed], _ => null).Error);
        Assert.NotNull(MonthlyOvertime.PrepareImport(saved, [Imported(31, 8, 4)], _ => 8).Error);
        Assert.NotNull(MonthlyOvertime.PrepareImport(saved, [Imported(122, 728, 4)], _ => 8).Error);
        Assert.NotNull(MonthlyOvertime.PrepareImport(saved, [Imported(32, 16, 4)], _ => 8).Error);
        var off = saved with { Enabled = false };
        Assert.NotNull(MonthlyOvertime.PrepareImport(off, [reviewed], _ => 8).Error);
        var other = Imported(32, 8);
        other.EmployeeId = 12;
        Assert.NotNull(MonthlyOvertime.PrepareImport(off, [other], _ => 8).Error);
        Assert.Equal(4, Assert.Single(saved.Hours).Value);
    }

    [Fact]
    public void ReviewedExtraDayFlowsIntoOvertimeFormulaExactlyOnce()
    {
        var (saved, error) = MonthlyOvertime.PrepareImport(new(1, "2026-11", false, []), [Imported(32, 8)], _ => 8);
        Assert.Null(error);
        var request = Scenario(new(saved!.Hours[11], 8));
        request.PayPeriod = "2026-11";
        request.PayrollDays = 31;
        request.PayableDays = request.PresentDays = 31;
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
        Assert.Equal(670.97m, Assert.Single(result.Lines, line => line.Code == "OVERTIME").Earned);
        Assert.Equal(21470.97m, result.Net);
    }

    private static PayrollSimulationRequest Scenario(PayrollOvertime? overtime)
    {
        var basic = new PayrollReviewComponent("1", "BASIC", "Earning", "Regular Earning", "None", "Formula", "",
            "MONTHLY_CTC", "", true, true, true, 1, "Fixed Pay");
        var ot = basic with { Id = "2", Code = "OVERTIME", Formula = "BASIC / PAYROLL_DAYS / SHIFT_HOURS * OT_HOURS", Priority = 2 };
        return new() { Mode = "Template", ClientId = 1, TemplateId = "Main", AnnualCtc = 249600,
            PayPeriod = "2026-06", PayrollDays = 26, PresentDays = 13, PayableDays = 13, Overtime = overtime,
            Snapshot = new("Template", 1, "", 249600, [basic, ot], [new("1"), new("2")]) };
    }

    [Theory]
    [InlineData(8, 250)]
    [InlineData(10, 200)]
    public void ApprovedOvertimeUsesPolicyShiftAndIsPaidOnce(int shiftHours, int expected)
    {
        var result = PayRunRepository.SimulateTemplate(Scenario(new(2.5m, shiftHours)));
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
        var line = Assert.Single(result.Lines, line => line.Code == "OVERTIME");
        Assert.Equal(expected, line.Earned);
        Assert.False(line.ProRata);
        Assert.Equal(10400 + expected, result.Net);
    }

    [Theory]
    [InlineData("Fixed Amount", "0")]
    [InlineData("Manual / Variable", "")]
    public void ExtraDutyUsesTheTemplateFormulaWithoutChangingTheMaster(string calculationType, string value)
    {
        var request = Scenario(new(2.5m, 8));
        var snapshot = request.Snapshot!;
        snapshot.Components[1] = snapshot.Components[1] with
        {
            Code = "EXTRA_DUTY", CalculationType = calculationType, Value = value, Formula = "", ProRata = false, PayType = "Variable Pay"
        };
        snapshot.Lines[1] = new("2", Value: "0", CalculationType: "Fixed Amount");
        Assert.Contains(PayRunRepository.SimulateTemplate(request).Issues,
            issue => issue.Message.Contains("EXTRA_DUTY") && issue.Message.Contains("OT_HOURS"));

        snapshot.Lines[1] = new("2", Formula: "OT_HOURS * 80", CalculationType: "Formula");
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
        Assert.Equal(200m, Assert.Single(result.Lines, line => line.Code == "EXTRA_DUTY").Earned);
        Assert.Equal(10600m, result.Net);
    }

    [Fact]
    public void ExtraDutyUsesBasicAndDaWithShiftHoursFromAttendance()
    {
        var request = Scenario(new(2.5m, 8));
        var snapshot = request.Snapshot!;
        snapshot.Components.Add(snapshot.Components[0] with { Id = "3", Code = "DA", Formula = "BASIC * 10%", Priority = 2 });
        snapshot.Components[1] = snapshot.Components[1] with { Code = "EXTRA_DUTY", CalculationType = "Manual / Variable",
            Formula = "", PayType = "Variable Pay", ProRata = false, Priority = 3 };
        snapshot.Lines.Insert(1, new("3"));
        snapshot.Lines[2] = new("2", Formula: "ROUND(((BASIC + DA) / PAYROLL_DAYS / SHIFT_HOURS) * OT_HOURS, 0)", CalculationType: "Formula");
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
        Assert.Equal(275m, Assert.Single(result.Lines, line => line.Code == "EXTRA_DUTY").Earned);
    }

    [Fact]
    public void NoHoursProducesZeroWithoutEvaluatingTheShiftDivisor()
    {
        var result = PayRunRepository.SimulateTemplate(Scenario(null));
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
        Assert.Equal(0, Assert.Single(result.Lines, line => line.Code == "OVERTIME").Earned);
    }

    [Fact]
    public void ApprovedHoursWithoutAnOvertimeFormulaBlockTheCalculation()
    {
        var request = Scenario(new(2.5m, 8));
        request.Snapshot = request.Snapshot! with { Lines = [new("1")] };
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.False(result.Complete);
        Assert.Contains(result.Issues, issue => issue.Message.Contains("OT_HOURS"));
    }
}
