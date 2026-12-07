using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

internal static class ManagerAttendanceApproval
{
    internal const string PunchResource = "AttendancePunch";
    internal const string RegularizationResource = "AttendanceRegularization";
    internal const string PunchCode = "ESS.PUNCH.MANAGER";
    internal const string RegularizationCode = "ESS.REGULARIZATION.MANAGER";
    private const string ManagerStage = "Reporting Manager";
    private const string RegularizationName = "ESS attendance regularization approval";

    internal static bool IsManagedCode(string? code) =>
        string.Equals(code?.Trim(), PunchCode, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(code?.Trim(), RegularizationCode, StringComparison.OrdinalIgnoreCase);

    // Employee Master stores either a manager login or, on older assignments, an employee ID.
    // An explicit login always wins. Never substitute another location's manager.
    internal static readonly string ManagerUserIdSql = $"""
        (SELECT u.Id FROM authusers u
         WHERE u.IsActive=TRUE AND {WorkflowRepository.ApproverInClient("e.ClientId")}
           AND (u.EmployeeId IS NULL OR u.EmployeeId=0 OR
                (u.EmployeeId<>e.Id AND EXISTS(SELECT 1 FROM employees p
                    WHERE p.Id=u.EmployeeId AND p.ClientId=e.ClientId AND p.IsActive=TRUE)))
           AND (u.Id=e.ReportingManagerUserId OR (COALESCE(e.ReportingManagerUserId,0)=0
                AND e.ReportingManagerId>0 AND u.EmployeeId=e.ReportingManagerId))
         ORDER BY u.Id LIMIT 1)
        """;

    internal static Task<int?> ManagerIdAsync(MySqlConnection db, MySqlTransaction tx, int clientId, int employeeId) =>
        db.ExecuteScalarAsync<int?>($"SELECT {ManagerUserIdSql} FROM employees e WHERE e.Id=@employeeId AND e.ClientId=@clientId",
            new { employeeId, clientId }, tx);

    internal static async Task<int?> WorkflowIdAsync(MySqlConnection db, MySqlTransaction? tx, int clientId, string resource, bool includeDisabled = false)
    {
        var code = resource switch { PunchResource => PunchCode, RegularizationResource => RegularizationCode,
            _ => throw new ArgumentOutOfRangeException(nameof(resource)) };
        try
        {
            return await db.ExecuteScalarAsync<int?>("""
                SELECT Id FROM workflowmasters WHERE ClientId=@clientId AND Code=@code AND ResourceType=@resource
                    AND (IsActive=TRUE OR @includeDisabled)
                """, new { clientId, code, resource, includeDisabled }, tx);
        }
        catch (MySqlException error) when (error.Number == 1146)
        {
            // Installations without Workflow Setup continue to use direct attendance.
            return null;
        }
    }

    internal static async Task<bool> UsesReportingManagerForRegularizationAsync(MySqlConnection db, int clientId)
    {
        var (workflow, useDefault) = await ReadRegularizationRouteAsync(db, null, clientId);
        return useDefault || workflow?.Code == RegularizationCode;
    }

    internal static async Task<WorkflowMaster?> ResolveRegularizationWorkflowAsync(MySqlConnection db, MySqlTransaction tx, int clientId)
    {
        var (workflow, useDefault) = await ReadRegularizationRouteAsync(db, tx, clientId);
        if (!useDefault) return workflow;

        // Serialize the first request for a client with the admin's approval toggle.
        var activeClient = await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId AND IsActive=TRUE FOR UPDATE", new { clientId }, tx);
        if (activeClient is null) return null;

        (workflow, useDefault) = await ReadRegularizationRouteAsync(db, tx, clientId, lockRoute: true);
        return useDefault
            ? await CreateManagerWorkflowAsync(db, tx, clientId, RegularizationCode, RegularizationResource, RegularizationName, enabled: true)
            : workflow;
    }

    private static async Task<(WorkflowMaster? Workflow, bool UseDefault)> ReadRegularizationRouteAsync(
        MySqlConnection db, MySqlTransaction? tx, int clientId, bool lockRoute = false)
    {
        var lockClause = lockRoute ? " FOR UPDATE" : "";
        var managed = await db.QuerySingleOrDefaultAsync<WorkflowMaster>(
            "SELECT Id,Code,Name,ResourceType,IsActive,ClientId FROM workflowmasters WHERE ClientId=@clientId AND Code=@RegularizationCode" + lockClause,
            new { clientId, RegularizationCode }, tx);
        if (managed is { IsActive: true, ResourceType: RegularizationResource }) return (managed, false);

        var custom = await db.QueryFirstOrDefaultAsync<WorkflowMaster>("""
            SELECT Id,Code,Name,ResourceType,IsActive,ClientId FROM workflowmasters
            WHERE IsActive=TRUE AND Code<>@RegularizationCode AND (ClientId=@clientId OR ClientId IS NULL)
                AND ResourceType IN ('LeaveRequest','AttendanceRegularization')
            ORDER BY ClientId IS NULL,ResourceType='AttendanceRegularization' DESC,Id LIMIT 1
            """ + lockClause, new { clientId, RegularizationCode }, tx);
        return (custom, managed is null && custom is null);
    }

    private static async Task<WorkflowMaster> CreateManagerWorkflowAsync(MySqlConnection db, MySqlTransaction tx, int clientId,
        string code, string resource, string name, bool enabled)
    {
        var id = await db.ExecuteScalarAsync<int>("""
            INSERT INTO workflowmasters(ClientId,Code,Name,ResourceType,IsActive) VALUES(@clientId,@code,@name,@resource,@enabled);
            SELECT LAST_INSERT_ID();
            """, new { clientId, code, name, resource, enabled }, tx);
        await db.ExecuteAsync("""
            INSERT INTO workflowstages(WorkflowId,StageOrder,Name,ApproverType) VALUES(@id,1,@stage,@stage)
            """, new { id, stage = ManagerStage }, tx);
        return new() { Id = id, ClientId = clientId, Code = code, Name = name, ResourceType = resource, IsActive = enabled };
    }

    internal sealed record Setting(bool Enabled);

    internal static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        const string path = "/api/workflows/attendance-manager-approval";
        app.MapGet(path, (int clientId, HttpContext context, IConfiguration config) => Handle(clientId, null, context, config));
        app.MapPut(path, (int clientId, Setting setting, HttpContext context, IConfiguration config) => Handle(clientId, setting, context, config));

        async Task<IResult> Handle(int clientId, Setting? change, HttpContext context, IConfiguration config)
        {
            var actor = currentUser(context);
            if (actor.Id <= 0 || !actor.IsActive || actor.MustChangePassword || !actor.Permissions.Contains("workflow.manage", StringComparer.OrdinalIgnoreCase)
                || !SelectedClientAccess.Allows(actor, clientId) || actor.ClientId.HasValue && actor.ClientId != clientId)
                return Results.StatusCode(StatusCodes.Status403Forbidden);
            await using var db = new MySqlConnection(config.GetConnectionString("Default"));
            await db.OpenAsync();
            await using var tx = await db.BeginTransactionAsync();
            if (await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId AND IsActive=TRUE" +
                (change is null ? "" : " FOR UPDATE"), new { clientId }, tx) is null) return Results.NotFound();
            if (change is null)
                return Results.Ok(new { clientId, enabled = await WorkflowIdAsync(db, tx, clientId, PunchResource) is not null });
            foreach (var (code, resource, name) in new[] {
                (PunchCode, PunchResource, "App and ESS punch approval"),
                (RegularizationCode, RegularizationResource, RegularizationName) })
            {
                var master = await db.QuerySingleOrDefaultAsync<WorkflowMaster>(
                    "SELECT Id,ResourceType FROM workflowmasters WHERE ClientId=@clientId AND Code=@code FOR UPDATE", new { clientId, code }, tx);
                if (master is null)
                {
                    if (!change.Enabled && resource == PunchResource) continue;
                    await CreateManagerWorkflowAsync(db, tx, clientId, code, resource, name, change.Enabled);
                }
                else
                {
                    var stages = (await db.QueryAsync<WorkflowStage>("SELECT * FROM workflowstages WHERE WorkflowId=@Id", new { master.Id }, tx)).AsList();
                    if (master.ResourceType != resource || stages.Count != 1 || stages[0].ApproverType != ManagerStage || stages[0].ApproverUserId is > 0)
                        return Results.Conflict(new { error = $"Workflow {code} already has a different approval setup." });
                    await db.ExecuteAsync("UPDATE workflowmasters SET IsActive=@Enabled WHERE Id=@Id", new { master.Id, change.Enabled }, tx);
                }
            }
            await tx.CommitAsync();
            return Results.Ok(new { clientId, change.Enabled });
        }
    }
}
