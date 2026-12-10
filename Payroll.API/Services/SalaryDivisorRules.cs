using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class SalaryDivisorRules
{
    internal const string Actual = "ActualCycle";
    internal const string Fixed = "FixedDays";
    internal const string Scheduled = "ScheduledWorkingDays";
    internal const string OverrideSource = "MonthlyDivisorOverride";

    internal static string? Validate(SalaryDivisorPolicy policy)
    {
        if (!MonthlyPayrollCalendar.TryGetDays(policy.EffectiveMonth, out _) || policy.Mode is not (Actual or Fixed or Scheduled)
            || (policy.Mode == Fixed ? policy.FixedDays is not (>= 1 and <= 31) : policy.FixedDays is not null))
            return "Choose an effective payroll month and a valid salary basis. Fixed payroll days must be a whole number from 1 to 31.";
        if (policy.CategoryRules is null || policy.CategoryRules.Count > 100 || policy.CategoryRules.Any(rule => rule is null
            || string.IsNullOrWhiteSpace(rule.Category) || rule.Category.Length > 160 || rule.WorkLocationId <= 0 || rule.FixedDays is < 1 or > 31))
            return "Choose valid employee categories, optional locations and payroll days from 1 to 31.";
        return policy.CategoryRules.GroupBy(rule => (EmployeeSkillFormula.Token(rule.Category), rule.WorkLocationId)).Any(group => group.Count() > 1)
            ? "A category and work location can have only one divisor rule." : null;
    }

    internal static SalaryDivisorPolicy? Effective(IEnumerable<SalaryDivisorPolicy> policies, string month) =>
        policies.Where(policy => string.CompareOrdinal(policy.EffectiveMonth, month) <= 0)
            .OrderByDescending(policy => policy.EffectiveMonth, StringComparer.Ordinal).FirstOrDefault();

    internal static AttendanceSalaryDivisor Resolve(SalaryDivisorPolicy policy, string? category, int locationId,
        DateTime start, DateTime end, AttendanceWorkWeek? week = null, IReadOnlyList<Holiday>? holidays = null)
    {
        var cycleDays = (end - start).Days + 1;
        var key = string.IsNullOrWhiteSpace(category) ? "" : EmployeeSkillFormula.Token(category);
        var rule = policy.CategoryRules.Where(item => (item.WorkLocationId is null || item.WorkLocationId == locationId)
            && EmployeeSkillFormula.Token(item.Category) == key).OrderByDescending(item => item.WorkLocationId.HasValue).FirstOrDefault();
        if (rule is not null) return new(cycleDays, rule.FixedDays, Fixed);
        if (policy.Mode == Fixed) return new(cycleDays, policy.FixedDays!.Value, Fixed);
        if (policy.Mode != Scheduled) return new(cycleDays, cycleDays, Actual);
        if (week?.IsConfigured != true)
            return new(cycleDays, 0, Scheduled, Issue: "Choose a valid weekly-off pattern before using scheduled working days.");
        var dates = Enumerable.Range(0, cycleDays).Select(day => start.AddDays(day)).Where(date => week.IsWorking(date)
            && !(holidays?.Any(day => date >= day.StartDate.Date && date <= day.EndDate.Date
                && (day.AllLocations || day.WorkLocationIds.Contains(locationId))) ?? false)).ToHashSet();
        return new(cycleDays, dates.Count, Scheduled, dates, dates.Count == 0 ? "There are no scheduled working days in this attendance cycle." : "");
    }
}

internal sealed record AttendanceSalaryDivisor(int CycleDays, int Days, string Mode, IReadOnlySet<DateTime>? ScheduledDates = null, string Issue = "")
{
    internal decimal FromCalendarPayable(decimal payable) => Mode == SalaryDivisorRules.Fixed
        ? Math.Clamp(Days - (CycleDays - payable), 0, Days) : payable;

    internal decimal FromResolvedDays(IEnumerable<PayrollAttendanceDaySnapshot> days) => ScheduledDates is { } dates
        ? days.Where(day => dates.Contains(day.Date.ToDateTime(TimeOnly.MinValue))).Sum(day => day.PayableValue)
        : FromCalendarPayable(days.Sum(day => day.PayableValue));
}
