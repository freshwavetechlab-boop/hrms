using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class SalaryDivisorRulesTests
{
    [Fact]
    public void EffectiveCategoryAndPostingCanShareOneClientPolicy()
    {
        var october = new SalaryDivisorPolicy("2026-10", SalaryDivisorRules.Actual, null,
            [new("Unskilled", null, 26), new("Fixed 15000", 42, 26)]);
        var december = october with { EffectiveMonth = "2026-12" };
        Assert.Null(SalaryDivisorRules.Validate(october));
        Assert.Null(SalaryDivisorRules.Effective([october, december], "2026-09"));
        Assert.Equal(october, SalaryDivisorRules.Effective([october, december], "2026-11"));
        Assert.Equal(december, SalaryDivisorRules.Effective([october, december], "2026-12"));

        var start = new DateTime(2026, 10, 1);
        var end = new DateTime(2026, 10, 31);
        Assert.Equal(26, SalaryDivisorRules.Resolve(october, "Un skilled", 5, start, end).Days);
        Assert.Equal(26, SalaryDivisorRules.Resolve(october, "Fixed 15000", 42, start, end).Days);
        Assert.Equal(31, SalaryDivisorRules.Resolve(october, "Fixed 15000", 43, start, end).Days);
        Assert.Equal(31, SalaryDivisorRules.Resolve(october, null, 43, start, end).Days);
    }

    [Fact]
    public void FixedBasisPreservesFullPayAndSubtractsCalendarAbsences()
    {
        var rule = new SalaryDivisorPolicy("2026-10", SalaryDivisorRules.Fixed, 26, []);
        var basis = SalaryDivisorRules.Resolve(rule, "Skilled", 0, new(2026, 10, 1), new(2026, 10, 31));
        Assert.Equal(26, basis.FromCalendarPayable(31));
        Assert.Equal(24.5m, basis.FromCalendarPayable(29.5m));
        Assert.Equal(0, basis.FromCalendarPayable(0));
    }

    [Fact]
    public void ScheduledBasisExcludesOnlyApplicableHolidaysAndWeekends()
    {
        var rule = new SalaryDivisorPolicy("2026-10", SalaryDivisorRules.Scheduled, null, []);
        var holidays = new[] { new Holiday { AllLocations = false, WorkLocationIds = [12], StartDate = new(2026, 10, 2), EndDate = new(2026, 10, 2) } };
        var week = new AttendanceWorkWeek("Saturday-Sunday off", null);
        Assert.Equal(21, SalaryDivisorRules.Resolve(rule, null, 12, new(2026, 10, 1), new(2026, 10, 31), week, holidays).Days);
        Assert.Equal(22, SalaryDivisorRules.Resolve(rule, null, 13, new(2026, 10, 1), new(2026, 10, 31), week, holidays).Days);
    }

    [Fact]
    public void SavedMonthlyOverrideKeepsEmployeeDivisorInPayrollAndSimulator()
    {
        var attendance = new PayRunRepository.PayRunAttendance
        {
            EmployeeId = 7, FromMonthlySnapshot = true, SourceType = SalaryDivisorRules.OverrideSource,
            WorkingDays = 26, PresentDays = 27, PayableDays = 26, ActualCycleDays = 31,
        };
        PayRunRepository.ApplyAttendanceCycleDivisors([attendance], new Dictionary<int, int> { [7] = 31 });
        Assert.Equal(26, attendance.WorkingDays);
        Assert.Equal(26, PayRunRepository.NativePayableUnits(attendance, 26));
        Assert.Equal(27, PayRunRepository.ClampKnownPresence(attendance.PresentDays, attendance.ActualCycleDays.Value));
        Assert.Equal((26, "Saved monthly attendance divisor"), PayRunRepository.InteractiveSimulationDivisor(
            new PayrollSimulationRequest { PayPeriod = "2026-10" }, attendance, policyDivisor: 31));
    }
}
