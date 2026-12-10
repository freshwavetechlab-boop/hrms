using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    internal static async Task AddMasterImportManagersAsync(MySqlConnection db, int clientId, Dictionary<int, Dictionary<string, string>> values)
    {
        var managers = await db.QueryAsync<(int Id, string Name, string Email, string Phone)>($"""
            SELECT emp.Id,
                COALESCE(u.DisplayName, TRIM(CONCAT_WS(' ', person.FirstName, person.LastName)), '') AS Name,
                COALESCE(u.Email, person.WorkEmail, '') AS Email,
                COALESCE(u.Mobile, NULLIF(JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(person.PersonalJson), person.PersonalJson, JSON_OBJECT()),'$.mobile')), 'null'), '') AS Phone
            FROM employees emp
            LEFT JOIN authusers u ON u.Id=emp.ReportingManagerUserId AND {ManagerInScopeSql}
            LEFT JOIN employees person ON COALESCE(emp.ReportingManagerUserId,0)=0
                AND person.ClientId=emp.ClientId AND person.Id=emp.ReportingManagerId
            WHERE emp.ClientId=@ClientId AND {EmployeeEmploymentRules.EligibleOn("emp", "@today")}
            """, new { clientId, today = EmployeeEmploymentRules.Today });
        foreach (var manager in managers)
        {
            if (!values.TryGetValue(manager.Id, out var row)) values[manager.Id] = row = new();
            row["ReportingManagerName"] = manager.Name;
            row["ReportingManagerEmail"] = manager.Email;
            row["ReportingManagerPhone"] = manager.Phone;
        }
    }
}
