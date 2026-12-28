using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private sealed record EmployeeDependencySpec(string Key, string Label, string Table, string Column, string Route, string Filter = "");
    private sealed class EmployeeDependencyCount
    {
        public int EmployeeId { get; set; }
        public int SourceIndex { get; set; }
        public string Key { get; set; } = "";
        public int Count { get; set; }
    }
    private sealed class EmployeeDependencyColumn
    {
        public string TableName { get; set; } = "";
        public string ColumnName { get; set; } = "";
        public string? Engine { get; set; }
    }
    private sealed record EmployeeOwnedTable(string Table, string Column = "EmployeeId");
    // Copies of the employee's own master data can be removed with that master.
    private static readonly EmployeeOwnedTable[] EmployeeOwnedDeleteTables =
    [
        new("employee_profile_photos"), new("employeesalarycomponents"), new("employeepersonaldetails"),
        new("employeepaymentdetails"), new("employee_salary_template_policies"), new("employee_infotype_records"),
        new("employee_it0000_actions"), new("employee_it0001_org_assignment"), new("employee_it0002_personal_data"),
        new("employee_it0006_addresses"), new("employee_it0008_basic_pay"), new("employee_it0009_bank_details"),
        new("employee_tax_regime_selections", "employee_id"), new("employee_audit_trail"),
        new("ess_profile_update_audit"), new("auth_ess_activation_challenges")
    ];
    private sealed class EmployeeLinkRouteContext
    {
        public int? ClientId { get; set; }
        public int? PayRunId { get; set; }
        public string? Month { get; set; }
        public string? FromDate { get; set; }
        public string? ToDate { get; set; }
        public string? FinancialYear { get; set; }
    }

    private static readonly EmployeeDependencySpec[] EmployeeDependencySources =
    [
            new("reporting", "reporting employee", "employees", "ReportingManagerId", "/employees/org-structure"),
            new("offers", "released offer employee link", "recruitment_document_roster", "EmployeeId", "/recruitment/offers-and-pre-onboarding"),
            new("manager-users", "reporting manager user mapping", "employees", "ReportingManagerUserId", "/employees/org-structure"),
            new("logins", "login user", "authusers", "EmployeeId", "/security/users"),
            new("profile-documents", "profile document", "entity_attachments", "entity_id", "/employees/master", "AND entity_type='EMPLOYEE' AND is_deleted=FALSE"),
            new("payroll", "pay run row", "payrunemployees", "EmployeeId", "/reports/payroll-reports?report=employee-payroll-history"),
            new("adjustments", "payroll adjustment", "payrolladjustments", "EmployeeId", "/payroll/adjustments"),
            new("attendance-policy", "attendance group mapping", "attendance_group_employees", "employee_id", "/settings/leave-attendance/attendance-policies"),
            new("geofence", "geo fence mapping", "attendance_geo_fence_rule_employees", "employee_id", "/settings/leave-attendance/geo-fencing"),
            new("monthly-attendance", "monthly attendance row", "employee_monthly_attendance", "employee_id", "/reports/attendance-reports?report=monthly-attendance"),
            new("daily-attendance", "daily attendance row", "employee_daily_attendance", "employee_id", "/reports/attendance-reports?report=daily-attendance"),
            new("punches", "attendance punch", "employee_attendance_punches", "employee_id", "/reports/attendance-reports?report=attendance-punches"),
            new("leave-balances", "leave balance", "employee_leave_balances", "employee_id", "/reports/leave-reports?report=leave-balance"),
            new("leave-requests", "ESS leave request", "essleaverequests", "EmployeeId", "/reports/leave-reports?report=leave-approval-status"),
            new("tax-declarations", "tax declaration", "employee_tax_declaration_headers", "employee_id", "/payroll/tax-profile"),
            new("tax-sections", "tax section declaration", "employee_tax_declarations", "employee_id", "/payroll/tax-profile"),
            new("ess-devices", "ESS device registration", "ess_device_registrations", "employee_id", ""),
            new("tax-computations", "tax computation", "tax_computation_snapshots", "employee_id", "/reports/tax-reports?report=tax-computation-history")
    ];

    private static string EmployeeDeleteIdentifier(string value) => $"`{value.Replace("`", "``")}`";

    private static async Task<(EmployeeDependencySpec[] Available, ILookup<int, EmployeeDependencyCount> Counts, bool HasLinkedUsers, EmployeeOwnedTable[] Owned)>
        ReadEmployeeDependenciesAsync(MySqlConnection db, MySqlTransaction? tx, int[] employeeIds, CancellationToken token = default)
    {
        var definitions = (await db.QueryAsync<EmployeeDependencyColumn>(new CommandDefinition("""
            SELECT c.TABLE_NAME TableName,c.COLUMN_NAME ColumnName,t.ENGINE Engine FROM information_schema.COLUMNS c
            JOIN information_schema.TABLES t ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME
            WHERE c.TABLE_SCHEMA=DATABASE() AND t.TABLE_TYPE='BASE TABLE'
              AND (LOWER(REPLACE(c.COLUMN_NAME,'_','')) IN ('employeeid','clientid') OR c.TABLE_NAME IN @Tables)
            """, new { Tables = EmployeeDependencySources.Select(row => row.Table).Concat(EmployeeOwnedDeleteTables.Select(row => row.Table)).Distinct().ToArray() }, tx, cancellationToken: token))).ToArray();
        string Key(string table, string column) => $"{table}.{column}";
        var columns = definitions.Select(row => Key(row.TableName, row.ColumnName)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var hasLinkedUsers = columns.Contains("authusers.EmployeeId");
        var transactionalColumns = definitions.Where(row => string.Equals(row.Engine, "InnoDB", StringComparison.OrdinalIgnoreCase))
            .Select(row => Key(row.TableName, row.ColumnName)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var owned = EmployeeOwnedDeleteTables.Where(row => transactionalColumns.Contains(Key(row.Table, row.Column))).ToArray();
        var available = EmployeeDependencySources.Select(row =>
            row.Key is "ess-devices" or "tax-sections" && !columns.Contains(Key(row.Table, row.Column))
                ? row with { Column = "EmployeeId" } : row)
            .Where(row => columns.Contains(Key(row.Table, row.Column))
            && (row.Key != "manager-users" || hasLinkedUsers)
            && (row.Key != "profile-documents" || columns.Contains("entity_attachments.entity_type") && columns.Contains("entity_attachments.is_deleted"))).ToList();
        var known = available.Select(row => Key(row.Table, row.Column)).Concat(owned.Select(row => Key(row.Table, row.Column)))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var foreignKeys = await db.QueryAsync<EmployeeDependencyColumn>(new CommandDefinition("""
            SELECT TABLE_NAME TableName,COLUMN_NAME ColumnName,NULL Engine FROM information_schema.KEY_COLUMN_USAGE
            WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_SCHEMA=DATABASE()
              AND LOWER(REFERENCED_TABLE_NAME)='employees' AND LOWER(REFERENCED_COLUMN_NAME)='id'
            """, transaction: tx, cancellationToken: token));
        foreach (var column in definitions.Where(row => row.ColumnName.Replace("_", "").Equals("employeeid", StringComparison.OrdinalIgnoreCase)).Concat(foreignKeys))
        {
            var key = Key(column.TableName, column.ColumnName);
            if (known.Add(key)) available.Add(new(key, $"linked {column.TableName.Replace('_', ' ')} record", column.TableName, column.ColumnName, ""));
        }
        foreach (var row in owned)
        {
            var clientColumn = definitions.FirstOrDefault(column => column.TableName.Equals(row.Table, StringComparison.OrdinalIgnoreCase)
                && column.ColumnName.Replace("_", "").Equals("clientid", StringComparison.OrdinalIgnoreCase));
            if (clientColumn is null) continue;
            var clientKey = EmployeeDeleteIdentifier(clientColumn.ColumnName);
            var employeeKey = EmployeeDeleteIdentifier(row.Column);
            available.Add(new("other-client:" + row.Table, "employee history belonging to another client", row.Table, row.Column, "",
                $"AND {clientKey}>0 AND {clientKey}<>(SELECT e.ClientId FROM employees e WHERE e.Id={EmployeeDeleteIdentifier(row.Table)}.{employeeKey})"));
        }
        var results = available.Count == 0 ? [] : (await db.QueryAsync<EmployeeDependencyCount>(new CommandDefinition(
            string.Join(" UNION ALL ", available.Select((row, index) => row.Key == "manager-users"
                ? $"SELECT u.EmployeeId, {index} SourceIndex, COUNT(*) Count FROM employees e JOIN authusers u ON u.Id=e.ReportingManagerUserId WHERE u.EmployeeId IN @EmployeeIds GROUP BY u.EmployeeId"
                : $"SELECT {EmployeeDeleteIdentifier(row.Column)} EmployeeId,{index} SourceIndex,COUNT(*) Count FROM {EmployeeDeleteIdentifier(row.Table)} WHERE {EmployeeDeleteIdentifier(row.Column)} IN @EmployeeIds {row.Filter} GROUP BY {EmployeeDeleteIdentifier(row.Column)}")),
            new { EmployeeIds = employeeIds }, tx, cancellationToken: token))).ToArray();
        foreach (var row in results) row.Key = available[row.SourceIndex].Key;
        return (available.ToArray(), results.ToLookup(row => row.EmployeeId), hasLinkedUsers, owned);
    }

    private async Task<EmployeeDeletePreview?> ReadManagementPreviewAsync(int id, int? clientId)
    {
        await using var db = Connection(); await db.OpenAsync();
        var employee = await db.QueryFirstOrDefaultAsync<Employee>("SELECT Id,ClientId,EmployeeCode,FirstName,LastName FROM employees WHERE Id=@id AND (@clientId IS NULL OR ClientId=@clientId)", new { id, clientId });
        if (employee is null) return null;
        var (available, dependencyCounts, hasLinkedUsers, _) = await ReadEmployeeDependenciesAsync(db, null, [id]);
        var counts = dependencyCounts[id].ToDictionary(row => row.Key, row => row.Count);
        var linkedUsers = hasLinkedUsers
            ? (await db.QueryAsync<EmployeeLinkedLogin>("SELECT Id,DisplayName,Email,IsActive FROM authusers WHERE EmployeeId=@id ORDER BY IsActive DESC,DisplayName,Id", new { id })).ToList()
            : [];
        // Carry an existing period, not today's default, into destination pages.
        // Optional modules are queried only when this employee has references.
        var contextSql = new Dictionary<string, string>
        {
            ["payroll"] = "SELECT r.ClientId,r.Id PayRunId,r.PayPeriod Month FROM payrunemployees p JOIN payruns r ON r.Id=p.PayRunId WHERE p.EmployeeId=@id ORDER BY r.PayPeriod DESC,r.Id DESC LIMIT 1",
            ["adjustments"] = "SELECT ClientId,PayPeriod Month FROM payrolladjustments WHERE EmployeeId=@id ORDER BY PayPeriod DESC,Id DESC LIMIT 1",
            ["monthly-attendance"] = "SELECT client_id ClientId,MAX(attendance_month) Month FROM employee_monthly_attendance WHERE employee_id=@id GROUP BY client_id ORDER BY Month DESC LIMIT 1",
            ["daily-attendance"] = "SELECT client_id ClientId,DATE_FORMAT(MIN(attendance_date),'%Y-%m-%d') FromDate,DATE_FORMAT(MAX(attendance_date),'%Y-%m-%d') ToDate FROM employee_daily_attendance WHERE employee_id=@id GROUP BY client_id ORDER BY ToDate DESC LIMIT 1",
            ["punches"] = "SELECT client_id ClientId,DATE_FORMAT(MIN(captured_at),'%Y-%m-%d') FromDate,DATE_FORMAT(MAX(captured_at),'%Y-%m-%d') ToDate FROM employee_attendance_punches WHERE employee_id=@id GROUP BY client_id ORDER BY ToDate DESC LIMIT 1",
            ["leave-balances"] = "SELECT lt.client_id ClientId,DATE_FORMAT(MAX(b.balance_date),'%Y-%m') Month FROM employee_leave_balances b JOIN leave_types lt ON lt.id=b.leave_type_id WHERE b.employee_id=@id GROUP BY lt.client_id ORDER BY Month DESC LIMIT 1",
            ["leave-requests"] = "SELECT ClientId,DATE_FORMAT(MIN(FromDate),'%Y-%m-%d') FromDate,DATE_FORMAT(MAX(ToDate),'%Y-%m-%d') ToDate FROM essleaverequests WHERE EmployeeId=@id GROUP BY ClientId ORDER BY ToDate DESC LIMIT 1",
            ["tax-declarations"] = "SELECT client_id ClientId,financial_year FinancialYear FROM employee_tax_declaration_headers WHERE employee_id=@id ORDER BY financial_year DESC,id DESC LIMIT 1",
            ["tax-computations"] = "SELECT client_id ClientId,pay_period Month,financial_year FinancialYear FROM tax_computation_snapshots WHERE employee_id=@id ORDER BY pay_period DESC,id DESC LIMIT 1"
        };
        var contexts = new Dictionary<string, EmployeeLinkRouteContext>();
        var contextKeys = available.Where(row => counts.GetValueOrDefault(row.Key) > 0 && contextSql.ContainsKey(row.Key)).Select(row => row.Key).ToArray();
        if (contextKeys.Length > 0)
        {
            using var grid = await db.QueryMultipleAsync(string.Join(";\n", contextKeys.Select(key => contextSql[key])), new { id });
            foreach (var key in contextKeys)
                if (await grid.ReadFirstOrDefaultAsync<EmployeeLinkRouteContext>() is { } context) contexts[key] = context;
        }
        string Route(EmployeeDependencySpec source)
        {
            if (source.Route.Length == 0) return "";
            var context = contexts.GetValueOrDefault(source.Key);
            var parameters = new Dictionary<string, string>
            {
                ["clientId"] = (context?.ClientId ?? employee.ClientId).ToString(System.Globalization.CultureInfo.InvariantCulture),
                ["employeeId"] = id.ToString(System.Globalization.CultureInfo.InvariantCulture),
                ["source"] = "employee-links", ["employeeLink"] = source.Key
            };
            void Add(string key, string? value) { if (!string.IsNullOrWhiteSpace(value)) parameters[key] = value; }
            Add("month", context?.Month); Add("fromDate", context?.FromDate); Add("toDate", context?.ToDate);
            Add("financialYear", context?.FinancialYear); Add("payRunId", context?.PayRunId?.ToString(System.Globalization.CultureInfo.InvariantCulture));
            if (source.Key == "manager-users") Add("managerUserIds", string.Join(",", linkedUsers.Select(row => row.Id)));
            return source.Route + (source.Route.Contains('?') ? "&" : "?")
                + string.Join("&", parameters.Select(pair => pair.Key + "=" + Uri.EscapeDataString(pair.Value)));
        }
        var dependencies = available.Where(row => counts.GetValueOrDefault(row.Key) > 0)
            .Select(row => new EmployeeLinkedRecord(row.Key, row.Label, counts[row.Key], Route(row))).ToList();
        var links = dependencies.Select(row => EmployeeDependencyLabel(row.Label, row.Count)).ToList();
        return new EmployeeDeletePreview(id, employee.EmployeeCode, EmployeeDeletionName(employee), links, links.Count == 0)
        {
            ClientId = employee.ClientId, LinkedUsers = linkedUsers, Dependencies = dependencies
        };
    }

    private static string EmployeeDependencyLabel(string label, int count) => $"{count} {label}{(count == 1 ? "" : "s")}";

    private static string EmployeeDeletionName(Employee employee)
    {
        var name = $"{employee.FirstName} {employee.LastName}".Trim();
        return name.Length == 0 ? employee.EmployeeCode : name;
    }
}
