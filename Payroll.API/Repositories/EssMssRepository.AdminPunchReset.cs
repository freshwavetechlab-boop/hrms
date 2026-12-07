using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EssMssRepository
{
    internal const string AdminPunchResetRemarks = "Admin attendance reset: new punch allowed";
    internal const string SupersededPunchDecision = "Superseded";

    internal static bool IsReopenedPunchDay(string status, string remarks) =>
        status is "A" or "Absent" && string.Equals(remarks, AdminPunchResetRemarks, StringComparison.Ordinal);

    // The attendance-save transaction already owns the employee lock used by punch and approval writes.
    internal static async Task SupersedePunchesForAdminResetAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, int employeeId, (DateTime Start, DateTime End) bounds, int actorId)
    {
        var scope = new { clientId, employeeId, bounds.Start, bounds.End, PunchCode = ManagerAttendanceApproval.PunchCode, Resource = ManagerAttendanceApproval.PunchResource };
        var pending = await db.QueryAsync<(long Id, string ResourceId)>("""
            SELECT i.Id,i.ResourceId FROM employee_attendance_punches p
            JOIN workflowinstances i ON i.ResourceType=@Resource AND i.ResourceId=CAST(p.id AS CHAR) AND i.Status='Pending'
            JOIN workflowmasters w ON w.Id=i.WorkflowId AND w.Code=@PunchCode AND w.ClientId=@clientId
            WHERE p.client_id=@clientId AND p.employee_id=@employeeId AND p.action='CheckOut'
                AND p.captured_at>=@Start AND p.captured_at<@End
            FOR UPDATE
            """, scope, tx);

        foreach (var instance in pending)
        {
            await db.ExecuteAsync("""
                UPDATE workflowinstances SET Status='Superseded',CompletedAt=UTC_TIMESTAMP() WHERE Id=@Id;
                UPDATE workflowtasks SET Status='Superseded',ActionedAt=UTC_TIMESTAMP() WHERE InstanceId=@Id AND Status='Pending';
                INSERT INTO workflowhistory(InstanceId,Action,ActorUserId,Comment)
                    VALUES(@Id,'Superseded',@actorId,'Admin marked this attendance day absent and reopened punching.');
                UPDATE ResourceStates SET CurrentState='Superseded',ModifiedBy=@actorId,ModifiedOn=CURRENT_TIMESTAMP
                    WHERE ResourceType=@Resource AND ResourceId=@ResourceId AND WorkflowInstanceId=@Id;
                """, new { instance.Id, instance.ResourceId, scope.Resource, actorId }, tx);
        }

        await db.ExecuteAsync("""
            UPDATE employee_attendance_punches SET decision=@Decision
            WHERE client_id=@clientId AND employee_id=@employeeId AND captured_at>=@Start AND captured_at<@End
                AND decision IN ('Accepted','AcceptedWithReason','SubmittedWithReason','AwaitingCheckOut','AwaitingManager',
                    'ManagerRejected','ManagerSentBack','PendingApproval')
            """, new { clientId, employeeId, bounds.Start, bounds.End, Decision = SupersededPunchDecision }, tx);
    }
}
