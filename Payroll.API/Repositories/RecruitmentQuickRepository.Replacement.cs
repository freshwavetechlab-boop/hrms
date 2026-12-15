using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentQuickRepository
{
    internal async Task<object> GetReplacementEmployeesAsync(int clientId, AuthUser user)
    {
        RequireCandidateAccess(clientId, user);
        await using var db = Db();
        await db.OpenAsync();
        var employees = await ReadReplacementEmployeesAsync(db, clientId, user, null);
        return employees.Select(employee => new
        {
            employee.Id, employee.EmployeeCode, Name = $"{employee.FirstName} {employee.LastName}".Trim(), Status = employee.EmploymentStatus
        });
    }

    internal async Task<bool> ApplyReplacementAsync(int clientId, RecruitmentQuickReplacement replacement, AuthUser user, EmployeeRepository employeeRepository)
    {
        RequireCandidateAccess(clientId, user);
        await using var db = Db();
        await db.OpenAsync();
        var positionIds = replacement.PositionIds.Distinct().ToArray();
        var positions = await db.QueryAsync<RecruitmentOpenPosition>(@"SELECT Id,ClientId,RequisitionId,JobLocation
FROM recruitment_open_positions WHERE ClientId=@ClientId AND Id IN @Ids", new { ClientId = clientId, Ids = positionIds });
        var permitted = await RecruitmentAccessScope.FilterAsync(db, user, positions, row => row.ClientId, row => row.JobLocation);
        if (permitted.Count == 0 || permitted.Count != positionIds.Length) throw new UnauthorizedAccessException();
        var requisitionIds = permitted.Select(row => row.RequisitionId).Distinct().Order().ToArray();
        var ids = replacement.EmployeeIds.Distinct().ToArray();
        var employees = await ReadReplacementEmployeesAsync(db, clientId, user, ids);
        if (employees.Count != ids.Length) throw new InvalidOperationException("Choose employees from this client's Employee Master.");

        async Task LinkAsync(MySqlConnection connection, MySqlTransaction tx)
        {
            foreach (var id in requisitionIds)
            {
                var existing = await connection.QuerySingleAsync<RecruitmentRequisition>(@"SELECT Id,ReplacementEmployeeId,SourceParsedJson
FROM recruitment_requisitions WHERE Id=@Id AND ClientId=@ClientId FOR UPDATE", new { Id = id, ClientId = clientId }, tx);
                var metadata = BulkHiringMetadata(existing.SourceParsedJson);
                var links = metadata["replacementEmployees"]?.Deserialize<Dictionary<int, string>>() ?? [];
                if (existing.ReplacementEmployeeId is int previousId && !links.ContainsKey(previousId))
                {
                    var name = await connection.ExecuteScalarAsync<string?>(@"SELECT TRIM(CONCAT_WS(' ',FirstName,LastName))
FROM employees WHERE Id=@Id AND ClientId=@ClientId", new { Id = previousId, ClientId = clientId }, tx);
                    if (!string.IsNullOrWhiteSpace(name)) links[previousId] = name;
                }
                foreach (var employee in employees) links[employee.Id] = $"{employee.FirstName} {employee.LastName}".Trim();
                metadata["replacementEmployees"] = JsonSerializer.SerializeToNode(links);
                metadata["replacementEmployeeNames"] = string.Join(", ", links.Values);
                await connection.ExecuteAsync(@"UPDATE recruitment_requisitions SET IsReplacement=TRUE,
ReplacementEmployeeId=COALESCE(ReplacementEmployeeId,@FirstId),SourceParsedJson=@Metadata,UpdatedAt=UTC_TIMESTAMP()
WHERE Id=@Id AND ClientId=@ClientId", new
                {
                    Id = id, ClientId = clientId, FirstId = employees.Select(employee => (int?)employee.Id).FirstOrDefault(), Metadata = metadata.ToJsonString()
                }, tx);
            }
        }

        var active = employees.Where(employee => employee.EmploymentStatus == "Active").Select(employee => employee.Id).ToList();
        if (active.Count > 0)
        {
            if (!user.Permissions.Contains("employees.manage", StringComparer.OrdinalIgnoreCase))
                throw new InvalidOperationException("Employee Master edit access is needed to mark the selected employees as resigned.");
            await employeeRepository.MarkResignedAsync(new()
            {
                ClientId = clientId, EmployeeIds = active, Reason = "Replacement hiring",
                LastWorkingDate = EmployeeEmploymentRules.Today.AddDays(-1).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
            }, user.Email, LinkAsync);
        }
        else
        {
            await using var tx = await db.BeginTransactionAsync();
            await LinkAsync(db, tx);
            await tx.CommitAsync();
        }
        return true;
    }

    private static void RequireCandidateAccess(int clientId, AuthUser user)
    {
        if (!user.IsActive || user.MustChangePassword || !SelectedClientAccess.Allows(user, clientId)
            || !RecruitmentPermissions.Has(user, "recruitment.manage")) throw new UnauthorizedAccessException();
    }

    private static async Task<List<Employee>> ReadReplacementEmployeesAsync(MySqlConnection db, int clientId, AuthUser user, int[]? ids)
    {
        if (ids is { Length: 0 }) return [];
        var employees = await db.QueryAsync<Employee>(@"SELECT Id,ClientId,EmployeeCode,FirstName,LastName,IsActive,WorkLocationId
FROM employees WHERE ClientId=@ClientId" + (ids is null ? "" : " AND Id IN @Ids") + " ORDER BY FirstName,LastName,Id",
            new { ClientId = clientId, Ids = ids });
        var scoped = await RecruitmentAccessScope.FilterWorkLocationsAsync(db, user, employees, employee => employee.ClientId, employee => employee.WorkLocationId);
        await EmployeeRepository.ApplyEmploymentStatusAsync(db, scoped);
        return scoped.Where(employee => employee.EmploymentStatus is "Active" or "Resigned" or "Exit scheduled").ToList();
    }
}
