using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    internal static bool CanReviewEmployeeLinks(AuthUser actor, int clientId) =>
        CanManageClientRoster(actor, clientId) && SelectedClientAccess.IsUnrestrictedAdministrator(actor)
        && actor.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase);

    private sealed record LinkColumn(string Name, string Engine, string ColumnKey, string Nullable);
    private sealed record LinkForeignKey(string Child, string ChildColumn, string ParentColumn, string ConstraintName);
    private sealed record LinkEdge(string Table, string Column, string ParentColumn, string Label, string Filter = "")
    {
        public string Key => $"{Table}.{Column}.{ParentColumn}";
    }
    private static string CompactLinkName(string name) => name.Replace("_", "").ToLowerInvariant();

    // Some installations have no database FK for these relationships. Keep the
    // document discriminator in the join: entity_id alone is never an owner.
    private static IEnumerable<LinkEdge> LogicalChildren(string table) => table.ToLowerInvariant() switch
    {
        "employee_tax_declaration_headers" => [new("employee_tax_declaration_lines", "header_id", "id", "Tax declaration lines")],
        "employee_tax_declaration_lines" => [new("entity_attachments", "entity_id", "id", "Tax proof attachments",
            "entity_type='TAX_DECLARATION_PROOF' AND {child}.is_deleted=FALSE")],
        "employee_tax_declarations" => [new("employee_tax_declaration_proofs", "declaration_id", "id", "Declaration proofs")],
        "employee_payroll_tax_inputs" => [new("employee_payroll_tax_hra_periods", "tax_input_id", "id", "HRA periods")],
        "payrunemployees" => [new("payrunemployeelines", "PayRunEmployeeId", "Id", "Draft payroll components")],
        "ess_travel_requests" => [
            new("ess_travel_request_legs", "RequestId", "Id", "Journey details"),
            new("ess_travel_request_accommodation", "RequestId", "Id", "Accommodation"),
            new("ess_travel_request_local_travel", "RequestId", "Id", "Local travel"),
            new("ess_travel_advances", "TravelRequestId", "Id", "Travel advances"),
            new("ess_expense_claims", "TravelRequestId", "Id", "Expense claims")],
        "ess_travel_advances" => [new("payrolladjustments", "TravelAdvanceId", "Id", "Travel recovery adjustments")],
        "ess_expense_claims" => [
            new("ess_expense_claim_lines", "ClaimId", "Id", "Expense lines"),
            new("ess_expense_claim_attachments", "ClaimId", "Id", "Receipts"),
            new("payroll_reimbursement_queue", "ExpenseClaimId", "Id", "Reimbursements")],
        "ess_expense_claim_lines" => [
            new("ess_expense_claim_attachments", "LineId", "Id", "Line receipts", "ClaimId={parent}.ClaimId"),
            new("payroll_reimbursement_queue", "ExpenseLineId", "Id", "Line reimbursements", "ExpenseClaimId={parent}.ClaimId")],
        _ => []
    };

    // The client sends opaque lookup keys only. Every identifier, join and
    // predicate is rebuilt from the current schema and employee dependency map.
    private async Task<CleanupPlan> ReviewEmployeeLinksAsync(EmployeeCleanupRequest request, AuthUser actor,
        string? expectedVersion, string ip, string agent, CancellationToken token)
    {
        if (!CanReviewEmployeeLinks(actor, request.ClientId)) throw new UnauthorizedAccessException();
        var ids = request.EmployeeIds;
        if (ids is null || ids.Length is < 1 or > BulkDeleteLimit || ids.Any(id => id <= 0) || ids.Distinct().Count() != ids.Length
            || request.Path is not { Length: <= 24 } path || path.Any(string.IsNullOrWhiteSpace))
            throw new InvalidOperationException("Review one distinct selection of employees and a valid link path.");
        var applying = expectedVersion is not null;
        await using var db = Connection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(applying ? IsolationLevel.Serializable : IsolationLevel.RepeatableRead,
            isReadOnly: !applying, token);
        var args = new { request.ClientId, EmployeeIds = ids, UserId = actor.Id };
        CommandDefinition Cmd(string sql, object? parameters = null) =>
            new(sql, parameters ?? args, tx, cancellationToken: token);
        var locking = applying ? " FOR UPDATE" : "";
        var employees = (await db.QueryAsync<EmployeeDeleteReviewRow>(Cmd("""
            SELECT Id EmployeeId, EmployeeCode, UpdatedAt FROM employees
            WHERE ClientId=@ClientId AND Id IN @EmployeeIds ORDER BY Id
            """ + locking))).ToArray();
        if (employees.Length != ids.Length) throw new DBConcurrencyException("Employee selection changed. Refresh the review.");
        var (available, counts, _, _) = await ReadEmployeeDependenciesAsync(db, tx, ids, token);
        var scope = new LinkSelection(db, tx, employees, available, actor, ip, agent, applying, token);
        var plan = request.Group == AllEmployeeLinks
            ? await ReviewAllLinksAsync(scope, request, counts, expectedVersion)
            : await ReviewLinkGroupAsync(scope, request, expectedVersion);
        if (applying) await tx.CommitAsync(token);
        return plan;
    }

    private sealed record LinkSelection(MySqlConnection Db, MySqlTransaction Tx, EmployeeDeleteReviewRow[] Employees,
        EmployeeDependencySpec[] Sources, AuthUser Actor, string Ip, string Agent, bool Locking, CancellationToken Token)
    {
        public Dictionary<string, LinkColumn[]> Tables { get; } = new(StringComparer.OrdinalIgnoreCase);
    }

    private static async Task<CleanupPlan> ReviewLinkGroupAsync(LinkSelection selection, EmployeeCleanupRequest request,
        string? expectedVersion, LinkBatch? batch = null)
    {
        var (db, tx, employees, available, actor, ip, agent, lockRows, token) = selection;
        var path = request.Path!;
        if (path.Length > 24) throw new InvalidOperationException("The link path is too deep for bulk cleanup.");
        var preparing = batch is { Executing: false };
        var locking = lockRows ? " FOR UPDATE" : "";
        var args = new { request.ClientId, request.EmployeeIds, UserId = actor.Id };
        CommandDefinition Cmd(string sql, object? parameters = null) =>
            new(sql, parameters ?? args, tx, cancellationToken: token);
        var source = available.SingleOrDefault(row => row.Key == request.Group);
        if (source is null || source.Key.StartsWith("other-client:", StringComparison.Ordinal))
            throw new InvalidOperationException("This history belongs to another client or the mapping has changed. Review it in the owning client.");
        if (source.Key is "logins" or "attendance-policy")
            throw new InvalidOperationException("Use the scoped unlink review to keep the account or attendance policy.");

        var quote = EmployeeDeleteIdentifier;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var tables = selection.Tables;
        async Task<LinkColumn[]> Columns(string table)
        {
            if (!tables.TryGetValue(table, out var cols))
                tables[table] = cols = (await db.QueryAsync<LinkColumn>(Cmd("""
                    SELECT c.COLUMN_NAME Name, COALESCE(t.ENGINE,'') Engine, c.COLUMN_KEY ColumnKey, c.IS_NULLABLE Nullable
                    FROM information_schema.COLUMNS c JOIN information_schema.TABLES t
                      ON c.TABLE_SCHEMA=t.TABLE_SCHEMA AND c.TABLE_NAME=t.TABLE_NAME
                    WHERE c.TABLE_SCHEMA=DATABASE() AND c.TABLE_NAME=@Table AND t.TABLE_TYPE='BASE TABLE'
                    ORDER BY c.ORDINAL_POSITION
                    """, new { Table = table }))).ToArray();
            return cols;
        }
        var reason = "";
        async Task<List<LinkEdge>> Children(string table, LinkColumn[] columns)
        {
            var edges = new List<LinkEdge>();
            foreach (var edge in LogicalChildren(table))
            {
                var cols = await Columns(edge.Table);
                if (cols.Length == 0) continue;
                if (cols.Any(c => c.Name.Equals(edge.Column, StringComparison.OrdinalIgnoreCase)) &&
                    columns.Any(c => c.Name.Equals(edge.ParentColumn, StringComparison.OrdinalIgnoreCase))) edges.Add(edge);
                else reason = "A dependent table has an incompatible schema. Check its ownership before removing records.";
            }
            var links = await db.QueryAsync<LinkForeignKey>(Cmd("""
                SELECT IF(TABLE_SCHEMA=DATABASE(),TABLE_NAME,'') Child, COLUMN_NAME ChildColumn, REFERENCED_COLUMN_NAME ParentColumn, CONSTRAINT_NAME ConstraintName
                FROM information_schema.KEY_COLUMN_USAGE
                WHERE REFERENCED_TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME=@Table
                ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION
                """, new { Table = table }));
            foreach (var fk in links.GroupBy(x => (x.Child, x.ConstraintName)))
            {
                if (fk.Key.Child == "" || fk.Count() != 1) { reason = "A cross-database or composite reference needs separate review."; continue; }
                var f = fk.First();
                var edge = new LinkEdge(f.Child, f.ChildColumn, f.ParentColumn, f.Child.Replace('_', ' '));
                if (!edges.Any(e => e.Key.Equals(edge.Key, StringComparison.OrdinalIgnoreCase))) edges.Add(edge);
            }
            // A non-unique parent key can also select children of a different employee.
            var primary = columns.Where(c => c.ColumnKey == "PRI").ToArray();
            if (edges.RemoveAll(edge => primary.Length != 1 || !primary[0].Name.Equals(edge.ParentColumn, StringComparison.OrdinalIgnoreCase)) > 0)
                reason = "A reference outside the primary key needs separate review.";
            return edges;
        }

        var table = source.Table;
        var column = source.Column;
        var where = "e.ClientId=@ClientId AND e.Id IN @EmployeeIds";
        var from = "employees e";
        var linkTo = "e.Id";
        if (source.Key == "manager-users")
        {
            from += " JOIN authusers u ON u.EmployeeId=e.Id AND u.ClientId=e.ClientId";
            linkTo = "u.Id";
        }
        from += $" JOIN {quote(table)} t0 ON t0.{quote(column)}={linkTo}";
        if (source.Key == "profile-documents") where += " AND t0.entity_type='EMPLOYEE' AND t0.is_deleted=FALSE";
        var alias = "t0";
        var action = source.Key is "reporting" or "manager-users" or "offers" ? "unlink" : "delete";
        var children = new List<EmployeeBlockingGroup>();
        LinkColumn[] fields;
        string? Field(string normalized) => fields.FirstOrDefault(c => CompactLinkName(c.Name) == normalized)?.Name;
        bool Has(string permission) => actor.Permissions.Contains(permission, StringComparer.OrdinalIgnoreCase);
        var restrictions = new List<string>();
        var isPayRow = source.Key == "payroll";
        var runAlias = "";
        for (var depth = 0; ; depth++)
        {
            if (!seen.Add(table)) throw new InvalidOperationException("A circular reference requires unlinking in the owning module.");
            fields = await Columns(table);
            if (fields.Length == 0 || fields.Any(c => c.Engine != "InnoDB"))
                throw new InvalidOperationException("Only transactional employee records can be changed here.");
            var name = table.ToLowerInvariant();
            if (name is "authusers" or "authsessions" or "clients" or "payruns" or "auditlogs" or "attachment_audit_logs"
                || name == "payrunemployees" && (depth != 0 || !isPayRow)
                || name == "employees" && (depth != 0 || action != "unlink")
                || name == "entity_attachments" && !(depth == 0 && source.Key == "profile-documents"
                    || depth > 0 && path[depth - 1] == "entity_attachments.entity_id.id" && seen.Contains("employee_tax_declaration_lines")))
                throw new InvalidOperationException("This is a shared record. Unlink it in its owning module.");
            if ((name.Contains("payroll") || name.Contains("payrun") || name.Contains("tax_") ||
                name is "ess_travel_advances" or "ess_expense_claims") && !Has("payroll.run"))
                throw new InvalidOperationException("Payroll run permission is required for this group.");
            if ((name.StartsWith("ess_device") || name.StartsWith("auth_")) && !Has("security.manage"))
                throw new InvalidOperationException("Security management permission is required for this group.");
            if (name == "entity_attachments") action = "archive";
            if (name == "payrun_step_logs")
            {
                if (depth != 0 || CompactLinkName(column) != "employeeid")
                    throw new InvalidOperationException("Review the employee link from the payroll history group.");
                action = "unlink";
            }
            if (Field("clientid") is { } client)
                restrictions.Add($"{alias}.{quote(client)}=e.ClientId");
            if (Field("employeeid") is { } employee)
                restrictions.Add($"{alias}.{quote(employee)}=e.Id");
            if (depth == 0 && source.Key == "geofence")
                restrictions.Add("EXISTS(SELECT 1 FROM attendance_geo_fence_rules gf WHERE gf.id=t0.geo_fence_rule_id AND gf.client_id=e.ClientId)");
            if (depth == 0 && source.Key == "leave-balances")
                restrictions.Add("EXISTS(SELECT 1 FROM leave_types lt WHERE lt.id=t0.leave_type_id AND lt.client_id=e.ClientId)");
            if (Field("payrollrunid") is { } postedRun)
                restrictions.Add($"{alias}.{quote(postedRun)} IS NULL");
            if (name is "ess_travel_advances" or "ess_expense_claims" or "payroll_reimbursement_queue")
                restrictions.Add($"{alias}.Status NOT IN ('Paid','Settled','Recovered','Processed','Reimbursed')");
            if (Field("payrunid") is { } payRun && name != "payrun_step_logs")
            {
                if (!(await Columns("payruns")).Any(c => c.Name.Equals("Status", StringComparison.OrdinalIgnoreCase)))
                    restrictions.Add($"{alias}.{quote(payRun)} IS NULL");
                else
                {
                    runAlias = $"r{depth}";
                    from += $" LEFT JOIN payruns {runAlias} ON {runAlias}.Id={alias}.{quote(payRun)} AND {runAlias}.ClientId=e.ClientId";
                    restrictions.Add($"({alias}.{quote(payRun)} IS NULL OR {runAlias}.Status='Draft')");
                    if ((await Columns("modulesettings")).Length > 0)
                        restrictions.Add($"NOT EXISTS(SELECT 1 FROM modulesettings m WHERE m.client_id=e.ClientId AND m.ModuleCode IN (CONCAT('pcst.active:',{runAlias}.Id),CONCAT('prfi:run:',{runAlias}.Id)))");
                }
            }
            if (name == "payrun_step_logs")
                restrictions.Add($"EXISTS(SELECT 1 FROM payruns pr WHERE pr.Id={alias}.PayRunId AND pr.ClientId=e.ClientId AND pr.Status IN ('Draft','Superseded'))");
            if (name == "payrunemployees")
            {
                if (Field("paymentstatus") is null || Field("paymentdate") is null || Field("clientid") is null || runAlias == "")
                    reason = "Cannot verify draft payroll and payment status on this installation.";
                else restrictions.Add($"{alias}.PaymentStatus='Pending' AND {alias}.PaymentDate IS NULL AND {runAlias}.Status='Draft'");
            }
            if (name == "payrolladjustments")
            {
                var ready = $"{alias}.PayRunId IS NULL AND {alias}.Status IN ('Approved','Cancelled')";
                // Draft removal releases its applied adjustments. The normal checks run
                // again after that step, before any adjustment can actually be deleted.
                if (preparing && batch!.HasPayroll && runAlias != "")
                    ready = $"(({ready}) OR ({alias}.Status='Applied' AND {runAlias}.Status='Draft' AND EXISTS(SELECT 1 FROM payrunemployees p WHERE p.PayRunId={alias}.PayRunId AND p.EmployeeId=e.Id)))";
                restrictions.Add(ready);
                if (Field("traveladvanceid") is not null && !seen.Contains("ess_travel_advances"))
                    restrictions.Add($"{alias}.TravelAdvanceId IS NULL");
            }
            if (!(preparing && batch!.HasPayroll) && (name == "payrolladjustments" || source.Key is "daily-attendance" or "monthly-attendance" or "punches")
                && (await Columns("payrunemployees")).Length > 0)
                restrictions.Add("NOT EXISTS(SELECT 1 FROM payrunemployees p WHERE p.EmployeeId=e.Id)");

            // A shared reference (e.g. a manager pointer) is detached, never
            // interpreted as ownership of the other employee or business record.
            if (depth == 0 && !EmployeeDependencySources.Any(s => s.Key == source.Key) && CompactLinkName(column) != "employeeid")
                action = "unlink";
            if (action == "unlink" && !fields.Any(c => c.Name.Equals(column, StringComparison.OrdinalIgnoreCase) && c.Nullable == "YES"))
                reason = "This link needs a replacement owner before it can be cleared.";
            var edges = action == "delete" ? await Children(table, fields) : [];
            string JoinChild(LinkEdge edge, string child) =>
                $" JOIN {quote(edge.Table)} {child} ON {child}.{quote(edge.Column)}={alias}.{quote(edge.ParentColumn)}" +
                (edge.Filter.Length == 0 ? "" : $" AND {child}." + edge.Filter.Replace("{child}", child).Replace("{parent}", alias));
            if (depth == path.Length)
            {
                foreach (var edge in edges)
                {
                    var parentScope = restrictions.Count == 0 ? where : where + " AND " + string.Join(" AND ", restrictions);
                    var count = await db.ExecuteScalarAsync<int>(Cmd($"SELECT COUNT(*) FROM {from}{JoinChild(edge, "nextLink")} WHERE {parentScope}"));
                    if (count == 0) continue;
                    if (seen.Contains(edge.Table)) reason = "Resolve a circular reference in the owning module.";
                    else children.Add(new(edge.Key, edge.Label, count));
                }
                break;
            }
            var next = edges.SingleOrDefault(e => e.Key == path[depth]);
            if (next is null || reason.Length != 0) throw new InvalidOperationException("The dependency changed. Open the parent again.");
            if (restrictions.Count > 0) where += " AND " + string.Join(" AND ", restrictions);
            restrictions.Clear();
            var nextAlias = $"t{depth + 1}";
            from += JoinChild(next, nextAlias);
            alias = nextAlias;
            table = next.Table;
            column = next.Column;
        }

        if (!preparing && children.Count != 0 && reason.Length == 0) reason = "Review the linked groups below first. This group refreshes after each change.";
        var scope = restrictions.Count == 0 ? "TRUE" : string.Join(" AND ", restrictions);
        var inScope = $"({scope})";
        var grouping = new Dictionary<int, CleanupRow>();
        var order = fields.Where(c => c.ColumnKey == "PRI").Select(c => $"{alias}.{quote(c.Name)}").ToArray();
        if (order.Length == 0) reason = "This table has no primary key. A stable row selection could not be verified.";
        var periodName = new[] { "financialyear", "payperiod", "attendancemonth", "attendancedate", "balancedate", "createdat" }
            .Select(Field).FirstOrDefault(n => n is not null);
        var period = periodName is null ? "'—'" : $"COALESCE(LEFT(CAST({alias}.{quote(periodName)} AS CHAR),10),'—')";
        var blocked = source.Key switch
        {
            "daily-attendance" or "monthly-attendance" or "punches" => "Resolve linked payroll or check the client",
            "adjustments" => "Resolve payroll or travel advance links first",
            _ when seen.Overlaps(["ess_travel_advances", "ess_expense_claims", "payroll_reimbursement_queue"]) =>
                "Check settlement, travel, payroll and client ownership",
            _ when seen.Contains("payrun_step_logs") => "Only draft or superseded run logs can be unlinked",
            _ when runAlias.Length > 0 => "Only unpaid draft payroll without a shared payslip capture can be changed",
            _ => "Record belongs to another employee or client"
        };
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(JsonSerializer.SerializeToUtf8Bytes(new { employees, table, column, action, fields, reason, children, from, where, scope }));
        var query = $"SELECT e.Id,e.EmployeeCode,IF({inScope},1,0),{period},{alias}.* FROM {from} WHERE {where} ORDER BY e.Id" +
            (order.Length == 0 ? "" : "," + string.Join(",", order)) + locking;
        await using (var reader = await db.ExecuteReaderAsync(Cmd(query)))
        {
            var values = new object[reader.FieldCount];
            var primary = fields.Select((c, i) => c.ColumnKey == "PRI" ? i + 4 : -1).Where(i => i >= 0).ToArray();
            while (await reader.ReadAsync(token))
            {
                reader.GetValues(values);
                hash.AppendData(JsonSerializer.SerializeToUtf8Bytes(values));
                var id = reader.GetInt32(0);
                var valid = reader.GetInt32(2) == 1;
                if (batch is not null && primary.Length > 0)
                {
                    // A row may be reachable through both EmployeeId and a parent FK.
                    // Count it once, and only write identities from the signed snapshot.
                    var identity = JsonSerializer.Serialize(new { table, action, link = action == "unlink" ? column : "",
                        id, key = primary.Select(i => values[i]) });
                    if (preparing && !batch.Records.Add(identity)) continue;
                    if (batch.Executing && (!valid || !batch.Records.Remove(identity)))
                        throw new DBConcurrencyException("A link changed during cleanup. Review the employee selection again.");
                }
                var date = valid ? reader.GetString(3) : "—";
                var row = grouping.GetValueOrDefault(id) ?? new CleanupRow(id, reader.GetString(1), 0, 0, date, date, "");
                grouping[id] = row with
                {
                    Count = row.Count + 1,
                    Removable = row.Removable + (valid && reason.Length == 0 ? 1 : 0),
                    FirstPeriod = string.CompareOrdinal(row.FirstPeriod, date) > 0 ? date : row.FirstPeriod,
                    LastPeriod = string.CompareOrdinal(row.LastPeriod, date) < 0 ? date : row.LastPeriod,
                    Protection = !valid ? blocked : row.Protection
                };
            }
        }
        var plan = new CleanupPlan(grouping.Values.ToArray(), Convert.ToHexString(hash.GetHashAndReset()))
            { Children = children.ToArray(), Action = action, Reason = reason };
        if (expectedVersion is null && batch?.Executing != true) return plan;
        if (expectedVersion is not null && expectedVersion != plan.Version || plan.Removable == 0 || children.Count > 0)
            throw new DBConcurrencyException("Linked records changed. Review the current records again.");

        var eligible = $"{where} AND {inScope}";
        if (action == "archive")
        {
            // Same logical deletion and per-file audit as the document store. Do not purge storage.
            var files = await db.QueryAsync<(long Id, int Client, string Entity, long Owner)>(Cmd(
                $"SELECT {alias}.id,{alias}.client_id,{alias}.entity_type,{alias}.entity_id FROM {from} WHERE {eligible}"));
            foreach (var file in files)
                await AttachmentRepository.WriteAuditAsync(db, tx, file.Id, file.Client, file.Entity, file.Owner,
                    "DELETE", actor.Id, true, "", ip, agent, new { source = "employee-cleanup", storedFilePurged = false });
        }
        var sql = action switch
        {
            "unlink" => $"UPDATE {from} SET {alias}.{quote(column)}=NULL WHERE {eligible}",
            "archive" => $"UPDATE {from} SET {alias}.is_deleted=TRUE,{alias}.is_current=FALSE,{alias}.deleted_by_user_id=@UserId,{alias}.deleted_at_utc=UTC_TIMESTAMP(6) WHERE {eligible}",
            _ => $"DELETE {alias} FROM {from} WHERE {eligible}"
        };
        int affected;
        if (isPayRow && path.Length == 0)
        {
            var rowIds = (await db.QueryAsync<int>(Cmd($"SELECT t0.Id FROM {from} WHERE {eligible}"))).ToArray();
            await PayRunRepository.RemoveEmployeeDraftRowsAsync(db, tx, request.ClientId, rowIds, actor.Id);
            affected = rowIds.Length;
        }
        else affected = await db.ExecuteAsync(Cmd(sql));
        if (affected != plan.Removable) throw new DBConcurrencyException("Record count changed. Refresh the review.");
        await AuthRepository.WriteAuditAsync(db, actor.Id, actor.Email, "employees.bulk-cleanup", "EmployeeLinks", "POST",
            "/api/employees/bulk-delete/cleanup", 200, ip, agent,
            JsonSerializer.Serialize(new { request.ClientId, request.Group, request.Path, table, action, affected,
                EmployeeIds = plan.Rows.Where(r => r.Removable > 0).Select(r => r.EmployeeId), plan.Version }), tx);
        return plan;
    }
}
