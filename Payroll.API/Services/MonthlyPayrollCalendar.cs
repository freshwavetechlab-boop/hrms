using System.Globalization;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class MonthlyPayrollCalendar
{
    internal const string PreserveManualMonthlyUpsert = @"ON DUPLICATE KEY UPDATE
working_days=IF(source_type='Date-wise',VALUES(working_days),working_days),
present_days=IF(source_type='Date-wise',VALUES(present_days),present_days),
payable_days=IF(source_type='Date-wise',VALUES(payable_days),payable_days),
lop_days=IF(source_type='Date-wise',VALUES(lop_days),lop_days),
remarks=IF(source_type='Date-wise',VALUES(remarks),remarks);";

    internal const string DateWiseMonthlyUpsert = @"ON DUPLICATE KEY UPDATE
working_days=IF(COALESCE(source_type,'') IN ('','Monthly','Date-wise'),VALUES(working_days),working_days),
present_days=IF(COALESCE(source_type,'') IN ('','Monthly','Date-wise'),VALUES(present_days),present_days),
payable_days=IF(COALESCE(source_type,'') IN ('','Monthly','Date-wise'),VALUES(payable_days),payable_days),
lop_days=IF(COALESCE(source_type,'') IN ('','Monthly','Date-wise'),VALUES(lop_days),lop_days),
remarks=IF(COALESCE(source_type,'') IN ('','Monthly','Date-wise'),VALUES(remarks),remarks),
source_type=IF(COALESCE(source_type,'') IN ('','Monthly','Date-wise'),'Date-wise',source_type);";

    internal static bool TryGetDays(string month, out int days)
    {
        if (!DateOnly.TryParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture,
            DateTimeStyles.None, out var date))
        {
            days = 0;
            return false;
        }

        days = DateTime.DaysInMonth(date.Year, date.Month);
        return true;
    }

    internal static bool UsesCalendarDivisor(string? sourceType) =>
        string.IsNullOrEmpty(sourceType) || sourceType is "Monthly" or "Date-wise";

    internal static bool IsManualMonthly(string sourceType) => sourceType is "Monthly" or "MonthlySplit" or SalaryDivisorRules.OverrideSource;

    internal static (DateTime Start, DateTime End) CycleRange(string period, int startDay, int endDay) =>
        CycleRange(DateTime.ParseExact(period + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture), startDay, endDay);

    internal static (DateTime Start, DateTime End) CycleRange(DateTime period, int startDay, int endDay)
    {
        var month = new DateTime(period.Year, period.Month, 1);
        var startMonth = startDay > 1 ? month.AddMonths(-1) : month;
        var start = ClampDay(startMonth, startDay);
        // Paired cutoffs use the same start anchor on both sides of adjacent cycles.
        var end = startDay > 1 && endDay == startDay - 1 ? ClampDay(month, startDay).AddDays(-1) : ClampDay(month, endDay);
        return (start, end);
    }

    internal static int CycleDays(string period, int startDay, int endDay)
    {
        var range = CycleRange(period, startDay, endDay);
        return (range.End - range.Start).Days + 1;
    }

    internal static (DateTime Start, DateTime End, string Month) CycleForDate(DateTime date, int startDay, int endDay,
        IReadOnlyList<EmployeeCycleProfile>? versions = null)
    {
        var period = new DateTime(date.Year, date.Month, 1);
        if (versions is { Count: > 0 })
        {
            // A late October punch may belong to the November profile, even on its first month.
            var next = period.AddMonths(1);
            var nextMonth = next.ToString("yyyy-MM", CultureInfo.InvariantCulture);
            var upcoming = SalaryDivisorRules.Cycle(versions, nextMonth);
            var nextRange = CycleRange(next, upcoming?.StartDay ?? startDay, upcoming?.EndDay ?? endDay);
            if (date.Date >= nextRange.Start) return (nextRange.Start, nextRange.End, nextMonth);
            var month = period.ToString("yyyy-MM", CultureInfo.InvariantCulture);
            var current = SalaryDivisorRules.Cycle(versions, month);
            var currentRange = CycleRange(period, current?.StartDay ?? startDay, current?.EndDay ?? endDay);
            return (currentRange.Start, currentRange.End, month);
        }
        var range = CycleRange(period, startDay, endDay);
        if (startDay > 1 && date.Date > range.End)
        {
            period = period.AddMonths(1);
            range = CycleRange(period, startDay, endDay);
        }
        return (range.Start, range.End, period.ToString("yyyy-MM", CultureInfo.InvariantCulture));
    }

    private static DateTime ClampDay(DateTime month, int day) =>
        month.AddDays(Math.Clamp(day, 1, DateTime.DaysInMonth(month.Year, month.Month)) - 1);
}
