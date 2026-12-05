using Payroll.API.Repositories;
using static Payroll.API.Repositories.ScheduledJobRepository;

namespace Payroll.API.Tests.Services;

public sealed class AttendancePayrollScheduleTests
{
    private static DateTime Utc(int year, int month, int day, int hour, int minute) =>
        new(year, month, day, hour, minute, 0, DateTimeKind.Utc);

    [Fact]
    public void CycleDaysRunInIstAndKeepDifferentPolicyOccurrences()
    {
        AttendancePayrollPolicyGroup[] groups = [new(1, "early", 15), new(2, "last", 31), new(3, "last", 31)];
        var config = new AttendancePayrollConfig(11, [], [8], "09:00", Utc(2026, 8, 1, 0, 0));
        var first = ScheduledJobRepository.NextAttendancePayrollOccurrence(config, groups)!;
        Assert.Equal(Utc(2026, 8, 15, 3, 30), first.AtUtc);
        Assert.Equal("2026-08", first.Period);
        Assert.Equal("early", Assert.Single(first.Policies).PolicyBatchId);

        var second = ScheduledJobRepository.NextAttendancePayrollOccurrence(config with { AfterUtc = first.AtUtc }, groups)!;
        Assert.Equal(Utc(2026, 8, 31, 3, 30), second.AtUtc);
        Assert.Equal(new[] { 2, 3 }, Assert.Single(second.Policies).GroupIds);
    }

    [Theory]
    [InlineData(2026, 27)]
    [InlineData(2028, 28)]
    public void LastDayRespectsFebruaryAndIstMidnight(int year, int utcDay)
    {
        var config = new AttendancePayrollConfig(11, ["chosen"], [2], "00:10", Utc(year, 1, 31, 18, 30));
        var run = ScheduledJobRepository.NextAttendancePayrollOccurrence(config,
            [new(5, "other", 1), new(6, "chosen", 31)])!;
        Assert.Equal(Utc(year, 2, utcDay, 18, 40), run.AtUtc);
        Assert.Equal("chosen", Assert.Single(run.Policies).PolicyBatchId);
    }

    [Fact]
    public void EnablingAfterScheduledTimeWaitsForNextSelectedMonth()
    {
        var config = new AttendancePayrollConfig(11, [], [1, 3], "09:00", Utc(2026, 3, 31, 3, 31));
        var run = ScheduledJobRepository.NextAttendancePayrollOccurrence(config, [new(4, "policy", 31)])!;
        Assert.Equal("2027-01", run.Period);
        Assert.Equal(Utc(2027, 1, 31, 3, 30), run.AtUtc);
    }

    [Theory]
    [InlineData(2026, 27)]
    [InlineData(2028, 28)]
    public void RecurringCycleRunsTheDayBeforeTheClampedStartAnchor(int year, int endDay)
    {
        var config = new AttendancePayrollConfig(11, [], [2], "09:00", Utc(year, 2, 1, 0, 0));
        var run = ScheduledJobRepository.NextAttendancePayrollOccurrence(config, [new(6, "paired", 30, 31)])!;
        Assert.Equal(Utc(year, 2, endDay, 3, 30), run.AtUtc);
    }
}
