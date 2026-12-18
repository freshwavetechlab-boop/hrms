using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class MonthlyOvertimeTests
{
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
