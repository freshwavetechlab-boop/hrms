using System.Data;
using System.Security.Cryptography;
using System.Text;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed record ClientCleanupCount(string Table, long Count, string[]? Requires = null);
public sealed record ClientCleanupPreview(int ClientId, string ClientName, string ClientCode,
    IReadOnlyList<ClientCleanupCount> Records, IReadOnlyList<ClientCleanupCount> ReviewRequired, string Version);
public sealed record ClientCleanupRequest(int ClientId, string Version, bool DeleteClient, string? Table = null);

public partial class OrganizationRepository
{
    // Only tables with reviewed ownership are eligible for removal.
    private static readonly (string Table, string Column, string Scope)[] ClientCleanupTables =
    [
        ("payrunemployeelines", "PayRunId", "run"),
        ("payroll_calculation_traces", "PayRunId", "run"),
        ("payroll_reconciliation_results", "PayRunId", "run"),
        ("payroll_validation_issues", "PayRunId", "run"),
        ("payrun_step_logs", "PayRunId", "run"),
        ("tax_computation_snapshots", "client_id", "client"),
        ("employee_tax_projection_runs", "client_id", "client"),
        ("payroll_reimbursement_queue", "ClientId", "client"),
        ("payrolladjustments", "ClientId", "client"),
        ("payrunemployees", "ClientId", "client"),
        ("payruns", "ClientId", "client"),
        ("employee_payroll_location_allocations", "client_id", "client"),
        ("employee_payroll_location_assignments", "client_id", "client"),
        ("attendance_shift_assignments", "client_id", "client"),
        ("attendance_group_employees", "employee_id", "employee"),
        ("attendance_geo_fence_rule_employees", "employee_id", "employee"),
        ("attendance_batch_job_rows", "job_id", "attendance-job"),
        ("attendance_batch_jobs", "client_id", "client"),
        ("employee_attendance_punches", "client_id", "client"),
        ("employee_daily_attendance", "client_id", "client"),
        ("employee_monthly_attendance", "client_id", "client"),
        ("employee_leave_ledger", "ClientId", "client"),
        ("employee_leave_balances", "employee_id", "employee"),
        ("essleaverequests", "ClientId", "client"),
        ("employee_payroll_tax_hra_periods", "tax_input_id", "tax-input"),
        ("employee_payroll_tax_inputs", "client_id", "client"),
        ("employee_tax_regime_selections", "client_id", "client"),
        ("employee_profile_photos", "EmployeeId", "employee"),
        ("employee_salary_template_policies", "ClientId", "client"),
        ("employee_infotype_records", "ClientId", "client"),
        ("employee_it0000_actions", "ClientId", "client"),
        ("employee_it0001_org_assignment", "ClientId", "client"),
        ("employee_it0002_personal_data", "ClientId", "client"),
        ("employee_it0006_addresses", "ClientId", "client"),
        ("employee_it0008_basic_pay", "ClientId", "client"),
        ("employee_it0009_bank_details", "ClientId", "client"),
        ("employee_audit_trail", "EmployeeId", "employee"),
        ("employee_import_jobs", "ClientId", "client"),
        ("ess_profile_update_audit", "ClientId", "client"),
        ("employeesalarycomponents", "EmployeeId", "employee"),
        ("employeepersonaldetails", "EmployeeId", "employee"),
        ("employeepaymentdetails", "EmployeeId", "employee"),
        ("employees", "ClientId", "client"),
        ("notification_incoming_mail_attachments", "IncomingMailId", "incoming-mail"),
        ("communication_mailbox_links", "SourceId", "incoming-link"),
        ("communication_mailbox_contexts", "ClientId", "client"),
        ("notification_incoming_mail", "ClientId", "client"),
        ("attachment_audit_logs", "client_id", "client"),
        ("ess_client_settings", "ClientId", "client"),
        ("travel_expense_client_settings", "ClientId", "client"),
        ("clientpayschedules", "ClientId", "client"),
        ("worklocations", "ClientId", "client")
    ];

    private sealed record ClientCleanupColumn(string TableName, string ColumnName, string Engine);
    private sealed record ClientCleanupReference(string TableName, string ColumnName, string ReferencedTableName, string ReferencedColumnName, string ConstraintName);
    private sealed record ClientCleanupQuery(string Table, string Predicate);
    private sealed class ClientCleanupTotal
    {
        public int QueryIndex { get; set; }
        public long Count { get; set; }
    }

    public async Task<ClientCleanupPreview?> PreviewClientCleanupAsync(int clientId)
    {
        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true);
        var client = await db.QuerySingleOrDefaultAsync<Client>("SELECT Id,Name,Code FROM clients WHERE Id=@clientId", new { clientId }, tx);
        return client is null ? null : (await ReadClientCleanupAsync(db, tx, client)).Preview;
    }

    public async Task<bool> ApplyClientCleanupAsync(int clientId, ClientCleanupRequest request)
    {
        if (clientId <= 0 || request.ClientId != clientId || (request.DeleteClient ? request.Table is not null : string.IsNullOrWhiteSpace(request.Table)))
            throw new InvalidOperationException("Confirm one record group or the empty client from the current review.");
        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.Serializable);
        var client = await db.QuerySingleOrDefaultAsync<Client>("SELECT Id,Name,Code FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
        if (client is null) return false;

        var (preview, statements) = await ReadClientCleanupAsync(db, tx, client);
        if (request.Version != preview.Version) throw new InvalidOperationException("Linked records changed. Refresh the cleanup review before continuing.");
        if (preview.ReviewRequired.Count > 0) throw new InvalidOperationException("Resolve the records marked for review before removing this client's data.");
        if (request.DeleteClient && preview.Records.Count > 0) throw new InvalidOperationException("Clear the linked records before deleting the client.");

        if (request.DeleteClient)
            await db.ExecuteAsync("DELETE FROM clients WHERE Id=@clientId", new { clientId }, tx);
        else
        {
            var statement = statements.SingleOrDefault(row => row.Table == request.Table)
                ?? throw new InvalidOperationException("This record group is not in the current review.");
            var group = preview.Records.Single(row => row.Table == statement.Table);
            if (group.Requires is { Length: > 0 })
                throw new InvalidOperationException($"Delete {string.Join(", ", group.Requires)} first.");
            var deleted = await db.ExecuteAsync($"DELETE FROM {CleanupIdentifier(statement.Table)} WHERE {statement.Predicate}", new { clientId }, tx);
            var remaining = (await ReadClientCleanupAsync(db, tx, client)).Preview;
            if (deleted != group.Count || remaining.ReviewRequired.Count > 0 ||
                !remaining.Records.Select(r => (r.Table, r.Count)).SequenceEqual(
                    preview.Records.Where(r => r.Table != group.Table).Select(r => (r.Table, r.Count))))
                throw new InvalidOperationException("Other linked records would change. The deletion was rolled back.");
        }
        await tx.CommitAsync();
        return true;
    }

    private static async Task<(ClientCleanupPreview Preview, ClientCleanupQuery[] Statements)> ReadClientCleanupAsync(
        MySqlConnection db, MySqlTransaction tx, Client client)
    {
        var clientId = client.Id;
        var columns = (await db.QueryAsync<ClientCleanupColumn>("""
            SELECT c.TABLE_NAME TableName,c.COLUMN_NAME ColumnName,t.ENGINE Engine
            FROM information_schema.COLUMNS c JOIN information_schema.TABLES t
            ON t.TABLE_SCHEMA=c.TABLE_SCHEMA AND t.TABLE_NAME=c.TABLE_NAME
            WHERE c.TABLE_SCHEMA=DATABASE() AND t.TABLE_TYPE='BASE TABLE'
            """, transaction: tx)).ToLookup(row => row.TableName, StringComparer.OrdinalIgnoreCase);
        var allowed = ClientCleanupTables.Where(row => columns[row.Table].Any(column =>
                column.ColumnName.Equals(row.Column, StringComparison.OrdinalIgnoreCase) && column.Engine.Equals("InnoDB", StringComparison.OrdinalIgnoreCase))
                && ScopeExists(row.Scope))
            .ToDictionary(row => row.Table, row => new ClientCleanupQuery(row.Table, ClientCleanupPredicate(row.Column, row.Scope)), StringComparer.OrdinalIgnoreCase);
        var tracked = allowed.Values.Append(new ClientCleanupQuery("clients", "Id=@clientId"))
            .ToDictionary(row => row.Table, StringComparer.OrdinalIgnoreCase);

        var blockers = new List<ClientCleanupQuery>();
        // The ownership predicates also describe links that have no database foreign key.
        // A parent must stay visible until all its children have been reviewed and removed.
        var links = new List<(string Parent, string Child, string Predicate)>();
        foreach (var row in ClientCleanupTables)
            if (allowed.TryGetValue(row.Table, out var child) && ParentTable(row.Scope) is { } parent)
                links.Add((parent, row.Table, child.Predicate));
        foreach (var table in columns)
        {
            var scopes = table.Select(column => (column.ColumnName, Scope: CleanupColumnScope(column.ColumnName)))
                .Where(column => column.Scope is not null && ScopeExists(column.Scope)).ToArray();
            if (scopes.Length == 0) continue;
            var matches = string.Join(" OR ", scopes.Select(column => ClientCleanupPredicate(column.ColumnName, column.Scope!)));
            var outside = allowed.TryGetValue(table.Key, out var listed) ? $" AND NOT COALESCE(({listed.Predicate}), FALSE)" : "";
            blockers.Add(new(table.Key, $"({matches}){outside}"));
            if (listed is not null)
                foreach (var column in scopes)
                    if (ParentTable(column.Scope!) is { } parent)
                        links.Add((parent, listed.Table, ClientCleanupPredicate(column.ColumnName, column.Scope!)));
        }

        var references = (await db.QueryAsync<ClientCleanupReference>("""
            SELECT TABLE_NAME TableName,COLUMN_NAME ColumnName,REFERENCED_TABLE_NAME ReferencedTableName,
                   REFERENCED_COLUMN_NAME ReferencedColumnName,CONSTRAINT_NAME ConstraintName
            FROM information_schema.KEY_COLUMN_USAGE
            WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_SCHEMA=DATABASE()
            """, transaction: tx)).GroupBy(row => (row.TableName, row.ReferencedTableName, row.ConstraintName));
        foreach (var link in references)
        {
            if (!tracked.TryGetValue(link.Key.ReferencedTableName, out var parent)) continue;
            var relation = string.Join(" AND ", link.Select(row => $"parent.{CleanupIdentifier(row.ReferencedColumnName)}={CleanupIdentifier(link.Key.TableName)}.{CleanupIdentifier(row.ColumnName)}"));
            var outside = allowed.TryGetValue(link.Key.TableName, out var child) ? $" AND NOT COALESCE(({child.Predicate}), FALSE)" : "";
            var match = $"EXISTS(SELECT 1 FROM {CleanupIdentifier(parent.Table)} parent WHERE {relation} AND ({parent.Predicate}))";
            blockers.Add(new(link.Key.TableName, match + outside));
            if (child is not null) links.Add((parent.Table, child.Table, match));
        }
        if (columns.Contains("payruns"))
            blockers.Add(new("payruns", "ClientId=@clientId AND Status IN ('Queued','Processing','AwaitingProcessing')"));

        var records = await Counts(allowed.Values);
        var tablesWithRecords = records.Select(row => row.Table).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var dependencies = links.Distinct().Where(link => link.Parent != link.Child
            && tablesWithRecords.Contains(link.Parent) && tablesWithRecords.Contains(link.Child)).ToArray();
        if (dependencies.Length > 0)
        {
            var sql = string.Join(" UNION ALL ", dependencies.Select((link, i) =>
                $"SELECT {i} WHERE EXISTS(SELECT 1 FROM {CleanupIdentifier(link.Child)} WHERE ({allowed[link.Child].Predicate}) AND ({link.Predicate}))"));
            var required = (await db.QueryAsync<int>(sql, new { clientId }, tx))
                .Select(i => dependencies[i]).ToLookup(link => link.Parent, link => link.Child, StringComparer.OrdinalIgnoreCase);
            records = records.Select(row => row with { Requires = required[row.Table].Distinct().Order(StringComparer.Ordinal).ToArray() }).ToArray();
        }
        var reviewRequired = await Counts(blockers.GroupBy(row => row.Table, StringComparer.OrdinalIgnoreCase)
            .Select(rows => new ClientCleanupQuery(rows.Key, string.Join(" OR ", rows.Select(row => $"({row.Predicate})")))));
        var versionData = System.Text.Json.JsonSerializer.Serialize(new { client.Id, client.Code, client.Name, records, reviewRequired });
        var version = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(versionData)));
        return (new(client.Id, client.Name, client.Code, records, reviewRequired, version),
            allowed.Values.Where(row => tablesWithRecords.Contains(row.Table)).ToArray());

        bool ScopeExists(string scope) => ParentTable(scope) is not { } parent || columns.Contains(parent);
        static string? ParentTable(string scope) => scope switch
        {
            "employee" => "employees",
            "run" => "payruns",
            "payrun-employee" => "payrunemployees",
            "location" => "worklocations",
            "attendance-job" => "attendance_batch_jobs",
            "tax-input" => "employee_payroll_tax_inputs",
            "incoming-mail" or "incoming-link" => "notification_incoming_mail",
            _ => null
        };

        async Task<ClientCleanupCount[]> Counts(IEnumerable<ClientCleanupQuery> queries)
        {
            var rows = queries.ToArray();
            if (rows.Length == 0) return [];
            var sql = string.Join(" UNION ALL ", rows.Select((row, index) =>
                FormattableString.Invariant($"SELECT {index} QueryIndex,COUNT(*) `Count` FROM {CleanupIdentifier(row.Table)} WHERE {row.Predicate} HAVING COUNT(*)>0")));
            return (await db.QueryAsync<ClientCleanupTotal>(sql, new { clientId }, tx))
                .Select(row => new ClientCleanupCount(rows[row.QueryIndex].Table, row.Count)).OrderBy(row => row.Table, StringComparer.Ordinal).ToArray();
        }
    }

    private static string? CleanupColumnScope(string column) => column.Replace("_", "").ToLowerInvariant() switch
    {
        "clientid" => "client", "employeeid" => "employee", "payrunid" or "payrollrunid" => "run",
        "payrunemployeeid" => "payrun-employee", "worklocationid" => "location", _ => null
    };

    private static string CleanupIdentifier(string value) => $"`{value.Replace("`", "``")}`";

    private static string ClientCleanupPredicate(string column, string scope)
    {
        var field = CleanupIdentifier(column);
        return scope switch
        {
            "client" => $"{field}=@clientId",
            "employee" => $"{field} IN (SELECT Id FROM employees WHERE ClientId=@clientId)",
            "run" => $"{field} IN (SELECT Id FROM payruns WHERE ClientId=@clientId)",
            "payrun-employee" => $"{field} IN (SELECT Id FROM payrunemployees WHERE ClientId=@clientId)",
            "location" => $"{field} IN (SELECT Id FROM worklocations WHERE ClientId=@clientId)",
            "attendance-job" => $"{field} IN (SELECT job_id FROM attendance_batch_jobs WHERE client_id=@clientId)",
            "tax-input" => $"{field} IN (SELECT id FROM employee_payroll_tax_inputs WHERE client_id=@clientId)",
            "incoming-mail" => $"{field} IN (SELECT Id FROM notification_incoming_mail WHERE ClientId=@clientId)",
            "incoming-link" => $"SourceKind='Incoming' AND {field} IN (SELECT Id FROM notification_incoming_mail WHERE ClientId=@clientId)",
            _ => throw new InvalidOperationException("Unknown client ownership relation.")
        };
    }
}
