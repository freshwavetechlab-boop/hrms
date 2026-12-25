using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class SalaryDivisorRules
{
    internal const string Actual = "ActualCycle";
    internal const string Fixed = "FixedDays";
    internal const string Scheduled = "ScheduledWorkingDays";
    internal const string OverrideSource = "MonthlyDivisorOverride";
    internal const string FollowDefault = "Default";
    internal const decimal MaximumPayableUnits = 999.99m;

    internal static bool? PayableOverride(IEnumerable<EmployeePayableProfile>? versions, string month) =>
        versions?.Where(p => string.CompareOrdinal(p.EffectiveMonth, month) <= 0)
            .MaxBy(p => p.EffectiveMonth, StringComparer.Ordinal)?.AllowPayableAbovePayrollDays;

    // A return to the default is itself dated. Later client changes still apply to that employee.
    internal static Dictionary<int, SalaryDivisorPolicy> EmployeePolicies(IEnumerable<EmployeeDivisorProfile> profiles, string month) =>
        profiles.Where(p => string.CompareOrdinal(p.EffectiveMonth, month) <= 0)
            .GroupBy(p => p.EmployeeId)
            .Select(group => group.MaxBy(p => p.EffectiveMonth, StringComparer.Ordinal)!)
            .Where(p => p.Mode != FollowDefault)
            .ToDictionary(p => p.EmployeeId, p => new SalaryDivisorPolicy(p.EffectiveMonth, p.Mode, p.FixedDays, []));

    internal static EmployeeCycleProfile? Cycle(IEnumerable<EmployeeCycleProfile>? versions, string month) =>
        versions?.Where(p => string.CompareOrdinal(p.EffectiveMonth, month) <= 0)
            .MaxBy(p => p.EffectiveMonth, StringComparer.Ordinal) is { StartDay: not null, EndDay: not null } cycle ? cycle : null;

    internal static string? Validate(SaveEmployeeDivisorRequest request)
    {
        if (request.EmployeeIds is not { Length: > 0 } || request.EmployeeIds.Any(id => id <= 0)
            || request.EmployeeIds.Distinct().Count() != request.EmployeeIds.Length)
            return "Choose distinct employees of this client.";
        if (!request.UpdateDivisor && !request.UpdateCycle && !request.UpdatePayableRule)
            return "Choose a cycle, payroll divisor or payable days rule to update.";
        if (request.CycleStartDay.HasValue || request.CycleEndDay.HasValue)
        {
            if (!request.UpdateCycle || request.CycleStartDay is not (>= 1 and <= 31)
                || request.CycleEndDay is not (>= 1 and <= 31)
                || request.CycleStartDay > 1 && request.CycleEndDay >= request.CycleStartDay)
                return "Choose both cycle days from 1 to 31. A cycle cannot exceed 31 days.";
        }
        return Validate(new SalaryDivisorPolicy(request.EffectiveMonth,
            request.Mode == FollowDefault ? Actual : request.Mode, request.FixedDays, []));
    }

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
    internal int StartDay { get; init; }
    internal int EndDay { get; init; }
    internal bool AllowPayableAbovePayrollDays { get; init; }
    internal decimal FromCalendarPayable(decimal payable) => Mode == SalaryDivisorRules.Fixed
        ? Math.Clamp(Days - (CycleDays - payable), 0, Days) : payable;

    internal decimal FromResolvedDays(IEnumerable<PayrollAttendanceDaySnapshot> days) => ScheduledDates is { } dates
        ? days.Where(day => dates.Contains(day.Date.ToDateTime(TimeOnly.MinValue))).Sum(day => day.PayableValue)
        : FromCalendarPayable(days.Sum(day => day.PayableValue));
}
