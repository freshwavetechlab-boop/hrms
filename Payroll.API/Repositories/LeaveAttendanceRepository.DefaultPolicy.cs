using System.Data;
using System.Globalization;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    internal const string DefaultPolicyWorkWeek = "Sunday off";
    internal static readonly TimeSpan DefaultPolicyFrom = new(9, 0, 0);
    internal static readonly TimeSpan DefaultPolicyTo = new(17, 0, 0);

    public async Task<DefaultAttendancePolicy> GetDefaultAttendancePolicyAsync(int clientId)
    {
        await using var db = CreateConnection();
        await db.OpenAsync();
        return await ReadDefaultAttendancePolicyAsync(db, null, clientId);
    }

    public async Task<DefaultAttendancePolicy?> GetPayrollDefaultAttendancePolicyAsync(int clientId)
    {
        await using var db = CreateConnection();
        await db.OpenAsync();
        return await DefaultPayrollAttendanceScope.IsActiveClientAsync(db, null, clientId)
            ? await ReadDefaultAttendancePolicyAsync(db, null, clientId) : null;
    }

    private static async Task<DefaultAttendancePolicy> ReadDefaultAttendancePolicyAsync(MySqlConnection db, IDbTransaction? tx, int clientId)
    {
        var resolver = await AttendanceShiftResolver.LoadAsync(db, tx, clientId, employeeId: 0);
        var settings = resolver.Resolve(0, EmployeeEmploymentRules.Today);
        var rules = await ReadAttendanceSettingsAsync(db, tx, clientId, settings.Rules);
        var preferences = await ReadPreferencesAsync(db, tx, clientId);
        var integration = await AttendanceIntegrationRepository.ReadAsync(db, tx, clientId);
        return new(clientId, FormatPolicyTime(settings.CheckInTime), FormatPolicyTime(settings.CheckOutTime),
            settings.Id > 0 || settings.ShiftId > 0, preferences.WorkWeek, preferences.AttendanceCycleStartDay,
            preferences.AttendanceCycleEndDay, rules, integration.AttendanceCutoffDay) { SalaryDivisorPolicies = integration.SalaryDivisorPolicies };
    }

    public async Task<(DefaultAttendancePolicy? Policy, string? Error)> SaveDefaultAttendancePolicyAsync(SaveDefaultAttendancePolicyRequest request)
    {
        if (request.ClientId <= 0) return (null, "Select an active client.");
        if (request.SalaryDivisorPolicy is { } salaryPolicy && SalaryDivisorRules.Validate(salaryPolicy) is { } divisorError)
            return (null, divisorError);
        if (request.AttendanceCycleStartDay is int start && !IsValidDay(start)
            || request.AttendanceCycleEndDay is int end && !IsValidDay(end))
            return (null, "Attendance cycle days must be between 1 and 31.");
        if (request.AttendanceCutoffDay is int cutoff && !IsValidDay(cutoff))
            return (null, "Attendance cutoff day must be between 1 and 31.");
        var workWeek = request.WorkWeek?.Trim();
        if (workWeek is not null && (workWeek.Length > 80 || !await IsValidWorkWeekAsync(workWeek, request.ClientId)))
            return (null, "Select a valid weekly off pattern for this client.");
        if (!TimeOnly.TryParseExact(request.From, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var from)
            || !TimeOnly.TryParseExact(request.To, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out var to) || from == to)
            return (null, "Enter different From and To times in 24-hour format.");
        var shift = BuildDefaultAttendanceShift(request.ClientId, from.ToTimeSpan(), to.ToTimeSpan(), EmployeeEmploymentRules.Today);
        if (ValidateShift(shift) is { } validationError) return (null, validationError);

        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var client = await db.QuerySingleOrDefaultAsync<int?>("SELECT Id FROM clients WHERE Id=@ClientId AND IsActive=TRUE FOR UPDATE", new { request.ClientId }, tx);
        if (client is null) return (null, "Select an active client.");
        var preferenceError = await SaveDefaultPolicyPreferencesAsync(db, tx, request.ClientId, workWeek,
            request.AttendanceCycleStartDay, request.AttendanceCycleEndDay);
        if (preferenceError is not null) return (null, preferenceError);
        await AttendanceIntegrationRepository.EnsureRowAsync(db, tx, request.ClientId);
        var integration = await AttendanceIntegrationRepository.ReadAsync(db, tx, request.ClientId, locked: true);
        if (request.AttendanceRules is { } rules)
        {
            var current = await ReadAttendanceSettingsAsync(db, tx, request.ClientId, integration.Rules);
            rules.ClientId = request.ClientId;
            rules.CheckInTime = current.CheckInTime;
            rules.CheckOutTime = current.CheckOutTime;
            rules.ShiftId = current.ShiftId;
            if (ValidateAttendanceSettings(rules) is { } rulesError) return (null, rulesError);
        }
        var previous = integration.DefaultShiftIds.Count == 0 ? null : await db.QueryFirstOrDefaultAsync<AttendanceShift>(ShiftSelectSql + @"
WHERE client_id=@ClientId AND id IN @ShiftIds AND is_active=TRUE AND effective_from<=@EffectiveFrom AND (effective_to IS NULL OR effective_to>=@EffectiveFrom)
ORDER BY effective_from DESC, id DESC LIMIT 1", new { request.ClientId, ShiftIds = integration.DefaultShiftIds, shift.EffectiveFrom }, tx);
        var legacy = previous is null ? (await AttendanceShiftResolver.LoadAsync(db, tx, request.ClientId, employeeId: 0)).Resolve(0, shift.EffectiveFrom) : null;
        var matchingLegacy = legacy is { Id: > 0 } && legacy.CheckInTime == shift.StartTime && legacy.CheckOutTime == shift.EndTime;
        var shiftChanged = !matchingLegacy && (previous?.StartTime != shift.StartTime || previous?.EndTime != shift.EndTime);
        if (shiftChanged)
            integration.DefaultShiftIds.Add(await SaveGeneratedDefaultShiftAsync(db, tx, shift));
        if (request.AttendanceRules is { } requestedRules)
        {
            await WriteAttendanceSettingsAsync(db, tx, requestedRules);
            integration.Rules = requestedRules.Rules;
        }
        var cutoffChanged = request.AttendanceCutoffDaySpecified && integration.AttendanceCutoffDay != request.AttendanceCutoffDay;
        if (cutoffChanged)
            integration.AttendanceCutoffDay = request.AttendanceCutoffDay;
        if (request.SalaryDivisorPolicy is { } divisorPolicy)
        {
            var locationIds = divisorPolicy.CategoryRules.Where(rule => rule.WorkLocationId.HasValue).Select(rule => rule.WorkLocationId!.Value).Distinct().ToArray();
            if (locationIds.Length > 0 && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM worklocations WHERE ClientId=@ClientId AND IsActive=TRUE AND Id IN @Ids",
                    new { request.ClientId, Ids = locationIds }, tx) != locationIds.Length)
                return (null, "Select active work locations of this client for the category rules.");
            integration.SalaryDivisorPolicies.RemoveAll(item => item.EffectiveMonth == divisorPolicy.EffectiveMonth);
            integration.SalaryDivisorPolicies.Add(divisorPolicy);
            integration.SalaryDivisorPolicies.Sort((left, right) => string.CompareOrdinal(left.EffectiveMonth, right.EffectiveMonth));
        }
        if (shiftChanged || request.AttendanceRules is not null || cutoffChanged || request.SalaryDivisorPolicy is not null)
            await AttendanceIntegrationRepository.WriteAsync(db, tx, request.ClientId, integration);
        var saved = await ReadDefaultAttendancePolicyAsync(db, tx, request.ClientId);
        if (workWeek is not null && !string.Equals(saved.WorkWeek, workWeek, StringComparison.Ordinal))
            return (null, "The weekly off pattern could not be saved. Review the selection and try again.");
        if (request.AttendanceCycleStartDay is int startDay && saved.AttendanceCycleStartDay != startDay
            || request.AttendanceCycleEndDay is int endDay && saved.AttendanceCycleEndDay != endDay)
            return (null, "The attendance cycle could not be saved. Review the dates and try again.");
        if (request.AttendanceCutoffDaySpecified && saved.AttendanceCutoffDay != request.AttendanceCutoffDay)
            return (null, "The attendance cutoff could not be saved. Review the selection and try again.");
        await tx.CommitAsync();
        return (saved, null);
    }

    private static Task<int> SaveGeneratedDefaultShiftAsync(MySqlConnection db, IDbTransaction tx, AttendanceShift shift) =>
        db.ExecuteScalarAsync<int>(@"INSERT INTO attendance_shifts
(client_id,shift_code,shift_name,shift_type,start_time,end_time,is_overnight,grace_minutes,break_minutes,minimum_full_day_hours,minimum_half_day_hours,effective_from,is_active,rules_json)
VALUES(@ClientId,@ShiftCode,@ShiftName,@ShiftType,@StartTime,@EndTime,@IsOvernight,@GraceMinutes,@BreakMinutes,@MinimumFullDayHours,@MinimumHalfDayHours,@EffectiveFrom,TRUE,CAST(@RulesJson AS JSON)); SELECT LAST_INSERT_ID();", shift, tx);

    private static async Task<string?> SaveDefaultPolicyPreferencesAsync(MySqlConnection db, IDbTransaction tx, int clientId,
        string? workWeek = null, int? cycleStartDay = null, int? cycleEndDay = null)
    {
        var existing = await db.QueryFirstOrDefaultAsync<LeaveAttendancePreferences>(@"SELECT id AS Id,
attendance_cycle_start_day AS AttendanceCycleStartDay, attendance_cycle_end_day AS AttendanceCycleEndDay,
payroll_report_generation_day AS PayrollReportGenerationDay
FROM leave_attendance_preferences
WHERE client_id=@ClientId AND COALESCE(work_location_id,0)=0 ORDER BY id DESC LIMIT 1 FOR UPDATE", new { ClientId = clientId }, tx);
        var start = cycleStartDay ?? existing?.AttendanceCycleStartDay ?? 1;
        var end = cycleEndDay ?? existing?.AttendanceCycleEndDay ?? 31;
        if ((cycleStartDay.HasValue || cycleEndDay.HasValue) && AttendanceCycleDays(start, end) > 31)
            return "Attendance cycle cannot exceed 31 days in any payroll month.";
        if (existing is not null)
        {
            var cycleChanged = start != existing.AttendanceCycleStartDay || end != existing.AttendanceCycleEndDay;
            if (workWeek is not null || cycleChanged)
                await db.ExecuteAsync(@"UPDATE leave_attendance_preferences SET work_week=COALESCE(@WorkWeek,work_week),
attendance_cycle_start_day=@StartDay, attendance_cycle_end_day=@EndDay, payroll_report_generation_day=@ReportDay
WHERE id=@Id AND client_id=@ClientId", new { existing.Id, ClientId = clientId, WorkWeek = workWeek, StartDay = start, EndDay = end,
                    ReportDay = cycleChanged ? end : existing.PayrollReportGenerationDay }, tx);
            return null;
        }
        await db.ExecuteAsync(@"INSERT INTO leave_attendance_preferences (client_id,work_location_id,work_week,attendance_cycle_start_day,attendance_cycle_end_day,payroll_report_generation_day)
VALUES(@ClientId,0,@WorkWeek,@StartDay,@EndDay,@EndDay)",
            new { ClientId = clientId, WorkWeek = workWeek ?? DefaultPolicyWorkWeek, StartDay = start, EndDay = end }, tx);
        return null;
    }

    internal static async Task SeedNewClientAttendancePolicyAsync(MySqlConnection db, IDbTransaction tx, int clientId)
    {
        await db.ExecuteAsync(@"INSERT INTO attendance_settings (client_id,check_in_time,check_out_time)
VALUES(@ClientId,@CheckInTime,@CheckOutTime)", new { ClientId = clientId, CheckInTime = DefaultPolicyFrom, CheckOutTime = DefaultPolicyTo }, tx);
        await SaveDefaultPolicyPreferencesAsync(db, tx, clientId);
    }

    internal static AttendanceShift BuildDefaultAttendanceShift(int clientId, TimeSpan from, TimeSpan to, DateTime effectiveFrom)
    {
        var overnight = to < from;
        var duration = (decimal)((overnight ? to.Add(TimeSpan.FromDays(1)) : to) - from).TotalHours;
        return new AttendanceShift
        {
            ClientId = clientId,
            ShiftCode = "DEFAULT-" + Guid.NewGuid().ToString("N"),
            ShiftName = "Client default shift",
            StartTime = from,
            EndTime = to,
            IsOvernight = overnight,
            EffectiveFrom = effectiveFrom.Date,
            MinimumFullDayHours = Math.Floor(duration * 100) / 100,
            MinimumHalfDayHours = Math.Floor(duration * 50) / 100,
            Rules = new AttendanceShiftRules { HoursMethod = "Inherit", BreakMode = "None" }
        };
    }

    private static string FormatPolicyTime(TimeSpan value) => value.ToString(@"hh\:mm", CultureInfo.InvariantCulture);
}
