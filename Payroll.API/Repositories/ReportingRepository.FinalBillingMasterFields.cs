using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    // A populated normalized record is authoritative, including values deliberately cleared.
    // Older employees may have only the JSON representation of their personal details.
    private static string PersonalField(string column, params string[] legacyKeys)
    {
        var fallbacks = legacyKeys.Select(key => $"NULLIF(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.{key}')),'null'),'')");
        return $"CASE WHEN personal.EmployeeId IS NOT NULL THEN personal.{column} ELSE COALESCE({string.Join(", ", fallbacks)}, NULL) END";
    }

    private static readonly Dictionary<string, string> FinalMasterFields = new(StringComparer.OrdinalIgnoreCase)
    {
        ["Employee ID"] = "CAST(e.Id AS CHAR)",
        ["First Name"] = "e.FirstName",
        ["Last Name"] = "e.LastName",
        ["Gender"] = "e.Gender",
        ["Date of Birth"] = PersonalField("DateOfBirth", "dob", "dateOfBirth", "DateOfBirth"),
        ["Mobile"] = PersonalField("Mobile", "mobile", "Mobile"),
        ["Work Email"] = "e.WorkEmail",
        ["PAN"] = PersonalField("PanNumber", "pan", "panNumber", "PanNumber"),
        ["Aadhaar"] = PersonalField("AadhaarNumber", "aadhaar", "aadhaarNumber", "AadhaarNumber"),
        ["Address"] = PersonalField("Address", "address", "Address"),
        ["Correspondence Address"] = PersonalField("CorrespondenceAddress", "correspondenceAddress", "CorrespondenceAddress"),
        ["Permanent Address"] = PersonalField("PermanentAddress", "permanentAddress", "PermanentAddress"),
        ["City"] = PersonalField("City", "city"),
        ["District"] = PersonalField("District", "district"),
        ["State"] = PersonalField("State", "state"),
        ["Client Name"] = "c.Name",
        ["Client Code"] = "c.Code",
        ["Designation"] = "e.Designation",
        ["Grade"] = "e.Grade",
        ["Employee Type"] = "NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.employmentType')),'null')",
        ["Employee Category"] = "NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.skillCategory')),'null')",
        ["Reporting Manager"] = "COALESCE(NULLIF(TRIM(managerUser.DisplayName),''), NULLIF(TRIM(managerUser.Email),''), NULLIF(TRIM(CONCAT_WS(' ',manager.FirstName,manager.LastName)),''))",
        ["Reporting Manager Email"] = "COALESCE(NULLIF(TRIM(managerUser.Email),''),manager.WorkEmail)",
        ["Date of Joining"] = "e.DateOfJoining",
        ["Employment Status"] = "e.IsActive",
        ["Last Working Date"] = "e.IsActive",
        ["ESS Access"] = "IF(e.PortalAccess, 'Enabled','Disabled')",
        ["Salary Template"] = "e.SalaryStructureId",
        ["Annual CTC"] = "e.AnnualCtc",
        ["Payment Mode"] = """
            CASE WHEN payment.EmployeeId IS NOT NULL THEN payment.PaymentMode ELSE COALESCE(
                (SELECT b.PaymentMode FROM employee_it0009_bank_details b WHERE b.EmployeeId=e.Id AND b.ClientId=e.ClientId
                 AND b.Status='Active' ORDER BY b.Id DESC LIMIT 1),
                NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PaymentJson,'$.paymentMode')),'null'),
                NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PaymentJson,'$.mode')),'null')) END
            """,
        ["Original Employee Code"] = PersonalField("OriginalEmployeeCode", "originalEmployeeCode"),
        ["Source"] = PersonalField("Source", "source"),
        ["Source Location"] = PersonalField("SourceLocation", "sourceLocation")
    };

    internal static IReadOnlyList<string> FinalMasterFieldNames { get; } = FinalMasterFields.Keys.ToArray();

    internal static async Task<Dictionary<int, Dictionary<string, object?>>> ReadFinalMasterFieldsAsync(
        MySqlConnection db, MySqlTransaction transaction, int clientId, IEnumerable<int> employeeIds, IEnumerable<string>? requestedFields)
    {
        var wanted = (requestedFields ?? []).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var fields = FinalMasterFields.Where(field => wanted.Contains(field.Key)).ToArray();
        if (fields.Length == 0) return [];
        var ids = employeeIds.Distinct().ToArray();
        if (ids.Length == 0) return [];

        // Both expressions and aliases come exclusively from the server catalogue.
        var projection = string.Join(", ", fields.Select(field => $"{field.Value} AS `{field.Key}`"));
        var rows = await db.QueryAsync($"""
            SELECT e.Id, {projection}
            FROM employees e
            JOIN clients c ON c.Id=e.ClientId
            LEFT JOIN employeepersonaldetails personal ON personal.EmployeeId=e.Id
            LEFT JOIN employeepaymentdetails payment ON payment.EmployeeId=e.Id
            LEFT JOIN employees manager ON manager.Id=e.ReportingManagerId AND manager.ClientId=e.ClientId
            LEFT JOIN authusers managerUser ON managerUser.Id=e.ReportingManagerUserId
                AND (managerUser.ClientId=e.ClientId OR (managerUser.ClientId IS NULL AND (managerUser.ClientAccessMode='Legacy'
                    OR EXISTS(SELECT 1 FROM authuser_clients assigned WHERE assigned.UserId=managerUser.Id AND assigned.ClientId=e.ClientId))))
                AND (COALESCE(managerUser.EmployeeId,0)=0 OR EXISTS (
                    SELECT 1 FROM employees person WHERE person.Id=managerUser.EmployeeId AND person.ClientId=e.ClientId))
            WHERE e.ClientId=@ClientId AND e.Id IN @Ids
            """, new { ClientId = clientId, Ids = ids }, transaction);
        var result = new Dictionary<int, Dictionary<string, object?>>();
        var employees = new List<Employee>();
        var salary = wanted.Contains("Salary Template") || wanted.Contains("Annual CTC");
        var lifecycle = wanted.Contains("Employment Status") || wanted.Contains("Last Working Date");
        foreach (IDictionary<string, object?> source in rows)
        {
            var id = Convert.ToInt32(source["Id"]);
            var values = fields.ToDictionary(field => field.Key, field => source[field.Key] is string text &&
                string.IsNullOrWhiteSpace(text) ? null : source[field.Key]);
            result.Add(id, values);
            if (salary || lifecycle) employees.Add(new Employee
            {
                Id = id, ClientId = clientId, SalaryStructureId = values.GetValueOrDefault("Salary Template") as string ?? "",
                AnnualCtc = Convert.ToDecimal(values.GetValueOrDefault("Annual CTC")),
                IsActive = Convert.ToBoolean(values.GetValueOrDefault("Employment Status") ?? values.GetValueOrDefault("Last Working Date"))
            });
        }
        if (salary) await EmployeeRepository.ApplyDirectorySalaryFieldsAsync(db, employees, clientId, transaction, currentOnly: true);
        if (lifecycle) await EmployeeRepository.ApplyEmploymentStatusAsync(db, employees, transaction);
        foreach (var employee in employees)
        {
            var values = result[employee.Id];
            if (wanted.Contains("Salary Template")) values["Salary Template"] = employee.SalaryTemplateName;
            if (wanted.Contains("Annual CTC")) values["Annual CTC"] = employee.AnnualCtc;
            if (wanted.Contains("Employment Status")) values["Employment Status"] = employee.EmploymentStatus;
            if (wanted.Contains("Last Working Date")) values["Last Working Date"] = employee.LastWorkingDate;
        }
        return result;
    }
}
