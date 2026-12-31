using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    public async Task<bool> SetActiveStatusAsync(int employeeId, int clientId, bool isActive, string actor, string? changeReason = null)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
        var found = await WriteActiveStatusAsync(db, tx, employeeId, clientId, isActive, actor, changeReason);
        await tx.CommitAsync();
        return found;
    }

    internal static void ValidateActiveStatusChange(Employee current, bool isActive, bool? expectedActive)
    {
        if (current.LastWorkingDate is not null)
            throw new InvalidOperationException("This employee has a recorded exit. Use the employment action history to manage an exit or rehire.");
        if (expectedActive.HasValue && (current.IsActive != expectedActive.Value || isActive == expectedActive.Value))
            throw new InvalidOperationException("The employee status changed. Reopen the employee before saving.");
    }

    private static async Task<bool> WriteActiveStatusAsync(MySqlConnection db, MySqlTransaction tx,
        int employeeId, int clientId, bool isActive, string actor, string? changeReason, bool? expectedActive = null)
    {
        var employee = await db.QuerySingleOrDefaultAsync<Employee>(@"SELECT Id,ClientId,EmployeeCode,DateOfJoining,IsActive
FROM employees WHERE Id=@employeeId AND ClientId=@clientId FOR UPDATE", new { employeeId, clientId }, tx);
        if (employee is null) return false;
        await ApplyEmploymentStatusAsync(db, [employee], tx);
        ValidateActiveStatusChange(employee, isActive, expectedActive);
        if (employee.IsActive != isActive)
        {
            var reason = string.IsNullOrWhiteSpace(changeReason) ? "Employee Master status change" : changeReason.Trim();
            if (reason.Length > 500) throw new InvalidOperationException("Enter a change reason of up to 500 characters.");
            var before = new Employee { DateOfJoining = employee.DateOfJoining, IsActive = employee.IsActive };
            employee.IsActive = isActive;
            await db.ExecuteAsync("UPDATE employees SET IsActive=@isActive WHERE Id=@employeeId AND ClientId=@clientId",
                new { isActive, employeeId, clientId }, tx);
            await WriteCurrentInfotypesAsync(db, employee, isActive ? "Set Active" : "Set Inactive", EmployeeEmploymentRules.Today,
                reason, actor, before, ["0000"], tx);
            if (isActive) await RestoreAttendancePolicyAsync(db, tx, employee);
        }
        return true;
    }

    // Old saves sometimes dropped inactive people. Never replace an existing choice,
    // infer a reviewed Excel roster from its "All" labels, or choose between policies.
    internal static int? ReturningEmployeePolicy(Employee employee, IReadOnlyCollection<ExcelPayrollPolicyCohort> imports,
        IReadOnlyCollection<(int GroupId, bool CoversAll)> policies)
    {
        var reviewed = SelectedExcelPayrollPolicyGroups(employee, imports).ToHashSet();
        var candidates = policies.Where(p => reviewed.Contains(p.GroupId)).ToArray();
        if (candidates.Length != 0) return candidates.Length == 1 ? candidates[0].GroupId : null;
        if (!employee.IsActive || policies.Count != 1) return null;
        var policy = policies.Single();
        return policy.CoversAll && !imports.Any(c => c.ClientId == employee.ClientId && c.GroupId == policy.GroupId)
            ? policy.GroupId : null;
    }

    private static async Task RestoreAttendancePolicyAsync(MySqlConnection db, MySqlTransaction? tx, Employee employee)
    {
        var args = new { employee.Id, employee.ClientId };
        if (await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM attendance_group_employees m
JOIN attendance_groups g ON g.id=m.attendance_group_id
WHERE m.employee_id=@Id AND g.client_id=@ClientId AND g.is_active=TRUE)", args, tx)) return;

        // Legacy client-wide policies have no saved Select all flag. Require one
        // unrestricted policy covering every other active employee, with at least one peer.
        var policies = (await db.QueryAsync<(int GroupId, bool CoversAll)>(@"SELECT g.id,
 (g.work_location_id=0 AND g.department IN ('','All') AND g.designation IN ('','All')
  AND EXISTS(SELECT 1 FROM employees e WHERE e.ClientId=@ClientId AND e.IsActive=TRUE AND e.Id<>@Id)
  AND NOT EXISTS(SELECT 1 FROM employees e WHERE e.ClientId=@ClientId AND e.IsActive=TRUE AND e.Id<>@Id
    AND NOT EXISTS(SELECT 1 FROM attendance_group_employees m WHERE m.attendance_group_id=g.id AND m.employee_id=e.Id)))
FROM attendance_groups g WHERE g.client_id=@ClientId AND g.is_active=TRUE", args, tx)).ToList();
        if (policies.Count == 0) return;
        var imports = await ReadExcelPayrollPolicyCohortsAsync(db, tx, [employee.ClientId]);
        if (ReturningEmployeePolicy(employee, imports, policies) is int groupId)
            await db.ExecuteAsync(@"INSERT INTO attendance_group_employees(attendance_group_id, employee_id)
VALUES (@GroupId, @Id)", new { GroupId = groupId, employee.Id }, tx);
    }
}
