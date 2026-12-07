using System.Data;
using Dapper;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    public sealed record ManagerAssignmentRequest(int ClientId, int WorkLocationId, int[]? EmployeeIds);
    public sealed record ManagerAssignmentResult(int AssignedCount, int SelectedCount);
    public sealed record ManagerLocationOption(int Id, string Name);
    public sealed record ManagerEmployeeOption(int Id, string EmployeeCode, string Name, int WorkLocationId, int? ReportingManagerUserId, int ReportingManagerId);
    public sealed record ManagerAssignmentOptions(List<ManagerLocationOption> Locations, List<ManagerEmployeeOption> Employees);

    public async Task<ManagerAssignmentOptions> GetManagerAssignmentOptionsAsync(int clientId)
    {
        await using var db = Connection();
        await db.OpenAsync();
        using var result = await db.QueryMultipleAsync($"""
            SELECT w.Id,w.Name FROM worklocations w JOIN clients c ON c.Id=w.ClientId AND c.IsActive=TRUE
            WHERE w.ClientId=@clientId AND w.IsActive=TRUE ORDER BY w.Name,w.Id;
            SELECT e.Id,e.EmployeeCode,TRIM(CONCAT_WS(' ',e.FirstName,e.LastName)) Name,
                e.WorkLocationId,e.ReportingManagerUserId,e.ReportingManagerId
            FROM employees e JOIN worklocations w ON w.Id=e.WorkLocationId AND w.ClientId=e.ClientId AND w.IsActive=TRUE
            JOIN clients c ON c.Id=e.ClientId AND c.IsActive=TRUE
            WHERE e.ClientId=@clientId AND {EmployeeEmploymentRules.EligibleOn("e", "@today")}
            ORDER BY e.FirstName,e.LastName,e.EmployeeCode,e.Id;
            """, new { clientId, today = EmployeeEmploymentRules.Today });
        return new((await result.ReadAsync<ManagerLocationOption>()).AsList(), (await result.ReadAsync<ManagerEmployeeOption>()).AsList());
    }

    public async Task<ManagerAssignmentResult> AssignReportingManagerAsync(int managerId, ManagerAssignmentRequest request, string actor)
    {
        var ids = request.EmployeeIds?.Distinct().Order().ToArray() ?? [];
        if (request.ClientId <= 0 || managerId <= 0 || request.WorkLocationId <= 0 || ids.Length == 0 || ids[0] <= 0)
            throw new ArgumentException("Choose a client, reporting manager, work location and at least one employee.");

        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var today = EmployeeEmploymentRules.Today;
        var scope = new { request.ClientId, request.WorkLocationId, managerId, ids, today };
        if (await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@ClientId AND IsActive=TRUE FOR UPDATE", scope, tx) is null)
            throw new InvalidOperationException("The selected client is unavailable.");
        var managerEmployeeId = await db.QuerySingleOrDefaultAsync<int?>($"""
            SELECT COALESCE(u.EmployeeId,0) FROM authusers u
            WHERE u.Id=@managerId AND ({ReportingManagerEligibleSql}) FOR UPDATE
            """, scope, tx) ?? throw new InvalidOperationException("The reporting manager is no longer available for this client.");
        if (await db.ExecuteScalarAsync<int?>("SELECT Id FROM worklocations WHERE Id=@WorkLocationId AND ClientId=@ClientId AND IsActive=TRUE FOR UPDATE", scope, tx) is null)
            throw new InvalidOperationException("The selected work location is no longer active in this client.");

        var selected = (await db.QueryAsync<(int Id, int? LoginId, int LegacyId)>($"""
            SELECT e.Id,e.ReportingManagerUserId,e.ReportingManagerId FROM employees e
            WHERE e.ClientId=@ClientId AND e.WorkLocationId=@WorkLocationId AND e.Id IN @ids
              AND {EmployeeEmploymentRules.EligibleOn("e", "@today")}
            ORDER BY e.Id FOR UPDATE
            """, scope, tx)).AsList();
        if (selected.Count != ids.Length)
            throw new DBConcurrencyException("One or more selected employees are no longer active at this work location. Refresh the employee selection.");
        var changedIds = selected.Where(e => e.LoginId != managerId || e.LegacyId != managerEmployeeId).Select(e => e.Id).ToArray();
        if (changedIds.Length > 0)
        {
            if (managerEmployeeId > 0)
            {
                var links = await db.QueryAsync<(int Id, int ParentId)>("""
                    SELECT e.Id, CASE WHEN COALESCE(e.ReportingManagerUserId,0)>0 THEN COALESCE(u.EmployeeId,0) ELSE e.ReportingManagerId END
                    FROM employees e LEFT JOIN authusers u ON u.Id=e.ReportingManagerUserId
                    WHERE e.ClientId=@ClientId AND e.IsActive=TRUE
                    """, scope, tx);
                EnsureReportingChain(managerEmployeeId, changedIds, links.ToDictionary(row => row.Id, row => row.ParentId));
            }
            // Record the same IT0001 fields as Employee Master in one batch. Only changed rows
            // get a new assignment version, so retrying an already applied request is harmless.
            await db.ExecuteAsync("""
                INSERT INTO employee_audit_trail (EmployeeId,EmployeeCode,ActionType,InfotypeCode,FieldName,OldValue,NewValue,EffectiveFrom,ChangedBy)
                SELECT Id,EmployeeCode,'Master Update','0001','ReportingManagerUserId',COALESCE(ReportingManagerUserId,0),@managerId,@today,@actor
                FROM employees WHERE ClientId=@ClientId AND Id IN @changedIds AND COALESCE(ReportingManagerUserId,0)<>@managerId
                UNION ALL
                SELECT Id,EmployeeCode,'Master Update','0001','ReportingManagerId',ReportingManagerId,@managerEmployeeId,@today,@actor
                FROM employees WHERE ClientId=@ClientId AND Id IN @changedIds AND ReportingManagerId<>@managerEmployeeId;
                UPDATE employees SET ReportingManagerUserId=@managerId,ReportingManagerId=@managerEmployeeId
                WHERE ClientId=@ClientId AND Id IN @changedIds;
                UPDATE employee_it0001_org_assignment SET Status='Historical',EffectiveTo=GREATEST(EffectiveFrom,DATE_SUB(@today,INTERVAL 1 DAY))
                WHERE ClientId=@ClientId AND EmployeeId IN @changedIds AND Status='Active' AND EffectiveFrom<=@today;
                INSERT INTO employee_it0001_org_assignment
                  (EmployeeId,ClientId,ActionType,EffectiveFrom,Status,Department,Designation,Grade,WorkLocationId,ReportingManagerId,ReportingManagerUserId,WorkEmail,PortalAccess,ChangeReason,CreatedBy)
                SELECT Id,ClientId,'Master Update',@today,'Active',Department,Designation,Grade,WorkLocationId,ReportingManagerId,ReportingManagerUserId,WorkEmail,PortalAccess,'Reporting manager assigned',@actor
                FROM employees WHERE ClientId=@ClientId AND Id IN @changedIds;
                """, new { request.ClientId, changedIds, managerId, managerEmployeeId, actor, today }, tx);
        }
        await tx.CommitAsync();
        return new(changedIds.Length, selected.Count);
    }

    internal static void EnsureReportingChain(int managerEmployeeId, IEnumerable<int> selectedIds, IReadOnlyDictionary<int,int> parents)
    {
        var selected = selectedIds.ToHashSet();
        var visited = new HashSet<int>();
        for (var next = managerEmployeeId; next > 0; next = parents.GetValueOrDefault(next))
        {
            if (selected.Contains(next))
                throw new InvalidOperationException("The selection includes the manager or one of their supervisors. Remove them before assigning.");
            if (!visited.Add(next))
                throw new InvalidOperationException("The reporting manager's existing chain contains a loop. Correct it before assigning employees.");
        }
    }
}
