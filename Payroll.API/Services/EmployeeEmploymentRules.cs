using System.Globalization;

namespace Payroll.API.Services;

// IT0000 is the source of dated exits and rehires. Saved payroll/payslip snapshots
// are never removed when an employee leaves.
internal static class EmployeeEmploymentRules
{
    internal static string? BeforeJoiningPayrollError(string? joiningDate, string month, string? employeeCode = null)
    {
        if (!DateTime.TryParseExact(joiningDate, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var joined)
            || !DateTime.TryParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var start)
            || joined.Date <= start.AddMonths(1).AddDays(-1)) return null;
        var subject = string.IsNullOrWhiteSpace(employeeCode) ? "The selected employees join on or after" : $"Employee {employeeCode} joined on";
        return $"Payroll cannot be generated for {start.ToString("MMMM yyyy", CultureInfo.InvariantCulture)}. {subject} {joined.ToString("d MMMM yyyy", CultureInfo.InvariantCulture)}.";
    }
    internal static DateTime Today => TimeZoneInfo.ConvertTimeBySystemTimeZoneId(DateTime.UtcNow, "Asia/Kolkata").Date;
    internal static readonly string[] ExitActions = ["Resign", "Retire", "Terminate"];
    internal static string LatestAction(string employeeAlias, string dateExpression) => $@"(SELECT lifecycle.ActionType
FROM employee_it0000_actions lifecycle WHERE lifecycle.EmployeeId={employeeAlias}.Id AND lifecycle.ClientId={employeeAlias}.ClientId
AND lifecycle.ActionType IN ('Resign','Retire','Terminate','Rehire') AND lifecycle.Status IN ('Active','Historical')
AND lifecycle.EffectiveFrom<=DATE({dateExpression}) ORDER BY lifecycle.EffectiveFrom DESC,lifecycle.Id DESC LIMIT 1)";

    internal static string EligibleOn(string employeeAlias, string dateExpression, bool historical = false)
    {
        var baseActive = $"{employeeAlias}.IsActive=TRUE";
        if (historical)
            baseActive += $@" OR EXISTS(SELECT 1 FROM employee_it0000_actions futureExit
WHERE futureExit.EmployeeId={employeeAlias}.Id AND futureExit.ClientId={employeeAlias}.ClientId
AND futureExit.ActionType IN ('Resign','Retire','Terminate') AND futureExit.Status IN ('Active','Historical')
AND futureExit.EffectiveFrom>DATE({dateExpression}))";
        return $"(({baseActive}) AND COALESCE({LatestAction(employeeAlias, dateExpression)},'Rehire') NOT IN ('Resign','Retire','Terminate'))";
    }

    internal static string EligibleInMonth(string alias, string monthExpression) =>
        $"({EligibleOn(alias, $"STR_TO_DATE(CONCAT({monthExpression},'-01'),'%Y-%m-%d')", true)} OR EXISTS(SELECT 1 FROM employee_it0000_actions monthRehire WHERE monthRehire.EmployeeId={alias}.Id AND monthRehire.ClientId={alias}.ClientId AND monthRehire.ActionType='Rehire' AND monthRehire.Status IN ('Active','Historical') AND DATE_FORMAT(monthRehire.EffectiveFrom,'%Y-%m')={monthExpression} AND {EligibleOn(alias, "monthRehire.EffectiveFrom", true)}))";

    internal static string EligibleInRange(string alias, string startExpression, string endExpression, string? effectiveJoiningDate = null)
    {
        var eligibleStart = $"GREATEST({startExpression},COALESCE({effectiveJoiningDate ?? $"DATE({alias}.DateOfJoining)"},{startExpression}))";
        return $"({startExpression} IS NOT NULL AND {endExpression} IS NOT NULL AND DATEDIFF({endExpression},{startExpression}) BETWEEN 0 AND 30 AND {eligibleStart}<={endExpression} AND ({EligibleOn(alias, eligibleStart, true)} OR EXISTS(SELECT 1 FROM employee_it0000_actions cycleRehire WHERE cycleRehire.EmployeeId={alias}.Id AND cycleRehire.ClientId={alias}.ClientId AND cycleRehire.ActionType='Rehire' AND cycleRehire.Status IN ('Active','Historical') AND cycleRehire.EffectiveFrom BETWEEN {eligibleStart} AND {endExpression} AND {EligibleOn(alias, "cycleRehire.EffectiveFrom", true)})))";
    }

    internal static string AttendanceCyclePreferenceSql(string employeeAlias, bool endDay = false)
    {
        var column = endDay ? "attendance_cycle_end_day" : "attendance_cycle_start_day";
        return $@"(SELECT pref.{column} FROM leave_attendance_preferences pref
WHERE pref.client_id={employeeAlias}.ClientId AND COALESCE(pref.work_location_id,0) IN (0,COALESCE({employeeAlias}.WorkLocationId,0))
ORDER BY COALESCE(pref.work_location_id,0) DESC,pref.id DESC LIMIT 1)";
    }

    // Only one distinct assigned cycle is usable. Unassigned employees inherit
    // their location or client preference before falling back to the calendar month.
    internal static (string Start, string End) PolicyCycleSql(string alias, string monthExpression)
    {
        var days = PolicyCycleDaysSql(alias, monthExpression);
        return AttendanceCycleDatesSql(monthExpression, days.StartDay, days.EndDay);
    }

    // Resolve the latest employee version before falling back to group, location or client.
    // A null pair is a dated return to the inherited cycle.
    internal static string EmployeeCycleSql(string alias, string monthExpression, bool endDay = false)
    {
        var field = endDay ? "EndDay" : "StartDay";
        return $"""
            (SELECT ec.cycleDay FROM modulesettings ms
             JOIN JSON_TABLE(COALESCE(JSON_EXTRACT(ms.SettingsJson,CONCAT('$.attendanceIntegration.EmployeeCycles."',{alias}.Id,'"')),JSON_ARRAY()),
                '$[*]' COLUMNS (effectiveMonth CHAR(7) PATH '$.EffectiveMonth',cycleDay INT PATH '$.{field}')) ec ON TRUE
             WHERE ms.client_id={alias}.ClientId AND ms.ModuleCode='leave_attendance' AND ec.effectiveMonth<={monthExpression}
             ORDER BY ec.effectiveMonth DESC LIMIT 1)
            """;
    }

    internal static string AssignedCycleDaySql(string alias, string monthExpression, bool endDay = false)
    {
        var group = endDay ? "g.attendance_cycle_end_day" : "g.attendance_cycle_start_day";
        return $"COALESCE({EmployeeCycleSql(alias, monthExpression, endDay)},{group},{AttendanceCyclePreferenceSql(alias, endDay)},{(endDay ? 31 : 1)})";
    }

    internal static (string StartDay, string EndDay) PolicyCycleDaysSql(string alias, string? monthExpression = null)
    {
        var from = $"FROM attendance_group_employees cycle_membership JOIN attendance_groups cycle_policy ON cycle_policy.id=cycle_membership.attendance_group_id AND cycle_policy.client_id={alias}.ClientId AND cycle_policy.is_active=TRUE WHERE cycle_membership.employee_id={alias}.Id";
        var unique = "COUNT(DISTINCT CONCAT(cycle_policy.attendance_cycle_start_day,':',cycle_policy.attendance_cycle_end_day))=1 AND MIN(cycle_policy.attendance_cycle_start_day) BETWEEN 1 AND 31 AND MIN(cycle_policy.attendance_cycle_end_day) BETWEEN 1 AND 31";
        var startDay = $"(SELECT CASE WHEN COUNT(*)=0 THEN COALESCE({AttendanceCyclePreferenceSql(alias)},1) WHEN {unique} THEN MIN(cycle_policy.attendance_cycle_start_day) END {from})";
        var endDay = $"(SELECT CASE WHEN COUNT(*)=0 THEN COALESCE({AttendanceCyclePreferenceSql(alias, endDay: true)},31) WHEN {unique} THEN MIN(cycle_policy.attendance_cycle_end_day) END {from})";
        if (monthExpression is null) return (startDay, endDay);
        return ($"COALESCE({EmployeeCycleSql(alias, monthExpression)},{startDay})",
            $"COALESCE({EmployeeCycleSql(alias, monthExpression, true)},{endDay})");
    }

    internal static (string Start, string End) AttendanceCycleDatesSql(string monthExpression, string startDay, string endDay)
    {
        var month = $"STR_TO_DATE(CONCAT({monthExpression},'-01'),'%Y-%m-%d')";
        var startMonth = $"IF({startDay}>1,DATE_SUB({month},INTERVAL 1 MONTH),{month})";
        var endOffset = $"IF(({startDay})>1 AND ({endDay})=({startDay})-1,LEAST({startDay},DAY(LAST_DAY({month})))-2,LEAST({endDay},DAY(LAST_DAY({month})))-1)";
        return ($"DATE_ADD({startMonth},INTERVAL (LEAST({startDay},DAY(LAST_DAY({startMonth})))-1) DAY)",
            $"DATE_ADD({month},INTERVAL ({endOffset}) DAY)");
    }

    internal static string EligibleInPolicyCycle(string alias, string monthExpression, bool includeBeforeJoiningDate = false)
    {
        var range = PolicyCycleSql(alias, monthExpression);
        var joining = AttendanceJoiningDateOverride.EffectiveJoiningSql(alias, monthExpression, range.Start, includeBeforeJoiningDate);
        return EligibleInRange(alias, range.Start, range.End, joining);
    }

    internal static DateTime InactiveFrom(string lastWorkingDate) => DateTime.TryParseExact(lastWorkingDate, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date) && date.Year is >= 1900 and < 9999
        ? date.Date.AddDays(1) : throw new InvalidOperationException("Enter a valid last working date (YYYY-MM-DD).");
}
