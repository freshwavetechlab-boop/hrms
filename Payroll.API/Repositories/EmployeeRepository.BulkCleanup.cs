using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed record EmployeeCleanupRequest(int ClientId, int[] EmployeeIds, string Group, string[]? Path = null);

public partial class EmployeeRepository
{
    internal sealed record CleanupRow(int EmployeeId, string EmployeeCode, int Count, int Removable,
        string FirstPeriod, string LastPeriod, string Protection);
    internal sealed record CleanupStep(string Label, string Action, int Count);
    internal sealed record CleanupPlan(CleanupRow[] Rows, string Version)
    {
        public int Removable => Rows.Sum(row => row.Removable);
        public EmployeeBlockingGroup[] Children { get; init; } = [];
        public CleanupStep[] Steps { get; init; } = [];
        public string Action { get; init; } = "delete";
        public string Reason { get; init; } = "";
    }

    // Use the same administrator boundary as Client Cleanup, plus roster and module permissions.
    internal static string[] AllowedCleanupKeys(AuthUser actor, int clientId)
    {
        if (!CanReviewEmployeeLinks(actor, clientId)) return [];
        List<string> keys = [];
        if (CanUnlinkAttendance(actor)) keys.AddRange(["monthly-attendance", "daily-attendance"]);
        if (actor.Permissions.Contains("payroll.run", StringComparer.OrdinalIgnoreCase)) keys.Add("adjustments");
        return keys.ToArray();
    }

    private sealed record CleanupSource(string Table, string Employee, string Client, string Period, string Eligible);

    private static CleanupSource CleanupTarget(EmployeeCleanupRequest request, AuthUser actor)
    {
        if (!AllowedCleanupKeys(actor, request.ClientId).Contains(request.Group)) throw new UnauthorizedAccessException();
        var ids = request.EmployeeIds;
        if (ids is null || ids.Length is < 1 or > BulkDeleteLimit || ids.Any(id => id <= 0) || ids.Distinct().Count() != ids.Length)
            throw new InvalidOperationException("Review a distinct selection of employees from one client.");
        return request.Group switch
        {
            "daily-attendance" => new("employee_daily_attendance", "employee_id", "client_id",
                "DATE_FORMAT(t.attendance_date,'%Y-%m-%d')", "TRUE"),
            "monthly-attendance" => new("employee_monthly_attendance", "employee_id", "client_id", "t.attendance_month", "TRUE"),
            "adjustments" => new("payrolladjustments", "EmployeeId", "ClientId", "t.PayPeriod",
                "t.PayRunId IS NULL AND t.TravelAdvanceId IS NULL AND t.Status IN ('Approved','Cancelled')"),
            _ => throw new UnauthorizedAccessException()
        };
    }

    internal async Task<CleanupPlan> PreviewEmployeeCleanupAsync(EmployeeCleanupRequest request, AuthUser actor, CancellationToken token)
    {
        if (request.Path is not null)
            return await ReviewEmployeeLinksAsync(request, actor, null, "", "", token);
        var source = CleanupTarget(request, actor);
        await using var db = Connection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, token);
        return await ReadCleanupPlanAsync(db, tx, source, request, false, token);
    }

    private static async Task<CleanupPlan> ReadCleanupPlanAsync(MySqlConnection db, MySqlTransaction tx,
        CleanupSource source, EmployeeCleanupRequest request, bool locking, CancellationToken token)
    {
        var args = new { request.EmployeeIds, request.ClientId, source.Table };
        // Do not allow an unreviewed cascade, or a non-transactional delete on a legacy installation.
        var safe = await db.ExecuteScalarAsync<int>(new CommandDefinition("""
            SELECT COUNT(*) FROM information_schema.TABLES
            WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=@Table AND ENGINE='InnoDB'
              AND NOT EXISTS (SELECT 1 FROM information_schema.REFERENTIAL_CONSTRAINTS
                WHERE UNIQUE_CONSTRAINT_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME=@Table
                AND DELETE_RULE IN ('CASCADE','SET NULL'))
            """, args, tx, cancellationToken: token));
        if (safe != 1) throw new InvalidOperationException("These records require review in their own module.");
        var employees = (await db.QueryAsync<EmployeeDeleteReviewRow>(new CommandDefinition("""
            SELECT Id EmployeeId, EmployeeCode, UpdatedAt FROM employees
            WHERE ClientId=@ClientId AND Id IN @EmployeeIds ORDER BY Id
            """ + (locking ? " FOR UPDATE" : ""), args, tx, cancellationToken: token))).ToArray();
        if (employees.Length != request.EmployeeIds.Length)
            throw new DBConcurrencyException("The employee selection changed. Refresh the deletion review.");
        // A saved run can use a non-calendar attendance cycle. Protect the employee's history until the run is resolved.
        var payroll = (await db.QueryAsync<int>(new CommandDefinition(
            "SELECT DISTINCT EmployeeId FROM payrunemployees WHERE EmployeeId IN @EmployeeIds",
            args, tx, cancellationToken: token))).ToHashSet();
        var codes = employees.ToDictionary(e => e.EmployeeId, e => e.EmployeeCode);
        var rows = new Dictionary<int, CleanupRow>();
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(JsonSerializer.SerializeToUtf8Bytes(employees));
        // Stream a stable snapshot, keeping only per-employee summaries in memory and in the UI.
        await using var reader = await db.ExecuteReaderAsync(new CommandDefinition($"""
            SELECT t.{source.Employee}, {source.Period}, IF({source.Eligible},1,0), t.*
            FROM {source.Table} t WHERE t.{source.Client}=@ClientId AND t.{source.Employee} IN @EmployeeIds
            ORDER BY t.{source.Employee}, {source.Period}, t.id
            """ + (locking ? " FOR UPDATE" : ""), args, tx, cancellationToken: token));
        var values = new object[reader.FieldCount];
        while (await reader.ReadAsync(token))
        {
            reader.GetValues(values);
            hash.AppendData(JsonSerializer.SerializeToUtf8Bytes(values));
            var id = reader.GetInt32(0);
            var period = reader.GetString(1);
            var reason = payroll.Contains(id) ? "Linked payroll run"
                : reader.GetInt32(2) == 0 ? "Applied, travel-linked or pending adjustment" : "";
            var row = rows.GetValueOrDefault(id) ?? new CleanupRow(id, codes[id], 0, 0, period, period, "");
            rows[id] = row with { Count = row.Count + 1, Removable = row.Removable + (reason == "" ? 1 : 0),
                LastPeriod = period, Protection = reason == "" ? row.Protection : reason };
        }
        var summary = rows.Values.ToArray();
        hash.AppendData(JsonSerializer.SerializeToUtf8Bytes(summary));
        return new(summary, Convert.ToHexString(hash.GetHashAndReset()));
    }

    internal async Task<int> ApplyEmployeeCleanupAsync(EmployeeCleanupRequest request, string version, AuthUser actor,
        string ip, string agent, CancellationToken token)
    {
        if (request.Path is not null)
            return (await ReviewEmployeeLinksAsync(request, actor, version, ip, agent, token)).Removable;
        var source = CleanupTarget(request, actor);
        await using var db = Connection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.Serializable, token);
        var plan = await ReadCleanupPlanAsync(db, tx, source, request, true, token);
        if (plan.Version != version || plan.Removable == 0)
            throw new DBConcurrencyException("The linked records changed. Review this group again.");
        var ids = plan.Rows.Where(row => row.Removable > 0).Select(row => row.EmployeeId).ToArray();
        var removed = await db.ExecuteAsync(new CommandDefinition($"""
            DELETE t FROM {source.Table} t JOIN employees e ON e.Id=t.{source.Employee}
            WHERE e.ClientId=@ClientId AND t.{source.Client}=@ClientId AND e.Id IN @Ids
              AND ({source.Eligible}) AND NOT EXISTS (SELECT 1 FROM payrunemployees p WHERE p.EmployeeId=e.Id)
            """, new { request.ClientId, Ids = ids }, tx, cancellationToken: token));
        if (removed != plan.Removable) throw new DBConcurrencyException("The record count changed. Review this group again.");
        await AuthRepository.WriteAuditAsync(db, actor.Id, actor.Email, "employees.bulk-cleanup", "EmployeeLinks", "POST",
            "/api/employees/bulk-delete/cleanup", 200, ip, agent,
            JsonSerializer.Serialize(new { request.ClientId, request.Group, EmployeeIds = ids, Removed = removed, version }), tx);
        await tx.CommitAsync(token);
        return removed;
    }
}
