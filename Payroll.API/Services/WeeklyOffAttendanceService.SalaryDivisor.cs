using System.Data;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static partial class WeeklyOffAttendanceService
{
    private sealed class SalaryDayEmployee
    {
        public int EmployeeId { get; set; }
        public int WorkLocationId { get; set; }
        public string? Category { get; set; }
        public int? StartDay { get; set; }
        public int? EndDay { get; set; }
    }

    internal static async Task<Dictionary<int, AttendanceSalaryDivisor>> ReadSalaryDivisorsAsync(
        MySqlConnection db, IDbTransaction? tx, int clientId, string month, int[] ids)
    {
        if (ids.Length == 0 || !MonthlyPayrollCalendar.TryGetDays(month, out _)) return [];
        var setting = SalaryDivisorRules.Effective((await AttendanceIntegrationRepository.ReadAsync(db, tx, clientId)).SalaryDivisorPolicies, month);
        if (setting is null) return [];
        var (start, end) = EmployeeEmploymentRules.PolicyCycleDaysSql("e");
        var employees = await db.QueryAsync<SalaryDayEmployee>($"""
            SELECT e.Id EmployeeId, COALESCE(e.WorkLocationId,0) WorkLocationId,
                   NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.skillCategory')),'null') Category,
                   {start} StartDay, {end} EndDay
            FROM employees e WHERE e.ClientId=@clientId AND e.Id IN @ids
            """, new { clientId, ids }, tx);
        var ranges = employees.Where(e => e.StartDay is >= 1 and <= 31 && e.EndDay is >= 1 and <= 31)
            .Select(e => (Employee: e, Range: MonthlyPayrollCalendar.CycleRange(month, e.StartDay!.Value, e.EndDay!.Value)))
            .Where(e => (e.Range.End - e.Range.Start).Days is >= 0 and < 31).ToArray();
        if (ranges.Length == 0) return [];
        var scheduled = setting.Mode == SalaryDivisorRules.Scheduled;
        var schedules = scheduled ? await LoadAsync(db, tx, clientId, ids) : null;
        var holidays = scheduled ? await ReadPolicyHolidaysAsync(db, tx, clientId,
            ranges.Min(item => item.Range.Start), ranges.Max(item => item.Range.End), includeRestricted: false) : [];
        return ranges.ToDictionary(item => item.Employee.EmployeeId, item =>
        {
            var workWeek = schedules?.Policies.GetValueOrDefault(item.Employee.EmployeeId)?.WorkWeek;
            return SalaryDivisorRules.Resolve(setting, item.Employee.Category, item.Employee.WorkLocationId, item.Range.Start, item.Range.End,
                workWeek is null ? null : new AttendanceWorkWeek(workWeek, schedules!.WorkWeeks.GetValueOrDefault(workWeek)), holidays);
        });
    }

    internal static async Task<Dictionary<int, decimal>> ReadScheduledPayableDaysAsync(MySqlConnection db, IDbTransaction? tx, int clientId,
        IReadOnlyDictionary<int, AttendanceSalaryDivisor> bases)
    {
        var schedules = bases.Where(item => item.Value.ScheduledDates is { Count: > 0 }).ToDictionary();
        if (schedules.Count == 0) return [];
        var rows = await ReadDaysAsync(db, tx, clientId, schedules.Keys.ToArray(),
            schedules.Values.Min(item => item.ScheduledDates!.Min()), schedules.Values.Max(item => item.ScheduledDates!.Max()));
        return rows.Where(day => schedules[day.EmployeeId].ScheduledDates!.Contains(day.Date.Date))
            .GroupBy(day => day.EmployeeId)
            .ToDictionary(group => group.Key, group => group.Sum(day => day.Status is "H" or "WO" ? 1 : day.PayableValue));
    }

    internal static async Task<AttendanceSalaryDivisor?> ReadTemplateSalaryDivisorAsync(MySqlConnection db, IDbTransaction? tx,
        int clientId, string month, string? category, int locationId, DateTime start, DateTime end)
    {
        var setting = SalaryDivisorRules.Effective((await AttendanceIntegrationRepository.ReadAsync(db, tx, clientId)).SalaryDivisorPolicies, month);
        if (setting is null) return null;
        if (setting.Mode != SalaryDivisorRules.Scheduled) return SalaryDivisorRules.Resolve(setting, category, locationId, start, end);
        var week = await db.QueryFirstOrDefaultAsync<string>("""
            SELECT work_week FROM leave_attendance_preferences
            WHERE client_id=@clientId AND COALESCE(work_location_id,0) IN (0,@locationId)
            ORDER BY COALESCE(work_location_id,0) DESC,id DESC LIMIT 1
            """, new { clientId, locationId }, tx) ?? LeaveAttendanceRepository.DefaultPolicyWorkWeek;
        var configuration = await db.QueryFirstOrDefaultAsync<string>("""
            SELECT CAST(ConfigJson AS CHAR) FROM dropdownmasters
            WHERE Type='Work Week' AND IsActive=TRUE AND ClientId IN (0,@clientId) AND Value=@week ORDER BY ClientId DESC,Id LIMIT 1
            """, new { clientId, week }, tx);
        var holidays = await ReadPolicyHolidaysAsync(db, tx, clientId, start, end, includeRestricted: false);
        return SalaryDivisorRules.Resolve(setting, category, locationId, start, end, new AttendanceWorkWeek(week, configuration), holidays);
    }
}
