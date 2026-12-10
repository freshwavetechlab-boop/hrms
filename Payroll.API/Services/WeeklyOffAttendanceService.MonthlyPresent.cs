using System.Data;
using System.Globalization;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static partial class WeeklyOffAttendanceService
{
    private sealed record EligibleDate(int EmployeeId, DateTime AttendanceDate);
    private sealed record ApprovedPaidLeave(int EmployeeId, DateTime FromDate, DateTime ToDate, string Code, decimal Units);

    internal static async Task AddMonthlyPresentCalculationAsync(MySqlConnection db, int clientId, string month,
        IReadOnlyList<EmployeeMonthlyAttendance> rows, bool allowBeforeJoiningDate)
    {
        if (rows.Count == 0) return;
        var monthStart = DateTime.ParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture);
        if (monthStart.Year is <= 1 or >= 9999) return;
        var monthEnd = monthStart.AddMonths(1).AddDays(-1);
        var ids = rows.Select(row => row.EmployeeId).ToArray();
        var context = await LoadAsync(db, null, clientId, ids);
        var cycles = rows.Where(row => context.Policies.ContainsKey(row.EmployeeId)).ToDictionary(row => row.EmployeeId, row =>
        {
            var policy = context.Policies[row.EmployeeId];
            return MonthlyPayrollCalendar.CycleRange(monthStart, policy.StartDay, policy.EndDay);
        });
        if (cycles.Count == 0) return;
        var from = cycles.Values.Min(cycle => cycle.Start);
        var to = cycles.Values.Max(cycle => cycle.End);
        var eligibility = await ReadMonthlyEligibleDatesAsync(db, clientId, month, ids, from, to, allowBeforeJoiningDate);
        var recorded = (await ReadDaysAsync(db, null, clientId, ids, from.AddDays(-31), to.AddDays(31))).ToList();
        var recordedByEmployee = recorded.ToLookup(day => day.EmployeeId);
        var publishedForMonth = context.Versions.Any(version => version.EffectiveFrom.Date <= monthEnd);
        var resolved = publishedForMonth ? Resolve(context, recorded, from, to).ToLookup(day => day.EmployeeId) : null;
        var holidays = await ReadPolicyHolidaysAsync(db, null, clientId, from, to, includeRestricted: false);
        var paidLeaveCodes = (await db.QueryAsync<string>("SELECT code FROM leave_types WHERE client_id=@ClientId AND type='Paid' AND code NOT IN ('LOP','LWP')", new { ClientId = clientId }))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var approved = paidLeaveCodes.Count == 0 ? null : (await db.QueryAsync<ApprovedPaidLeave>(@"SELECT r.EmployeeId,r.FromDate,r.ToDate,lt.code Code,
 CAST(CASE WHEN r.DayType='Full Day' THEN 1 ELSE 0.5 END AS DECIMAL(3,1)) Units
 FROM essleaverequests r JOIN leave_types lt ON lt.id=r.LeaveTypeId AND lt.client_id=r.ClientId
 LEFT JOIN leave_type_policies p ON p.leave_type_id=lt.id
 WHERE r.ClientId=@ClientId AND r.EmployeeId IN @Ids AND r.Status='Approved' AND r.FromDate<=@To AND r.ToDate>=@From
 AND lt.type='Paid' AND lt.code NOT IN ('LOP','LWP') AND COALESCE(p.attendance_action,'Mark as leave')<>'Mark as present'",
            new { ClientId = clientId, Ids = ids, From = from, To = to })).ToLookup(leave => leave.EmployeeId);

        foreach (var row in rows)
        {
            if (!cycles.TryGetValue(row.EmployeeId, out var cycle)) continue;
            var dates = eligibility[row.EmployeeId].Select(day => day.AttendanceDate.Date)
                .Where(date => date >= cycle.Start && date <= cycle.End).ToHashSet();
            if (!MonthlyPayrollCalendar.UsesCalendarDivisor(row.SourceType) && row.SourceType != SalaryDivisorRules.OverrideSource)
            {
                row.PresentCalculation = new(0, 0, 0, 0, dates.Count, UnavailableReason: "Use the reviewed source or location attendance to update this employee.");
                continue;
            }

            var workWeek = context.Policies[row.EmployeeId].WorkWeek;
            var config = context.WorkWeeks.GetValueOrDefault(workWeek);
            var source = recordedByEmployee[row.EmployeeId].Where(day => dates.Contains(day.Date.Date)).ToDictionary(day => day.Date.Date);
            var approvedLeave = approved?[row.EmployeeId] ?? [];
            if (resolved is not null && context.Versions.Any(version => version.EffectiveFrom.Date <= cycle.End))
            {
                var days = resolved[row.EmployeeId].Where(day => day.Date >= cycle.Start && day.Date <= cycle.End).ToArray();
                var reason = PayRunRepository.AttendancePolicyError(cycle.Start, cycle.End, days, null, null);
                if (reason.Length == 0 && days.Any(day => !dates.Contains(day.Date.Date) && day.PayableValue != 0))
                    reason = "Payable attendance exists outside this employee's eligible dates. Review the dated attendance.";
                var weeklyOff = days.Where(day => day.Status == "WO" && dates.Contains(day.Date.Date) && !day.Pending).Sum(day => day.PayableValue);
                var holiday = days.Where(day => day.Status == "H" && dates.Contains(day.Date.Date)).Sum(day => day.PayableValue);
                var leave = days.Where(day => paidLeaveCodes.Contains(day.Status) && dates.Contains(day.Date.Date)).Sum(day => day.PayableValue);
                row.PresentCalculation = new(weeklyOff + holiday + leave, weeklyOff, holiday, leave, dates.Count,
                    reason.Length == 0 ? days.Where(day => day.Status == "Present").Sum(day => day.PayableValue) : null,
                    reason.Length == 0 ? days.Sum(day => day.PayableValue) : null, reason.Length == 0 ? null : reason);
                continue;
            }

            var fullAttendance = source.Count == dates.Count && source.Values.All(day => !string.IsNullOrWhiteSpace(day.Status));
            var calendar = new AttendanceWorkWeek(workWeek, config);
            var reasonForLegacy = !calendar.IsConfigured && !fullAttendance ? "The employee's weekly-off pattern is unknown. Review the policy or enter Present manually." : null;
            var weeklyOffDays = 0m;
            var holidayDays = 0m;
            var paidLeaveDays = 0m;
            bool IsHoliday(DateTime date) => holidays.Any(holiday => holiday.StartDate.Date <= date && holiday.EndDate.Date >= date
                && (holiday.AllLocations || holiday.WorkLocationIds.Contains(row.WorkLocationId)));
            bool IsWeeklyOff(DateTime date) => calendar.IsConfigured && !calendar.IsWorking(date);
            foreach (var date in dates)
            {
                if (source.TryGetValue(date, out var day) && !string.IsNullOrWhiteSpace(day.Status))
                {
                    if (day.Status.Equals("WO", StringComparison.OrdinalIgnoreCase)) weeklyOffDays++;
                    else if (day.Status.Equals("H", StringComparison.OrdinalIgnoreCase)) holidayDays++;
                    else if (paidLeaveCodes.Contains(day.Status))
                    {
                        var approvedUnits = approvedLeave.Where(item => item.FromDate.Date <= date && item.ToDate.Date >= date
                            && item.Code.Equals(day.Status, StringComparison.OrdinalIgnoreCase)).Select(item => item.Units).DefaultIfEmpty(1).Max();
                        if (approvedUnits < 1 || day.PayableValue < 1) fullAttendance = false;
                        if (approvedUnits < 1 && IsHoliday(date)) holidayDays++;
                        else if (approvedUnits < 1 && IsWeeklyOff(date)) weeklyOffDays++;
                        else paidLeaveDays += Math.Clamp(day.PayableValue, 0, approvedUnits);
                    }
                    else if (!day.Status.Equals("Present", StringComparison.OrdinalIgnoreCase))
                    {
                        var isKnownAbsence = (day.Status.Equals("A", StringComparison.OrdinalIgnoreCase)
                            || day.Status.Equals("Absent", StringComparison.OrdinalIgnoreCase) || context.UnpaidCodes.Contains(day.Status))
                            && day.PayableValue == 0;
                        if (!isKnownAbsence)
                        {
                            fullAttendance = false;
                            reasonForLegacy ??= "A dated attendance entry could not be used to calculate Present. Review it or enter Present manually.";
                        }
                    }
                    continue;
                }

                if (IsHoliday(date)) holidayDays++;
                else if (IsWeeklyOff(date)) weeklyOffDays++;
                else paidLeaveDays += approvedLeave.Where(item => item.FromDate.Date <= date && item.ToDate.Date >= date)
                    .Select(item => item.Units).DefaultIfEmpty().Max();
            }

            row.PresentCalculation = new(weeklyOffDays + holidayDays + paidLeaveDays, weeklyOffDays, holidayDays, paidLeaveDays, dates.Count,
                fullAttendance ? source.Values.Where(day => day.Status.Equals("Present", StringComparison.OrdinalIgnoreCase)).Sum(day => day.PayableValue) : null,
                UnavailableReason: reasonForLegacy);
        }
    }

    private static async Task<ILookup<int, EligibleDate>> ReadMonthlyEligibleDatesAsync(MySqlConnection db, int clientId,
        string month, int[] ids, DateTime from, DateTime to, bool allowBeforeJoiningDate)
    {
        var joining = AttendanceJoiningDateOverride.EffectiveJoiningSql("e", "@Month", "@From", allowBeforeJoiningDate);
        var eligible = EmployeeEmploymentRules.EligibleOn("e", "calendar.AttendanceDate", true);
        var rows = await db.QueryAsync<EligibleDate>($@"WITH RECURSIVE calendar AS (
    SELECT CAST(@From AS DATE) AttendanceDate
    UNION ALL SELECT DATE_ADD(AttendanceDate, INTERVAL 1 DAY) FROM calendar WHERE AttendanceDate < @To
 )
 SELECT e.Id EmployeeId,calendar.AttendanceDate FROM employees e CROSS JOIN calendar
 WHERE e.ClientId=@ClientId AND e.Id IN @Ids
 AND calendar.AttendanceDate>=COALESCE({joining},@From) AND {eligible}",
            new { ClientId = clientId, Month = month, Ids = ids, From = from, To = to });
        return rows.ToLookup(row => row.EmployeeId);
    }

    private static async Task<List<Holiday>> ReadPolicyHolidaysAsync(MySqlConnection db, IDbTransaction? tx, int clientId,
        DateTime from, DateTime to, bool includeRestricted)
    {
        var holidays = (await db.QueryAsync<Holiday>(@"SELECT id Id,name Name,start_date StartDate,end_date EndDate,all_locations AllLocations
 FROM holidays WHERE client_id=@ClientId AND start_date<=@ToDate AND end_date>=@FromDate
 AND (@IncludeRestricted OR holiday_type NOT IN ('Restricted Holiday','RH')) ORDER BY start_date,id",
            new { ClientId = clientId, FromDate = from.Date, ToDate = to.Date, IncludeRestricted = includeRestricted }, tx)).AsList();
        if (holidays.Count == 0) return holidays;
        var locations = (await db.QueryAsync<(int HolidayId, int WorkLocationId)>(@"SELECT holiday_id HolidayId,work_location_id WorkLocationId
 FROM holiday_locations WHERE holiday_id IN @Ids", new { Ids = holidays.Select(day => day.Id).ToArray() }, tx)).ToLookup(row => row.HolidayId, row => row.WorkLocationId);
        foreach (var holiday in holidays) holiday.WorkLocationIds = locations[holiday.Id].ToList();
        return holidays;
    }
}
