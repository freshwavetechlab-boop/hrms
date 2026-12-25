using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class SalaryDivisorRulesTests
{
    [Fact]
    public void PayablePermissionIsDatedIndependentAndCanFollowThePolicyAgain()
    {
        var settings = new AttendanceIntegrationRepository.IntegrationSettings();
        Assert.False(new SalaryDivisorPolicy("2026-10", "ActualCycle", null, []).AllowPayableAbovePayrollDays);
        var allow = new SaveEmployeeDivisorRequest(28, [7], "2026-11", "Default", null,
            UpdateDivisor: false, UpdatePayableRule: true, AllowPayableAbovePayrollDays: true);
        Assert.Null(SalaryDivisorRules.Validate(allow));
        LeaveAttendanceRepository.ApplyEmployeePolicy(settings, allow);
        LeaveAttendanceRepository.ApplyEmployeePolicy(settings, allow with { EffectiveMonth = "2026-12", AllowPayableAbovePayrollDays = false });
        LeaveAttendanceRepository.ApplyEmployeePolicy(settings, allow with { EffectiveMonth = "2027-01", AllowPayableAbovePayrollDays = null });
        var history = Assert.Single(settings.EmployeePayableRules).Value;
        Assert.Null(SalaryDivisorRules.PayableOverride(history, "2026-10"));
        Assert.True(SalaryDivisorRules.PayableOverride(history, "2026-11"));
        Assert.False(SalaryDivisorRules.PayableOverride(history, "2026-12"));
        Assert.Null(SalaryDivisorRules.PayableOverride(history, "2027-02"));
        Assert.Empty(settings.EmployeeCycles);
    }

    [Fact]
    public void EditingACyclePreservesOtherEmployeesDivisorsAndFutureResets()
    {
        var settings = new AttendanceIntegrationRepository.IntegrationSettings();
        var days = new SaveEmployeeDivisorRequest(28, [7, 8], "2026-10", "FixedDays", 26);
        LeaveAttendanceRepository.ApplyEmployeePolicy(settings, days);
        var cycle = new SaveEmployeeDivisorRequest(28, [7], "2026-11", "Default", null, true, 26, 25, false);
        LeaveAttendanceRepository.ApplyEmployeePolicy(settings, cycle);
        LeaveAttendanceRepository.ApplyEmployeePolicy(settings, cycle with { EffectiveMonth = "2027-01", CycleStartDay = null, CycleEndDay = null });
        LeaveAttendanceRepository.ApplyEmployeePolicy(settings, cycle with { CycleStartDay = 21, CycleEndDay = 20 });
        Assert.Equal(2, settings.EmployeeDivisors.Count);
        Assert.False(settings.EmployeeCycles.ContainsKey(8));
        Assert.Equal(2, settings.EmployeeCycles[7].Count);
        Assert.Equal(21, SalaryDivisorRules.Cycle(settings.EmployeeCycles[7], "2026-12")!.StartDay);
        Assert.Null(SalaryDivisorRules.Cycle(settings.EmployeeCycles[7], "2027-01"));
        LeaveAttendanceRepository.ApplyEmployeePolicy(settings, days with { EffectiveMonth = "2026-11", FixedDays = 30 });
        Assert.Equal(20, SalaryDivisorRules.Cycle(settings.EmployeeCycles[7], "2026-11")!.EndDay);
    }

    [Fact]
    public void EmployeeCycleIsDatedIndependentOfDivisorAndResetsToDefault()
    {
        EmployeeCycleProfile[] profiles = [new("2027-02", null, null), new("2026-11", 26, 25)];
        Assert.Null(SalaryDivisorRules.Cycle(profiles, "2026-10"));
        Assert.Null(SalaryDivisorRules.Cycle(profiles, "2027-02"));
        var selected = SalaryDivisorRules.Cycle(profiles, "2026-11")!;
        var (start, end) = MonthlyPayrollCalendar.CycleRange("2026-11", selected.StartDay!.Value, selected.EndDay!.Value);
        Assert.Equal(new DateTime(2026, 10, 26), start);
        Assert.Equal(new DateTime(2026, 11, 25), end);
        var basis = SalaryDivisorRules.Resolve(new("2026-11", SalaryDivisorRules.Fixed, 26, []), null, 0, start, end);
        Assert.Equal(31, basis.CycleDays);
        Assert.Equal(26, basis.Days);
        Assert.Equal("2026-11", MonthlyPayrollCalendar.CycleForDate(start, 1, 31, profiles).Month);
        Assert.Equal("2026-11", MonthlyPayrollCalendar.CycleForDate(end, 1, 31, profiles).Month);
        Assert.Equal("2026-12", MonthlyPayrollCalendar.CycleForDate(end.AddDays(1), 1, 31, profiles).Month);
        Assert.Equal("2027-01", MonthlyPayrollCalendar.CycleForDate(new(2026, 12, 26), 1, 31, profiles).Month);
        Assert.Equal("2027-02", MonthlyPayrollCalendar.CycleForDate(new(2027, 2, 27), 1, 31, profiles).Month);
    }

    [Theory]
    [InlineData(26, 25, true)]
    [InlineData(1, 31, true)]
    [InlineData(null, null, true)]
    [InlineData(26, null, false)]
    [InlineData(26, 26, false)]
    [InlineData(0, 25, false)]
    [InlineData(1, 32, false)]
    public void EmployeeCycleCanBeSavedSeparatelyOrReset(int? start, int? end, bool valid)
    {
        var request = new SaveEmployeeDivisorRequest(28, [7], "2026-11", "Default", null, true, start, end, false);
        Assert.Equal(valid, SalaryDivisorRules.Validate(request) is null);
        Assert.NotNull(SalaryDivisorRules.Validate(request with { UpdateCycle = false }));
    }

    [Fact]
    public void EmployeeRuleOverridesCategoryAndCanReturnToLiveDefaultsWithoutRewritingPastMonths()
    {
        EmployeeDivisorProfile[] profiles = [
            new(7, "2027-01", "Default", null), new(7, "2026-11", "FixedDays", 26),
            new(8, "2026-10", "ScheduledWorkingDays", null), new(7, "2026-12", "ActualCycle", null)
        ];
        var client = new SalaryDivisorPolicy("2026-10", "ActualCycle", null, [new("Skilled", 4, 25)]);
        int Days(int id, string month, SalaryDivisorPolicy fallback)
        {
            var (start, end) = MonthlyPayrollCalendar.CycleRange(month, 26, 25);
            var policy = SalaryDivisorRules.EmployeePolicies(profiles, month).GetValueOrDefault(id) ?? fallback;
            return SalaryDivisorRules.Resolve(policy, "Skilled", 4, start, end, new AttendanceWorkWeek("Sunday off", null)).Days;
        }
        Assert.Equal(25, Days(7, "2026-10", client));
        Assert.Equal(26, Days(7, "2026-11", client));
        Assert.Equal(25, Days(9, "2026-11", client));
        Assert.Equal(27, Days(8, "2026-11", client));
        Assert.Equal(30, Days(7, "2026-12", client));
        Assert.Equal(28, Days(7, "2027-01", client with { CategoryRules = [new("Skilled", 4, 28)] }));
    }

    [Theory]
    [InlineData("Default", null, true)]
    [InlineData("Default", 26, false)]
    [InlineData("FixedDays", 26, true)]
    [InlineData("FixedDays", 32, false)]
    [InlineData("ScheduledWorkingDays", null, true)]
    [InlineData("ActualCycle", 25, false)]
    [InlineData("BadMode", null, false)]
    public void EmployeePolicyValidatesModeMonthAndBatch(string mode, int? days, bool valid)
    {
        var input = new SaveEmployeeDivisorRequest(28, [1, 2], "2026-11", mode, days);
        Assert.Equal(valid, SalaryDivisorRules.Validate(input) is null);
        Assert.NotNull(SalaryDivisorRules.Validate(input with { EmployeeIds = [1, 1] }));
        Assert.NotNull(SalaryDivisorRules.Validate(input with { EffectiveMonth = "2026-13" }));
    }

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
