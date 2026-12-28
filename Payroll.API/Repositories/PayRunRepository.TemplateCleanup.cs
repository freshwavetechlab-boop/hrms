using System.Globalization;
using Dapper;
using MySqlConnector;

namespace Payroll.API.Repositories;

public sealed record EmployeeTestPayslip(int RunId, string PayPeriod, bool Paid, bool Legacy, string RunStatus);

public partial class PayRunRepository
{
    internal sealed record TemplateCleanupReview(string Fingerprint, List<EmployeeTestPayslip> Payslips, string? Blocker = null);

    private sealed class TemplateCleanupRow
    {
        public int Id { get; init; }
        public int EmployeeId { get; init; }
        public int RunId { get; init; }
        public string PayPeriod { get; init; } = "";
        public string RunStatus { get; init; } = "";
        public bool Paid { get; init; }
        public bool IsSkipped { get; init; }
        public DateTime? PaymentDate { get; init; }
        public decimal NetPay { get; init; }
        public decimal GrossPay { get; init; }
        public string CalculationHash { get; init; } = "";
        public string? RecordedTemplates { get; init; }
        public bool HasSharedCapture { get; init; }
        public bool Legacy => RecordedTemplates is null;
    }

    private static async Task<List<TemplateCleanupRow>> ReadTemplateCleanupRowsAsync(MySqlConnection db, MySqlTransaction? tx,
        int clientId, int[] employeeIds, bool lockRows)
    {
        if (employeeIds.Length == 0 || !await TableExistsAsync(db, tx, "payruns")) return [];
        // Explicit test cleanup reviews saved results, including tests generated with
        // the selected template. The confirmed row fingerprints protect new runs.
        const string sql = """
            SELECT p.Id,p.EmployeeId,r.Id RunId,r.PayPeriod,r.Status RunStatus,
                (p.PaymentStatus='Paid' OR p.PaymentDate IS NOT NULL OR r.Status='Paid') Paid,
                p.PaymentDate,p.NetPay,p.GrossPay,
                SHA2(CONCAT_WS('|',p.MonthlyGross,p.StatutoryDeductions,p.OneTimeEarnings,p.OneTimeDeductions,
                    p.PayableDays,COALESCE(p.PresentDays,-1),p.DetailsJson),256) CalculationHash,
                CAST(JSON_EXTRACT(p.DetailsJson,'$[*].salaryTemplateId','$[*].pfPolicy.SalaryStructureId',
                    '$[*].locationParts[*].SalaryStructureId') AS CHAR) RecordedTemplates,
                EXISTS(SELECT 1 FROM modulesettings m WHERE m.client_id=p.ClientId
                    AND m.ModuleCode IN (CONCAT('pcst.active:',r.Id),CONCAT('prfi:run:',r.Id))) HasSharedCapture
            FROM payrunemployees p
            JOIN payruns r ON r.Id=p.PayRunId AND r.ClientId=p.ClientId
            JOIN employees e ON e.Id=p.EmployeeId AND e.ClientId=p.ClientId
            WHERE p.ClientId=@clientId AND p.EmployeeId IN @employeeIds AND p.IsSkipped=FALSE
                AND r.RunType='Regular' AND r.Status IN ('Draft','Pending Approval','Approved','Partially Paid','Paid')
            ORDER BY r.Id,p.Id
            """;
        return (await db.QueryAsync<TemplateCleanupRow>(sql + (lockRows ? " FOR UPDATE" : ""), new { clientId, employeeIds }, tx)).ToList();
    }

    private static TemplateCleanupReview DescribeCleanup(IEnumerable<TemplateCleanupRow> rows)
    {
        var payslips = rows.Select(r => new EmployeeTestPayslip(r.RunId, r.PayPeriod, r.Paid, r.Legacy, r.RunStatus)).ToList();
        return new(RecalculationHash(rows), payslips);
    }

    internal static async Task<Dictionary<int, TemplateCleanupReview>> ReviewTemplateCleanupAsync(MySqlConnection db,
        MySqlTransaction? tx, int clientId, int[] employeeIds)
    {
        var rows = await ReadTemplateCleanupRowsAsync(db, tx, clientId, employeeIds, false);
        var groups = rows.ToLookup(row => row.EmployeeId);
        var reviews = employeeIds.ToDictionary(id => id, id => DescribeCleanup(groups[id]));
        foreach (var (runId, message) in await IncompleteSharedRunsAsync(db, tx, rows))
            foreach (var row in rows.Where(row => row.RunId == runId)) reviews[row.EmployeeId] = reviews[row.EmployeeId] with { Blocker = message };
        return reviews;
    }

    private static async Task<Dictionary<int, string>> IncompleteSharedRunsAsync(MySqlConnection db, MySqlTransaction? tx,
        List<TemplateCleanupRow> candidates)
    {
        var groups = candidates.Where(row => row.HasSharedCapture).ToLookup(row => row.RunId);
        var ids = groups.Select(group => group.Key).ToArray();
        if (ids.Length == 0) return [];
        var totals = await db.QueryAsync<(int RunId, int Count)>("SELECT PayRunId,COUNT(*) FROM payrunemployees WHERE PayRunId IN @ids AND IsSkipped=FALSE GROUP BY PayRunId", new { ids }, tx);
        return totals.Where(run => groups[run.RunId].Count() != run.Count).ToDictionary(run => run.RunId,
            run => $"Run #{run.RunId} ({groups[run.RunId].First().PayPeriod}) has a signed payslip record for the whole roster. Partial removal would invalidate the remaining payslips.");
    }

    internal static async Task<HashSet<int>> RemoveReviewedTestPayslipsAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, int[] employeeIds, string templateId, string actor, IReadOnlyDictionary<int, TemplateCleanupReview> reviews)
    {
        var rows = await ReadTemplateCleanupRowsAsync(db, tx, clientId, employeeIds, true);
        var candidates = rows.ToLookup(row => row.EmployeeId);
        foreach (var id in employeeIds)
            if (!reviews.TryGetValue(id, out var review) || DescribeCleanup(candidates[id]).Fingerprint != review.Fingerprint)
                throw new InvalidOperationException($"Payroll for employee #{id} changed after the cleanup preview. Review the current paid and unpaid records again.");
        var blockers = await IncompleteSharedRunsAsync(db, tx, rows);
        if (blockers.Count > 0) throw new InvalidOperationException(string.Join(" ", blockers.Values));
        const string adminPrefix = "Admin #";
        var actorId = actor.StartsWith(adminPrefix, StringComparison.Ordinal)
            && int.TryParse(actor.AsSpan(adminPrefix.Length), NumberStyles.None, CultureInfo.InvariantCulture, out var parsedActorId) ? parsedActorId : 0;
        return await RemoveTemplatePayrollRowsAsync(db, tx, clientId, templateId, actor, rows, "Removed test payslip", actorId);
    }

    internal sealed record BulkTemplatePayrollImpact(int Count, string Version, string[] Problems);

    internal static async Task<BulkTemplatePayrollImpact> BulkTemplatePayrollAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, long[] templateIds, string actor, bool apply)
    {
        if (!await TableExistsAsync(db, tx, "payruns")) return new(0, "", []);
        var references = System.Text.Json.JsonSerializer.Serialize(templateIds.SelectMany(id => new object[] { id, id.ToString(CultureInfo.InvariantCulture) }));
        var templateKeys = templateIds.Select(id => id.ToString(CultureInfo.InvariantCulture)).ToArray();
        var hasTraces = await TableExistsAsync(db, tx, "payroll_calculation_traces");
        var traceMatch = hasTraces ? """
            OR EXISTS (SELECT 1 FROM payroll_calculation_traces t
              WHERE t.PayRunId=r.Id AND t.EmployeeId=p.EmployeeId
                AND JSON_OVERLAPS(JSON_EXTRACT(t.InputJson,'$.nativeCurrencyContext.templateId'),CAST(@references AS JSON)))
            """ : "";
        var traceAbsent = hasTraces ? """
              AND NOT EXISTS(SELECT 1 FROM payroll_calculation_traces t
                WHERE t.PayRunId=r.Id AND t.EmployeeId=p.EmployeeId
                  AND NULLIF(JSON_UNQUOTE(JSON_EXTRACT(t.InputJson,'$.nativeCurrencyContext.templateId')),'') IS NOT NULL)
            """ : "";
        // Legacy native runs can lack stored template IDs. Resolve the effective
        // salary basis using the same ordering as payroll, as of run creation.
        var historyMatch = await TableExistsAsync(db, tx, "employee_it0008_basic_pay") ? """
            OR (r.RunType='Regular'
              AND JSON_EXTRACT(p.DetailsJson,'$**.salaryTemplateId','$**.salaryStructureId','$**.SalaryStructureId') IS NULL
            """ + "\n" + traceAbsent + "\n" + """
              AND (SELECT h.SalaryStructureId FROM employee_it0008_basic_pay h
                 WHERE h.ClientId=p.ClientId AND h.EmployeeId=p.EmployeeId AND h.CreatedAt<=r.CreatedAt
                   AND h.EffectiveFrom<=LAST_DAY(CONCAT(r.PayPeriod,'-01'))
                   AND (h.EffectiveTo IS NULL OR h.EffectiveTo>=CONCAT(r.PayPeriod,'-01'))
                 ORDER BY h.EffectiveFrom DESC,h.Id DESC LIMIT 1) IN @templateKeys)
            """ : "";
        var rows = (await db.QueryAsync<TemplateCleanupRow>("""
            SELECT p.Id,p.EmployeeId,r.Id RunId,r.PayPeriod,r.Status RunStatus,
              (p.PaymentStatus='Paid' OR p.PaymentDate IS NOT NULL OR r.Status='Paid') Paid,
              p.PaymentDate,p.NetPay,p.GrossPay,p.IsSkipped,
              CAST(JSON_EXTRACT(p.DetailsJson,'$**.salaryTemplateId','$**.salaryStructureId','$**.SalaryStructureId') AS CHAR) RecordedTemplates,
              SHA2(CONCAT_WS('|',p.MonthlyGross,p.StatutoryDeductions,p.OneTimeEarnings,p.OneTimeDeductions,
                    p.PayableDays,COALESCE(p.PresentDays,-1),p.DetailsJson),256) CalculationHash,
              EXISTS(SELECT 1 FROM modulesettings m WHERE m.client_id=p.ClientId
                AND m.ModuleCode IN (CONCAT('pcst.active:',r.Id),CONCAT('prfi:run:',r.Id))) HasSharedCapture
            FROM payrunemployees p JOIN payruns r ON r.Id=p.PayRunId AND r.ClientId=p.ClientId
            WHERE p.ClientId=@clientId AND (
               JSON_OVERLAPS(JSON_EXTRACT(p.DetailsJson,'$**.salaryTemplateId'),CAST(@references AS JSON))
            OR JSON_OVERLAPS(JSON_EXTRACT(p.DetailsJson,'$**.salaryStructureId'),CAST(@references AS JSON))
            OR JSON_OVERLAPS(JSON_EXTRACT(p.DetailsJson,'$**.SalaryStructureId'),CAST(@references AS JSON))
            """ + "\n" + traceMatch + "\n" + historyMatch + ") ORDER BY r.Id,p.Id" + (apply ? " FOR UPDATE" : ""),
            new { clientId, references, templateKeys }, tx)).ToList();
        var problems = (await IncompleteSharedRunsAsync(db, tx, rows.Where(row => !row.IsSkipped).ToList())).Values.ToList();
        if (rows.Any(row => HasRetainedTemplate(row.RecordedTemplates, templateIds.ToHashSet())))
            problems.Add("A payroll result also uses an unselected template. Select all templates contributing to that result to remove it together.");
        if (await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM payruns WHERE ClientId=@clientId AND Status IN ('Processing','Queued'))", new { clientId }, tx))
            problems.Add("A payroll run is in progress for this client. Try again when it finishes.");
        var impact = new BulkTemplatePayrollImpact(rows.Count, RecalculationHash(rows), problems.ToArray());
        if (apply && problems.Count == 0)
            await RemoveTemplatePayrollRowsAsync(db, tx, clientId, string.Join(",", templateIds), actor, rows, "Removed template payroll result");
        return impact;
    }

    private static bool HasRetainedTemplate(string? json, IReadOnlySet<long> selected)
    {
        if (json is null) return false;
        using var document = System.Text.Json.JsonDocument.Parse(json);
        bool HasRetained(System.Text.Json.JsonElement item) => item.ValueKind == System.Text.Json.JsonValueKind.Array
            ? item.EnumerateArray().Any(HasRetained)
            : long.TryParse(item.ToString(), out var id) && id > 0 && !selected.Contains(id);
        return HasRetained(document.RootElement);
    }

    internal static async Task RemoveEmployeeDraftRowsAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, int[] rowIds, int actorId)
    {
        var rows = (await db.QueryAsync<TemplateCleanupRow>("""
            SELECT p.Id,p.EmployeeId,r.Id RunId,r.PayPeriod,r.Status RunStatus,p.NetPay,p.GrossPay,p.IsSkipped
            FROM payrunemployees p JOIN payruns r ON r.Id=p.PayRunId AND r.ClientId=p.ClientId
            WHERE p.ClientId=@clientId AND p.Id IN @rowIds AND r.Status='Draft'
                AND p.PaymentStatus='Pending' AND p.PaymentDate IS NULL
            ORDER BY r.Id,p.Id FOR UPDATE
            """, new { clientId, rowIds }, tx)).ToList();
        if (rows.Count != rowIds.Length)
            throw new System.Data.DBConcurrencyException("Draft payroll changed. Refresh the employee review.");
        await RemoveTemplatePayrollRowsAsync(db, tx, clientId, "", $"Admin #{actorId}", rows,
            "Removed employee draft payroll result", actorId, employeeCleanup: true);
    }

    private static async Task<HashSet<int>> RemoveTemplatePayrollRowsAsync(MySqlConnection db, MySqlTransaction tx, int clientId,
        string templateId, string actor, List<TemplateCleanupRow> rows, string stepName, int? cleanupActorId = null, bool employeeCleanup = false)
    {
        foreach (var row in rows)
        {
            var employeeId = row.EmployeeId;
            var key = new { clientId, employeeId, row.Id, row.RunId, templateId, actor };
            await CancelTestPayslipDeliveriesAsync(db, tx, clientId, row.RunId, row.Id);
            if (!row.Paid)
            {
                await SyncExpenseClaimPayrollStatusAsync(db, tx, row.RunId, "Pending Payroll", [employeeId]);
                await db.ExecuteAsync("UPDATE payrolladjustments SET Status='Approved',PayRunId=NULL WHERE ClientId=@clientId AND EmployeeId=@employeeId AND PayRunId=@RunId AND Status='Applied'", key, tx);
            }
            // Paid expense claims and their applied adjustments stay consumed. A new
            // regular payroll must never issue an already paid reimbursement again.
            await db.ExecuteAsync("""
                DELETE FROM tax_computation_snapshots WHERE pay_run_id=@RunId AND employee_id=@employeeId;
                DELETE FROM payrunemployeelines WHERE PayRunId=@RunId AND PayRunEmployeeId=@Id;
                DELETE FROM payroll_calculation_traces WHERE PayRunId=@RunId AND EmployeeId=@employeeId;
                DELETE FROM payroll_validation_issues WHERE PayRunId=@RunId AND EmployeeId=@employeeId;
                """, key, tx);
            if (await db.ExecuteAsync("DELETE FROM payrunemployees WHERE Id=@Id AND PayRunId=@RunId AND ClientId=@clientId AND EmployeeId=@employeeId", key, tx) != 1)
                throw new InvalidOperationException("The reviewed employee payroll row is no longer available.");
            await db.ExecuteAsync("""
                INSERT INTO payrun_step_logs(PayRunId,EmployeeId,StepNumber,StepName,StartTime,EndTime,Status,PerformedBy,OldValueJson,NewValueJson)
                VALUES(@RunId,@employeeId,62,@stepName,UTC_TIMESTAMP(),UTC_TIMESTAMP(),'Success',@actor,
                    JSON_OBJECT('employeePayrollRowId',@Id,'paid',@Paid,'netPay',@NetPay,'period',@PayPeriod,'runStatus',@RunStatus),
                    JSON_OBJECT('assignedTemplateId',@templateId))
                """, new { row.RunId, employeeId = employeeCleanup ? (int?)null : employeeId, actor, row.Id, row.Paid, row.NetPay, row.PayPeriod, row.RunStatus, templateId, stepName }, tx);
        }
        foreach (var run in rows.GroupBy(row => row.RunId))
        {
            var runId = run.Key;
            var key = new { runId, clientId };
            var remaining = await db.QuerySingleAsync<(int Total, int Paid)>("""
                SELECT COUNT(*),COALESCE(SUM(PaymentStatus='Paid' OR PaymentDate IS NOT NULL),0)
                FROM payrunemployees WHERE PayRunId=@RunId AND IsSkipped=FALSE
                """, key, tx);
            var originalStatus = run.First().RunStatus;
            if (cleanupActorId is int adminId && originalStatus is ("Draft" or "Pending Approval"))
                await CancelTestCleanupApprovalAsync(db, tx, runId, adminId, remaining.Total == 0 ? "Superseded" : "Draft");
            if (remaining.Total == 0)
            {
                await db.ExecuteAsync("""
                    UPDATE payruns SET Status='Superseded',RunCode=CONCAT('CLEANED-',Id),PayrollCost=0,NetPay=0
                    WHERE Id=@RunId AND ClientId=@clientId;
                    DELETE FROM payroll_reconciliation_results WHERE PayRunId=@RunId;
                    DELETE FROM modulesettings WHERE client_id=@clientId
                        AND ModuleCode IN (CONCAT('pcst.active:',@RunId),CONCAT('prfi:run:',@RunId));
                    """, key, tx);
            }
            else
            {
                var status = originalStatus switch
                {
                    "Approved" or "Paid" or "Partially Paid" => remaining.Paid == 0 ? "Approved" : remaining.Paid == remaining.Total ? "Paid" : "Partially Paid",
                    "Pending Approval" when cleanupActorId.HasValue => "Draft",
                    _ => originalStatus,
                };
                await db.ExecuteAsync("UPDATE payruns SET Status=@status WHERE Id=@runId AND ClientId=@clientId", new { status, runId, clientId }, tx);
                await RefreshTotalsAsync(db, tx, runId);
                await WriteReconciliationResultsAsync(db, tx, runId);
            }
            if (remaining.Total == 0 && stepName == "Removed template payroll result"
                && !await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM payrunemployees WHERE PayRunId=@runId) OR EXISTS(SELECT 1 FROM payrolladjustments WHERE PayRunId=@runId)", key, tx))
                await db.ExecuteAsync("""
                    DELETE FROM payrun_step_logs WHERE PayRunId=@runId;
                    DELETE FROM payroll_validation_issues WHERE PayRunId=@runId;
                    DELETE FROM payroll_calculation_traces WHERE PayRunId=@runId;
                    DELETE FROM tax_computation_snapshots WHERE pay_run_id=@runId;
                    DELETE FROM payruns WHERE Id=@runId AND ClientId=@clientId
                    """, key, tx);
        }
        return rows.Select(row => row.EmployeeId).ToHashSet();
    }

    private static async Task CancelTestCleanupApprovalAsync(MySqlConnection db, MySqlTransaction tx, int runId, int actorId, string state)
    {
        // An approval submitted before this cleanup describes a different set of employee results.
        var args = new { ResourceId = runId.ToString(CultureInfo.InvariantCulture), Actor = actorId, State = state };
        if (await TableExistsAsync(db, tx, "workflowinstances"))
        {
            var ids = (await db.QueryAsync<long>("""
                SELECT Id FROM workflowinstances WHERE ResourceType IN ('PayRun','PayrollRun')
                    AND ResourceId=@ResourceId AND Status='Pending' ORDER BY Id FOR UPDATE
                """, args, tx)).ToArray();
            if (ids.Length > 0)
            {
                var update = new { Ids = ids, args.Actor, Comment = "Test payroll cleanup changed the reviewed employee roster." };
                if (await TableExistsAsync(db, tx, "workflowhistory"))
                    await db.ExecuteAsync("""
                        INSERT INTO workflowhistory(InstanceId,Action,ActorUserId,Comment)
                        SELECT Id,'Test Payroll Cleanup',@Actor,@Comment FROM workflowinstances WHERE Id IN @Ids
                        """, update, tx);
                if (await TableExistsAsync(db, tx, "workflowtasks"))
                    await db.ExecuteAsync("""
                        UPDATE workflowtasks SET Status='Cancelled',ActionedAt=UTC_TIMESTAMP(),Comment=@Comment
                        WHERE InstanceId IN @Ids AND Status='Pending'
                        """, update, tx);
                await db.ExecuteAsync("UPDATE workflowinstances SET Status='Cancelled',CompletedAt=UTC_TIMESTAMP() WHERE Id IN @Ids", update, tx);
            }
        }
        if (await TableExistsAsync(db, tx, "ResourceStates"))
            await db.ExecuteAsync("""
                UPDATE ResourceStates SET CurrentState=@State,WorkflowInstanceId=NULL,ModifiedBy=@Actor,ModifiedOn=CURRENT_TIMESTAMP
                WHERE ResourceType IN ('PayRun','PayrollRun') AND ResourceId=@ResourceId
                """, args, tx);
    }

    private static async Task CancelTestPayslipDeliveriesAsync(MySqlConnection db, MySqlTransaction tx, int clientId, int runId, int rowId)
    {
        if (!await TableExistsAsync(db, tx, "notification_queue")) return;
        const string deliveries = """
            ClientId=@clientId AND ((EventCode='PAYSLIP.SEND' AND ResourceType='PayRunEmployee' AND ResourceId=@rowKey)
            OR (EventCode=@pdfEvent AND ResourceType=@pdfResource AND ResourceId LIKE @pdfPrefix))
            """;
        var args = new { clientId, rowKey = rowId.ToString(CultureInfo.InvariantCulture), pdfPrefix = $"{runId}:{rowId}:%",
            pdfEvent = NotificationRepository.RegisterPdfEvent, pdfResource = NotificationRepository.RegisterPdfResource };
        var states = await db.QueryAsync<string>("SELECT Status FROM notification_queue WHERE " + deliveries + " FOR UPDATE", args, tx);
        if (states.Any(state => state is "Processing" or "Sending"))
            throw new InvalidOperationException($"A payslip email from run #{runId} is being sent. Retry the cleanup after delivery finishes.");
        await db.ExecuteAsync("UPDATE notification_queue SET Status='Cancelled',ErrorMessage='Test payslip removed from payroll.' WHERE " +
            deliveries + " AND SentAt IS NULL AND Status IN ('Pending','Retry','Failed','PayslipPdfPending','PayslipPdfRetry')", args, tx);
    }
}
