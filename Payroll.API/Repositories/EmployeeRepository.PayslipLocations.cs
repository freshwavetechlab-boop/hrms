using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    // The calling transaction locks the client, draft, active site and employee before changing the assignment.
    internal static async Task UpdatePayslipWorkLocationAsync(MySqlConnection db, MySqlTransaction tx,
        Employee before, int workLocationId, int runId, string actor)
    {
        if (!before.IsActive)
            throw new InvalidOperationException($"{before.EmployeeCode} is inactive. Review the employee in Employee Master.");
        var after = CloneEmployee(before);
        after.WorkLocationId = workLocationId;
        if (await db.ExecuteAsync("""
            UPDATE employees SET WorkLocationId=@workLocationId
            WHERE Id=@Id AND ClientId=@ClientId AND IsActive=TRUE AND WorkLocationId=@expected
            """, new { workLocationId, before.Id, before.ClientId, expected = before.WorkLocationId }, tx) != 1)
            throw new InvalidOperationException("The Employee Master location changed. Reload and review the selection.");
        await WriteCurrentInfotypesAsync(db, after, "Master Update", EmployeeEmploymentRules.Today,
            $"Monthly reference location for draft payroll #{runId}", actor, before, ["0001"], tx);
        await SyncAttendancePolicyMappingsAsync(db, after, before, tx);
    }
}
