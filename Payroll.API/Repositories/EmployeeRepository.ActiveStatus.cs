using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    public async Task<bool> SetActiveStatusAsync(int employeeId, int clientId, bool isActive, string actor)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
        var employee = await db.QuerySingleOrDefaultAsync<Employee>(@"SELECT Id,ClientId,EmployeeCode,DateOfJoining,IsActive
FROM employees WHERE Id=@employeeId AND ClientId=@clientId FOR UPDATE", new { employeeId, clientId }, tx);
        if (employee is null) return false;
        await ApplyEmploymentStatusAsync(db, [employee], tx);
        if (employee.LastWorkingDate is not null)
            throw new InvalidOperationException("This employee has a recorded exit. Use the employment action history to manage an exit or rehire.");
        if (employee.IsActive != isActive)
        {
            var before = new Employee { DateOfJoining = employee.DateOfJoining, IsActive = employee.IsActive };
            employee.IsActive = isActive;
            await db.ExecuteAsync("UPDATE employees SET IsActive=@isActive WHERE Id=@employeeId AND ClientId=@clientId",
                new { isActive, employeeId, clientId }, tx);
            await WriteCurrentInfotypesAsync(db, employee, isActive ? "Set Active" : "Set Inactive", EmployeeEmploymentRules.Today,
                "Employee Master status change", actor, before, ["0000"], tx);
        }
        await tx.CommitAsync();
        return true;
    }
}
