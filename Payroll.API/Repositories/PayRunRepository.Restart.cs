using System.Globalization;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

// Restart is a real write that closes its old approval, rather than starting a new one.
public sealed class PayrollRunRestartWorkflowReset { }

public partial class PayRunRepository
{
    public async Task<PayRun?> RestartAsync(int id, int expectedClientId, int actorId, bool canRecallApproval)
    {
        if (id <= 0 || expectedClientId <= 0 || actorId <= 0)
            throw new InvalidOperationException("Select an existing payroll run and client before restarting.");
        await using var db = CreateConnection();
        await db.OpenAsync();
        var lockName = await db.ExecuteScalarAsync<string>("SELECT CONCAT('payroll:',MD5(DATABASE()),':',@Id)", new { Id = id });
        // Same connection-scoped lock as the payroll worker: never reset a live calculation.
        if (await db.ExecuteScalarAsync<int?>("SELECT GET_LOCK(@Name,0)", new { Name = lockName }) != 1)
            throw new InvalidOperationException("Payroll is currently calculating. Wait for calculation to finish, then restart this run.");
        try
        {
            await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
            var run = await db.QuerySingleOrDefaultAsync<PayRun>(
                "SELECT * FROM payruns WHERE Id=@Id AND ClientId=@ClientId FOR UPDATE",
                new { Id = id, ClientId = expectedClientId }, tx);
            if (run is null) return null;
            if (run.RunType != "Regular") throw new InvalidOperationException("Restart is available for a Regular payroll run.");
            if (!CanRestartPayrollStatus(run.Status))
                throw new InvalidOperationException("Restart is available for unapproved payroll. Recall an unpaid approved run before restarting it.");
            if (run.Status == "Pending Approval" && !canRecallApproval)
                throw new UnauthorizedAccessException("Payroll approval permission is required to restart a run awaiting approval.");
            var employees = (await db.QueryAsync<PayRunEmployee>(
                "SELECT * FROM payrunemployees WHERE PayRunId=@Id ORDER BY Id FOR UPDATE", new { Id = id }, tx)).ToList();
            if (employees.Any(employee => employee.PaymentStatus is not ("" or "Pending") || employee.PaymentDate is not null))
                throw new InvalidOperationException("A payment is recorded or in progress for this payroll. Restart is unavailable.");

            await RemovePayRunAsync(db, tx, run, actorId, "restarted");
            await tx.CommitAsync();
            // Receipt for the calling screen. The original run no longer exists.
            return new PayRun { Id = id, ClientId = run.ClientId, PayPeriod = run.PayPeriod, Status = "Restarted" };
        }
        finally { await db.ExecuteAsync("SELECT RELEASE_LOCK(@Name)", new { Name = lockName }); }
    }

    internal static bool CanRestartPayrollStatus(string status) =>
        status is "Draft" or "Pending Approval" or "Failed" or "Queued" or "Processing" or "AwaitingProcessing";

    private static async Task RemovePayRunAsync(MySqlConnection db, MySqlTransaction tx, PayRun run, int actorId, string operation)
    {
        var notice = $"Payroll {operation}.";
        await CancelRemovedRunNotificationsAsync(db, tx, run, notice);
        var action = operation == "deleted" ? "Payroll Deleted" : "Payroll Restarted";
        await ResetRemovedRunWorkflowAsync(db, tx, run, actorId, action, notice);
        // Restore applied adjustments and expense claims before removing derived calculation rows.
        await ClearPayRunDetailsAsync(db, tx, run.Id);
        if (await TableExistsAsync(db, tx, "tax_computation_snapshots"))
            await db.ExecuteAsync("DELETE FROM tax_computation_snapshots WHERE pay_run_id=@Id", new { run.Id }, tx);
        if (await TableExistsAsync(db, tx, "modulesettings"))
            await db.ExecuteAsync("DELETE FROM modulesettings WHERE client_id=@ClientId AND ModuleCode IN @Codes",
                new { run.ClientId, Codes = new[] { CurrencyPointerCode(run.Id), "prfi:run:" + run.Id.ToString(CultureInfo.InvariantCulture) } }, tx);
        await db.ExecuteAsync("DELETE FROM payruns WHERE Id=@Id AND ClientId=@ClientId", new { run.Id, run.ClientId }, tx);
    }

    private static async Task CancelRemovedRunNotificationsAsync(MySqlConnection db, MySqlTransaction tx, PayRun run, string notice)
    {
        if (!await TableExistsAsync(db, tx, "notification_queue")) return;
        // Lock candidates before the worker claims them; already-sent mail and its logs remain history.
        var rows = (await db.QueryAsync<RestartNotification>(@"SELECT q.Id,q.Status,q.SentAt
FROM notification_queue q
WHERE (q.ClientId=@ClientId OR q.ClientId IS NULL) AND (
 (q.ResourceType IN ('PayRun','PayrollRun') AND BINARY q.ResourceId=BINARY @ResourceId)
 OR (q.EventCode='PAYSLIP.SEND' AND q.ResourceType='PayRunEmployee'
     AND q.ResourceId IN (SELECT CAST(p.Id AS CHAR) FROM payrunemployees p WHERE p.PayRunId=@Id AND p.ClientId=@ClientId))
 OR (q.EventCode=@PdfEvent AND q.ResourceType=@PdfResource AND q.ResourceId LIKE @PdfPrefix))
ORDER BY q.Id FOR UPDATE", new { run.ClientId, run.Id, ResourceId = run.Id.ToString(CultureInfo.InvariantCulture), PdfPrefix = run.Id + ":%",
            PdfEvent = NotificationRepository.RegisterPdfEvent, PdfResource = NotificationRepository.RegisterPdfResource }, tx)).ToList();
        if (rows.Any(row => row.Status is "Processing" or "Sending"))
            throw new InvalidOperationException("An email for this payroll is currently sending. Wait for delivery to finish before removing the run.");
        var ids = rows.Where(row => row.SentAt is null && row.Status is ("Pending" or "Retry" or "PayslipPdfPending" or "PayslipPdfRetry" or "Failed"))
            .Select(row => row.Id).ToArray();
        if (ids.Length > 0)
            await db.ExecuteAsync("UPDATE notification_queue SET Status='Cancelled',ErrorMessage=@Reason WHERE Id IN @Ids AND SentAt IS NULL",
                new { Ids = ids, Reason = notice + " Superseded delivery cancelled." }, tx);
    }

    private static async Task ResetRemovedRunWorkflowAsync(MySqlConnection db, MySqlTransaction tx, PayRun run, int actorId, string action, string notice)
    {
        var args = new { ResourceId = run.Id.ToString(CultureInfo.InvariantCulture), Actor = actorId };
        if (await TableExistsAsync(db, tx, "workflowinstances"))
        {
            var instances = (await db.QueryAsync<long>("SELECT Id FROM workflowinstances WHERE ResourceType IN ('PayRun','PayrollRun') AND ResourceId=@ResourceId ORDER BY Id FOR UPDATE", args, tx)).ToArray();
            if (instances.Length > 0)
            {
                var update = new { Ids = instances, Actor = actorId, Action = action, Notice = notice };
                if (await TableExistsAsync(db, tx, "workflowhistory"))
                    await db.ExecuteAsync(@"INSERT INTO workflowhistory(InstanceId,TaskId,Action,ActorUserId,Comment)
SELECT Id,NULL,@Action,@Actor,@Notice
FROM workflowinstances WHERE Id IN @Ids", update, tx);
                if (await TableExistsAsync(db, tx, "workflowtasks"))
                    await db.ExecuteAsync(@"UPDATE workflowtasks SET Status='Cancelled',ActionedAt=UTC_TIMESTAMP(),Comment=@Notice
WHERE InstanceId IN @Ids AND Status='Pending'", update, tx);
                await db.ExecuteAsync("UPDATE workflowinstances SET Status='Cancelled',CompletedAt=UTC_TIMESTAMP() WHERE Id IN @Ids AND Status='Pending'", update, tx);
            }
        }
        if (await TableExistsAsync(db, tx, "ResourceStates"))
            await db.ExecuteAsync(@"UPDATE ResourceStates SET CurrentState='Draft',WorkflowInstanceId=NULL,ModifiedBy=@Actor,ModifiedOn=CURRENT_TIMESTAMP
WHERE ResourceType IN ('PayRun','PayrollRun') AND ResourceId=@ResourceId", args, tx);
    }

    private sealed class RestartNotification
    {
        public long Id { get; set; }
        public string Status { get; set; } = "";
        public DateTime? SentAt { get; set; }
    }
}
