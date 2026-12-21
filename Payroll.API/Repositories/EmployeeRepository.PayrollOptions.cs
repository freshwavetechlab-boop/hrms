using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    // Project the current CTC for payroll without returning salary components,
    // personal details or bank history from the reference endpoint.
    private async Task<List<Employee>> GetReferenceEmployeesAsync(int? clientId, bool includeCtc)
    {
        await using var db = Connection();
        await db.OpenAsync();
        var columns = includeCtc ? "Id,ClientId,EmployeeCode,FirstName,LastName,Department,AnnualCtc,IsActive"
            : "Id,ClientId,Department,Designation,WorkLocationId,IsActive";
        var where = clientId.HasValue ? " WHERE ClientId=@ClientId" : "";
        var rows = (await db.QueryAsync<Employee>($"SELECT {columns} FROM employees{where} ORDER BY FirstName, LastName", new { ClientId = clientId })).AsList();
        await ApplyEmploymentStatusAsync(db, rows);
        if (includeCtc && rows.Count > 0)
        {
            var ctc = await ReadCurrentPayrollCtcAsync(db, null, clientId, rows);
            foreach (var row in rows) row.AnnualCtc = ctc[row.Id];
        }
        return rows;
    }

    internal static async Task<Dictionary<int, decimal>> ReadCurrentPayrollCtcAsync(MySqlConnection db, MySqlTransaction? tx,
        int? clientId, IReadOnlyCollection<Employee> employees)
    {
        if (employees.Count == 0) return [];
        var ids = employees.Select(employee => employee.Id).ToArray();
        var dated = await CurrentDirectorySalaryAsync(db, clientId, tx: tx, employeeIds: ids);
        var recurring = await ReadRecurringSalaryAsync(db, tx, clientId, ids);
        return employees.ToDictionary(employee => employee.Id, employee =>
            dated.GetValueOrDefault(employee.Id) is { ActionType: ProfileAction } profile ? profile.AnnualCtc :
            recurring.GetValueOrDefault(employee.Id)?.AnnualCtc ??
            (dated.GetValueOrDefault(employee.Id) is { IsBulkSalaryInput: true } salary ? salary.AnnualCtc : employee.AnnualCtc));
    }

    public async Task<IEnumerable<Employee>> GetPayrollOptionsAsync(int? clientId = null) =>
        (await GetReferenceEmployeesAsync(clientId, true)).Select(employee => new Employee
        {
            Id=employee.Id,ClientId=employee.ClientId,EmployeeCode=employee.EmployeeCode,
            FirstName=employee.FirstName,LastName=employee.LastName,Department=employee.Department,
            AnnualCtc=employee.AnnualCtc,IsActive=employee.IsActive
        }).ToList();

    public sealed record SettingsEmployeeReference(int Id, int ClientId, string Department, string Designation, int WorkLocationId, bool IsActive);

    public async Task<IEnumerable<SettingsEmployeeReference>> GetSettingsReferencesAsync(int? clientId) =>
        (await GetReferenceEmployeesAsync(clientId, false)).Select(employee =>
            new SettingsEmployeeReference(employee.Id, employee.ClientId, employee.Department, employee.Designation, employee.WorkLocationId, employee.IsActive));
}
