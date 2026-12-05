using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class ScheduledJobRepository
{
    public const string AttendancePayrollHandler = "ATTENDANCE_PAYROLL";
    private const string AttendancePayrollJobCodePrefix = "ATTENDANCE_PAYROLL_";
    private const string AttendancePayrollScheduleType = "AttendanceCycle";
    private const int MaxAttendancePayrollAttempts = 3;
    private static readonly JsonSerializerOptions AttendanceScheduleJson = new(JsonSerializerDefaults.Web);
    private static readonly TimeZoneInfo AttendancePayrollTimeZone = TimeZoneInfo.FindSystemTimeZoneById("Asia/Kolkata");

    internal sealed record AttendancePayrollConfig(int ClientId, string[] PolicyBatchIds, int[] Months, string Time,
        DateTime AfterUtc, int EnabledByUserId = 0, AttendancePayrollOccurrence? Pending = null, DateTime? RetryAtUtc = null, int FailedAttempts = 0);

    internal sealed record AttendancePayrollPolicyGroup(int Id, string PolicyBatchId, int CycleEndDay, int CycleStartDay = 1);
    internal sealed record AttendancePayrollOccurrence(DateTime AtUtc, string Period, AttendancePayrollOccurrencePolicy[] Policies);

    private static string AttendancePayrollJobCode(int clientId) =>
        AttendancePayrollJobCodePrefix + clientId.ToString(CultureInfo.InvariantCulture);

    public async Task<bool> IsAttendancePayrollJobAsync(int id)
    {
        await using var db = Db();
        await db.OpenAsync();
        return await IsAttendancePayrollJobAsync(db, id);
    }

    private static Task<bool> IsAttendancePayrollJobAsync(MySqlConnection db, int id) =>
        db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM scheduled_jobs WHERE Id=@Id AND HandlerKey=@Handler)",
            new { Id = id, Handler = AttendancePayrollHandler });

    public async Task<AttendancePayrollSchedule?> GetAttendancePayrollScheduleAsync(int clientId)
    {
        if (clientId <= 0) throw new InvalidOperationException("Select a client.");
        await using var db = Db();
        var job = await db.QuerySingleOrDefaultAsync<ScheduledJob>(@"SELECT * FROM scheduled_jobs
WHERE JobCode=@JobCode AND HandlerKey=@Handler", new { JobCode = AttendancePayrollJobCode(clientId), Handler = AttendancePayrollHandler });
        return job is null ? null : AttendancePayrollScheduleFor(job, ReadAttendancePayrollConfig(job));
    }

    public async Task<AttendancePayrollSchedule> SaveAttendancePayrollScheduleAsync(AttendancePayrollScheduleSaveRequest request, bool canEditActive = false)
    {
        if (request.ClientId <= 0) throw new InvalidOperationException("Select a client.");
        if (request.Months is not { Length: >= 1 and <= 12 } || request.Months.Any(month => month is < 1 or > 12)
            || request.Months.Distinct().Count() != request.Months.Length)
            throw new InvalidOperationException("Select one or more different months from January to December.");
        if (!TryReadAttendancePayrollTime(request.Time, out var time))
            throw new InvalidOperationException("Enter a valid time in 24-hour HH:mm format.");
        if (request.PolicyBatchIds is null || request.PolicyBatchIds.Any(string.IsNullOrWhiteSpace))
            throw new InvalidOperationException("Select active attendance policies or use all policies.");
        var requestedPolicies = request.PolicyBatchIds.Select(id => id.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();

        await using var db = Db();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        // This is the same client lock used when the attendance policy membership is saved.
        var clientName = await db.QuerySingleOrDefaultAsync<string?>("SELECT Name FROM clients WHERE Id=@ClientId AND IsActive=TRUE FOR UPDATE",
            new { request.ClientId }, tx) ?? throw new InvalidOperationException("Select an active client.");
        var jobCode = AttendancePayrollJobCode(request.ClientId);
        var existing = await db.QuerySingleOrDefaultAsync<ScheduledJob>("SELECT * FROM scheduled_jobs WHERE JobCode=@JobCode FOR UPDATE",
            new { JobCode = jobCode }, tx);
        if (existing is { IsRunning: true }) throw new InvalidOperationException("Edit the schedule after the current payroll attempt finishes.");
        if (existing is not null && existing.HandlerKey != AttendancePayrollHandler)
            throw new InvalidOperationException("The attendance payroll schedule code is already in use.");
        if (existing is { IsEnabled: true } && !canEditActive)
            throw new InvalidOperationException("Payroll run permission is required to edit an active attendance payroll schedule.");
        var previous = existing is null ? null : ReadAttendancePayrollConfig(existing);

        var groups = await ReadAttendancePayrollGroupsAsync(db, tx, request.ClientId);
        var clientPolicies = groups.Select(group => group.PolicyBatchId).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        if (requestedPolicies.Except(clientPolicies, StringComparer.OrdinalIgnoreCase).Any())
            throw new InvalidOperationException("An attendance policy is no longer active for this client. Refresh the policy selection.");
        var selected = clientPolicies.Where(id => requestedPolicies.Contains(id, StringComparer.OrdinalIgnoreCase)).Order().ToArray();
        var config = new AttendancePayrollConfig(request.ClientId, selected, request.Months.Order().ToArray(),
            time.ToString("HH:mm", CultureInfo.InvariantCulture), DateTime.UtcNow, previous?.EnabledByUserId ?? 0);
        var isEnabled = existing?.IsEnabled ?? false;
        var next = isEnabled ? NextAttendancePayrollOccurrence(config, groups)?.AtUtc : null;
        var name = $"Attendance payroll · {clientName}";
        if (name.Length > 220) name = name[..220];
        var description = "Regular payroll draft at each attendance policy cycle end.";
        await db.ExecuteAsync(@"INSERT INTO scheduled_jobs
(JobCode,JobName,Description,HandlerKey,IsEnabled,ScheduleType,DailyRunTime,ConfigJson,NextRunAt)
VALUES(@JobCode,@JobName,@Description,@Handler,@IsEnabled,@ScheduleType,@Time,@ConfigJson,@NextRunAt)
ON DUPLICATE KEY UPDATE JobName=@JobName,Description=@Description,ScheduleType=@ScheduleType,
DailyRunTime=@Time,ConfigJson=@ConfigJson,NextRunAt=@NextRunAt", new
        {
            JobCode = jobCode, JobName = name, Description = description, Handler = AttendancePayrollHandler,
            IsEnabled = isEnabled, ScheduleType = AttendancePayrollScheduleType, config.Time,
            ConfigJson = JsonSerializer.Serialize(config, AttendanceScheduleJson), NextRunAt = next
        }, tx);
        var saved = await db.QuerySingleAsync<ScheduledJob>("SELECT * FROM scheduled_jobs WHERE JobCode=@JobCode", new { JobCode = jobCode }, tx);
        await tx.CommitAsync();
        return AttendancePayrollScheduleFor(saved, config);
    }

    private static async Task<ScheduledJob?> SetAttendancePayrollEnabledAsync(MySqlConnection db, int id, bool enabled, int actorUserId)
    {
        await using var tx = await db.BeginTransactionAsync();
        var job = await db.QuerySingleOrDefaultAsync<ScheduledJob>("SELECT * FROM scheduled_jobs WHERE Id=@Id AND HandlerKey=@Handler FOR UPDATE",
            new { Id = id, Handler = AttendancePayrollHandler }, tx);
        if (job is null) return null;
        if (job.IsRunning) throw new InvalidOperationException("Change the schedule status after the current payroll attempt finishes.");
        if (job.IsEnabled == enabled) return WithUtcAttendanceNextRun(job);
        if (enabled && actorUserId <= 0) throw new InvalidOperationException("An authorized payroll user must enable this schedule.");

        var config = ReadAttendancePayrollConfig(job) with
        {
            AfterUtc = DateTime.UtcNow, EnabledByUserId = enabled ? actorUserId : 0,
            RetryAtUtc = null, Pending = null, FailedAttempts = 0
        };
        DateTime? next = null;
        if (enabled)
        {
            var activeClient = await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@ClientId AND IsActive=TRUE)",
                new { config.ClientId }, tx);
            if (!activeClient) throw new InvalidOperationException("Select an active client.");
            next = NextAttendancePayrollOccurrence(config, await ReadAttendancePayrollGroupsAsync(db, tx, config.ClientId))?.AtUtc
                ?? throw new InvalidOperationException("Select at least one active attendance policy before enabling payroll scheduling.");
        }
        await db.ExecuteAsync("UPDATE scheduled_jobs SET IsEnabled=@Enabled,ConfigJson=@ConfigJson,NextRunAt=@NextRunAt WHERE Id=@Id",
            new { Enabled = enabled, ConfigJson = JsonSerializer.Serialize(config, AttendanceScheduleJson), NextRunAt = next, Id = id }, tx);
        await tx.CommitAsync();
        job.IsEnabled = enabled;
        job.NextRunAt = next;
        job.ConfigJson = JsonSerializer.Serialize(config, AttendanceScheduleJson);
        return WithUtcAttendanceNextRun(job);
    }

    private async Task RunDueAttendancePayrollJobsAsync(MySqlConnection db, CancellationToken cancellationToken)
    {
        var ids = await db.QueryAsync<int>("SELECT Id FROM scheduled_jobs WHERE HandlerKey=@Handler AND IsEnabled=TRUE ORDER BY NextRunAt,Id",
            new { Handler = AttendancePayrollHandler });
        foreach (var id in ids)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                await TryRunAttendancePayrollJobAsync(db, id, cancellationToken);
            }
            catch (Exception error) when (!cancellationToken.IsCancellationRequested)
            {
                logger.LogError(error, "Could not process attendance payroll schedule {JobId}.", id);
            }
        }
    }

    private async Task TryRunAttendancePayrollJobAsync(MySqlConnection db, int id, CancellationToken cancellationToken)
    {
        var lockName = await db.ExecuteScalarAsync<string>("SELECT LEFT(SHA2(CONCAT('attendance-payroll:',DATABASE(),':',@Id),256),64)", new { Id = id });
        if (await db.ExecuteScalarAsync<int?>("SELECT GET_LOCK(@Name,0)", new { Name = lockName }) != 1) return;
        try
        {
            await using var tx = await db.BeginTransactionAsync(cancellationToken);
            var job = await db.QuerySingleOrDefaultAsync<ScheduledJob>(@"SELECT * FROM scheduled_jobs
WHERE Id=@Id AND IsEnabled=TRUE AND HandlerKey=@Handler FOR UPDATE", new { Id = id, Handler = AttendancePayrollHandler }, tx);
            if (job is null) return;
            var config = ReadAttendancePayrollConfig(job);
            var occurrence = config.Pending ?? NextAttendancePayrollOccurrence(config, await ReadAttendancePayrollGroupsAsync(db, tx, config.ClientId));
            var dueAt = AttendancePayrollDueAt(config, occurrence);

            // If a process stopped mid-run, the connection lock has already been released.
            // Payroll's per-period run identity prevents a duplicate draft on recovery.
            if (job.IsRunning)
                await db.ExecuteAsync(@"UPDATE scheduled_job_runs SET Status='Failed',CompletedAt=NOW(),FailureCount=1,
Message='The scheduler stopped before recording its result.' WHERE JobId=@Id AND Status='Running'", new { Id = id }, tx);
            if (occurrence is null || dueAt > DateTime.UtcNow)
            {
                if (job.IsRunning || job.NextRunAt != dueAt)
                    await db.ExecuteAsync("UPDATE scheduled_jobs SET IsRunning=FALSE,NextRunAt=@DueAt WHERE Id=@Id",
                        new { DueAt = dueAt, Id = id }, tx);
                await tx.CommitAsync(cancellationToken);
                return;
            }

            config = config with { Pending = occurrence };
            await db.ExecuteAsync(@"UPDATE scheduled_jobs SET IsRunning=TRUE,LastStatus='Running',LastMessage='',
NextRunAt=@DueAt,ConfigJson=@ConfigJson WHERE Id=@Id",
                new { DueAt = dueAt, Id = id, ConfigJson = JsonSerializer.Serialize(config, AttendanceScheduleJson) }, tx);
            var runId = await db.ExecuteScalarAsync<long>(@"INSERT INTO scheduled_job_runs (JobId,JobCode,StartedAt,Status,TriggeredBy)
VALUES (@Id,@JobCode,NOW(),'Running','Scheduler'); SELECT LAST_INSERT_ID();", new { job.Id, job.JobCode }, tx);
            await tx.CommitAsync(cancellationToken);

            var watch = Stopwatch.StartNew();
            ScheduledJobRunResult result;
            Exception? error = null;
            try
            {
                var cycleEnd = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(occurrence.AtUtc, AttendancePayrollTimeZone));
                result = await attendancePayrollRunner.RunAsync(config.ClientId, occurrence.Period, cycleEnd,
                    occurrence.Policies, config.EnabledByUserId, cancellationToken);
            }
            catch (AttendancePayrollPendingException pending)
            {
                error = pending;
                result = new ScheduledJobRunResult { Message = pending.Message };
            }
            catch (Exception exception)
            {
                error = exception;
                logger.LogError(error, "Attendance payroll schedule {JobId} failed for {PayrollPeriod}.", id, occurrence.Period);
                result = new ScheduledJobRunResult { FailureCount = 1, Message = "The scheduled payroll attempt could not be completed." };
            }
            watch.Stop();
            await CompleteAttendancePayrollOccurrenceAsync(db, job, config, occurrence, runId, watch.ElapsedMilliseconds, result, error);
            cancellationToken.ThrowIfCancellationRequested();
        }
        finally { await db.ExecuteAsync("SELECT RELEASE_LOCK(@Name)", new { Name = lockName }); }
    }

    private static async Task CompleteAttendancePayrollOccurrenceAsync(MySqlConnection db, ScheduledJob job, AttendancePayrollConfig config,
        AttendancePayrollOccurrence occurrence, long runId, long durationMs, ScheduledJobRunResult result, Exception? error)
    {
        var now = DateTime.UtcNow;
        var pending = error is AttendancePayrollPendingException;
        var defer = pending && now.AddMinutes(1) <= occurrence.AtUtc.AddDays(1);
        var failures = pending ? config.FailedAttempts : config.FailedAttempts + 1;
        var retry = error is not null && !pending && failures < MaxAttendancePayrollAttempts;
        var updated = defer || retry
            ? config with { Pending = occurrence, RetryAtUtc = now.AddMinutes(defer ? 1 : 15), FailedAttempts = failures }
            : config with { AfterUtc = occurrence.AtUtc, Pending = null, RetryAtUtc = null, FailedAttempts = 0 };
        var nextOccurrence = updated.Pending ?? NextAttendancePayrollOccurrence(updated, await ReadAttendancePayrollGroupsAsync(db, null, config.ClientId));
        var next = AttendancePayrollDueAt(updated, nextOccurrence);
        var status = defer ? "Deferred" : error is null && result.FailureCount == 0 ? "Completed" : "Failed";
        var message = result.Message.Length <= 1000 ? result.Message : result.Message[..1000];
        await using var tx = await db.BeginTransactionAsync();
        await db.ExecuteAsync(@"UPDATE scheduled_job_runs SET CompletedAt=NOW(),Status=@Status,SuccessCount=@SuccessCount,
FailureCount=@FailureCount,Message=@Message,ErrorDetails=@ErrorDetails,DurationMs=@DurationMs WHERE Id=@RunId;
UPDATE scheduled_jobs SET IsRunning=FALSE,LastRunAt=NOW(),NextRunAt=IF(IsEnabled,@NextRunAt,NULL),LastStatus=@Status,
LastMessage=@Message,ConfigJson=@ConfigJson WHERE Id=@JobId;", new
        {
            RunId = runId, JobId = job.Id, Status = status, result.SuccessCount,
            FailureCount = pending && !defer ? 1 : result.FailureCount,
            Message = message, ErrorDetails = error?.ToString(), DurationMs = durationMs,
            NextRunAt = next, ConfigJson = JsonSerializer.Serialize(updated, AttendanceScheduleJson)
        }, tx);
        await tx.CommitAsync();
    }

    private static async Task<AttendancePayrollPolicyGroup[]> ReadAttendancePayrollGroupsAsync(MySqlConnection db, MySqlTransaction? tx, int clientId) =>
        (await db.QueryAsync<AttendancePayrollPolicyGroup>(@"SELECT g.id AS Id,
COALESCE(NULLIF(TRIM(g.policy_batch_id),''), CONCAT('group:',g.id)) AS PolicyBatchId,
g.attendance_cycle_end_day AS CycleEndDay, g.attendance_cycle_start_day AS CycleStartDay
FROM attendance_groups g JOIN clients c ON c.Id=g.client_id AND c.IsActive=TRUE
WHERE g.client_id=@ClientId AND g.is_active=TRUE AND g.attendance_cycle_end_day BETWEEN 1 AND 31
ORDER BY g.id", new { ClientId = clientId }, tx)).ToArray();

    internal static AttendancePayrollOccurrence? NextAttendancePayrollOccurrence(AttendancePayrollConfig config, AttendancePayrollPolicyGroup[] groups)
    {
        var scoped = groups.Where(group => config.PolicyBatchIds.Length == 0 ||
            config.PolicyBatchIds.Contains(group.PolicyBatchId, StringComparer.OrdinalIgnoreCase))
            .GroupBy(group => group.PolicyBatchId, StringComparer.OrdinalIgnoreCase)
            .Select(group => new
            {
                Groups = group.ToArray(),
                Policy = new AttendancePayrollOccurrencePolicy(group.Key, group.Select(item => item.Id).Order().ToArray())
            }).ToArray();
        if (scoped.Length == 0 || !TryReadAttendancePayrollTime(config.Time, out var time)) return null;
        var after = TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(config.AfterUtc, DateTimeKind.Utc), AttendancePayrollTimeZone);
        var firstMonth = new DateTime(after.Year, after.Month, 1);
        for (var offset = 0; offset <= 12; offset++)
        {
            var month = firstMonth.AddMonths(offset);
            if (!config.Months.Contains(month.Month)) continue;
            var period = month.ToString("yyyy-MM", CultureInfo.InvariantCulture);
            var next = scoped.GroupBy(item => item.Groups.Max(group => MonthlyPayrollCalendar.CycleRange(period, group.CycleStartDay, group.CycleEndDay).End))
                .OrderBy(group => group.Key).FirstOrDefault(group => group.Key.Add(time.ToTimeSpan()) > after);
            if (next is null) continue;
            var local = next.Key.Add(time.ToTimeSpan());
            return new AttendancePayrollOccurrence(TimeZoneInfo.ConvertTimeToUtc(local, AttendancePayrollTimeZone),
                period, next.Select(item => item.Policy).ToArray());
        }
        return null;
    }

    private static DateTime? AttendancePayrollDueAt(AttendancePayrollConfig config, AttendancePayrollOccurrence? occurrence) =>
        config.RetryAtUtc ?? occurrence?.AtUtc;

    private static bool TryReadAttendancePayrollTime(string? value, out TimeOnly time) =>
        TimeOnly.TryParseExact(value, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out time);

    private static AttendancePayrollConfig ReadAttendancePayrollConfig(ScheduledJob job)
    {
        var config = JsonSerializer.Deserialize<AttendancePayrollConfig>(job.ConfigJson, AttendanceScheduleJson);
        if (config is null || config.ClientId <= 0 || config.PolicyBatchIds is null || config.Months is not { Length: > 0 }
            || config.AfterUtc == default || job.JobCode != AttendancePayrollJobCode(config.ClientId))
            throw new InvalidOperationException("The attendance payroll schedule is missing its client or month configuration.");
        return config;
    }

    private static AttendancePayrollSchedule AttendancePayrollScheduleFor(ScheduledJob job, AttendancePayrollConfig config) =>
        new(job.Id, config.ClientId, config.PolicyBatchIds, config.Months, config.Time, job.IsEnabled, WithUtcAttendanceNextRun(job).NextRunAt);

    private static ScheduledJob WithUtcAttendanceNextRun(ScheduledJob job)
    {
        if (job.NextRunAt is DateTime next) job.NextRunAt = DateTime.SpecifyKind(next, DateTimeKind.Utc);
        return job;
    }
}
