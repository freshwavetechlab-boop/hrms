using System.Data;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed record BulkEmployeeUnlinkRequest(int ClientId, string ReviewToken, bool LoginLinks, bool AttendanceMappings);
public sealed record BulkEmployeeUnlinkResult(int LoginLinks, int AttendanceMappings);

public partial class EmployeeRepository
{
    internal sealed record EmployeeUnlinkLink(int Id, int EmployeeId);
    internal sealed record EmployeeUnlinkPlan(EmployeeUnlinkLink[] Logins, EmployeeUnlinkLink[] Attendance);

    private static bool CanUnlinkLogins(AuthUser actor) => actor.Permissions.Contains("security.manage", StringComparer.OrdinalIgnoreCase)
        || actor.ClientId.HasValue && actor.Permissions.Contains("client.users.manage", StringComparer.OrdinalIgnoreCase);

    private static bool CanUnlinkAttendance(AuthUser actor) => actor.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase)
        || actor.Permissions.Contains("attendance.manage", StringComparer.OrdinalIgnoreCase);

    private static async Task<EmployeeUnlinkPlan> ReadUnlinkPlanAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, int[] employeeIds, int actorId, bool logins, bool attendance, bool lockRows, CancellationToken token)
    {
        var locking = lockRows ? " FOR UPDATE" : "";
        var args = new { ClientId = clientId, EmployeeIds = employeeIds, ActorId = actorId };
        var users = logins ? (await db.QueryAsync<EmployeeUnlinkLink>(new CommandDefinition("""
            SELECT u.Id,u.EmployeeId FROM authusers u JOIN employees e ON e.Id=u.EmployeeId
            WHERE e.Id IN @EmployeeIds AND e.ClientId=@ClientId AND u.ClientId=@ClientId AND u.Id<>@ActorId
            ORDER BY u.Id
            """ + locking, args, tx, cancellationToken: token))).ToArray() : [];
        var memberships = attendance ? (await db.QueryAsync<EmployeeUnlinkLink>(new CommandDefinition("""
            SELECT m.id Id,m.employee_id EmployeeId FROM attendance_group_employees m
            JOIN attendance_groups g ON g.id=m.attendance_group_id JOIN employees e ON e.Id=m.employee_id
            WHERE e.Id IN @EmployeeIds AND e.ClientId=@ClientId AND g.client_id=@ClientId
            ORDER BY m.id
            """ + locking, args, tx, cancellationToken: token))).ToArray() : [];
        return new(users, memberships);
    }

    internal async Task<BulkEmployeeUnlinkResult> ApplyBulkUnlinkAsync(BulkEmployeeUnlinkRequest request,
        EmployeeUnlinkPlan reviewed, AuthUser actor, string ip, string agent, CancellationToken token)
    {
        if (!CanManageClientRoster(actor, request.ClientId) || request.LoginLinks && !CanUnlinkLogins(actor)
            || request.AttendanceMappings && !CanUnlinkAttendance(actor)) throw new UnauthorizedAccessException();
        var users = request.LoginLinks ? reviewed.Logins : [];
        var memberships = request.AttendanceMappings ? reviewed.Attendance : [];
        var employeeIds = users.Concat(memberships).Select(link => link.EmployeeId).Distinct().Order().ToArray();
        if (employeeIds.Length == 0) throw new InvalidOperationException("Select a type of link to remove.");

        await using var db = Connection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.Serializable, token);
        var current = await ReadUnlinkPlanAsync(db, tx, request.ClientId, employeeIds, actor.Id,
            request.LoginLinks, request.AttendanceMappings, lockRows: true, token);
        if (!current.Logins.SequenceEqual(users) || !current.Attendance.SequenceEqual(memberships))
            throw new DBConcurrencyException("Employee links changed. Review the selection again before removing them.");

        await WriteEmployeeUnlinksAsync(db, tx, request.ClientId, current, actor, ip, agent, token);
        await tx.CommitAsync(token);
        return new(users.Length, memberships.Length);
    }

    private static async Task WriteEmployeeUnlinksAsync(MySqlConnection db, MySqlTransaction tx, int clientId,
        EmployeeUnlinkPlan plan, AuthUser actor, string ip, string agent, CancellationToken token)
    {
        var (users, memberships) = plan;
        var employeeIds = users.Concat(memberships).Select(link => link.EmployeeId).Distinct().ToArray();
        if (users.Length > 0)
        {
            var args = new { Ids = users.Select(link => link.Id).ToArray(), ClientId = clientId, EmployeeEmploymentRules.Today };
            // Detaching must not reactivate a login that was ineligible due to the employee's exit.
            await db.ExecuteAsync(new CommandDefinition($"""
                UPDATE authusers u JOIN employees e ON e.Id=u.EmployeeId
                SET u.IsActive=(u.IsActive AND {EmployeeEmploymentRules.EligibleOn("e", "@Today")}),u.EmployeeId=NULL
                WHERE u.Id IN @Ids AND u.ClientId=@ClientId AND e.ClientId=@ClientId;
                UPDATE authsessions SET RevokedAt=UTC_TIMESTAMP() WHERE UserId IN @Ids AND RevokedAt IS NULL;
                """, args, tx, cancellationToken: token));
        }
        if (memberships.Length > 0)
            await db.ExecuteAsync(new CommandDefinition("""
                DELETE m FROM attendance_group_employees m JOIN attendance_groups g ON g.id=m.attendance_group_id
                JOIN employees e ON e.Id=m.employee_id
                WHERE m.id IN @Ids AND g.client_id=@ClientId AND e.ClientId=@ClientId
                """, new { Ids = memberships.Select(link => link.Id).ToArray(), ClientId = clientId }, tx, cancellationToken: token));

        await AuthRepository.WriteAuditAsync(db, actor.Id, actor.Email, "employees.bulk-unlink", "EmployeeLinks", "POST",
            "/api/employees/bulk-delete/unlink", 200, ip, agent,
            JsonSerializer.Serialize(new { ClientId = clientId, EmployeeIds = employeeIds, LoginLinks = users, AttendanceMappings = memberships }), tx);
    }
}
