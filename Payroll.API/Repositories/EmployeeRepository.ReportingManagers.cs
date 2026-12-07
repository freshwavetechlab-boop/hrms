using System.Security.Cryptography;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private const string MssManagerRoleSql = """
        EXISTS (SELECT 1 FROM authuserroles ur JOIN authroles r ON r.Id=ur.RoleId
                WHERE ur.UserId=u.Id AND r.Code='mss_manager' AND r.IsSystem=TRUE)
        """;
    private static readonly string ManagerReportMatchSql = $"""
        e.ClientId=@ClientId AND {EmployeeEmploymentRules.EligibleOn("e", "@today")} AND (e.ReportingManagerUserId=u.Id OR
          (COALESCE(e.ReportingManagerUserId,0)=0 AND u.EmployeeId>0 AND e.ReportingManagerId=u.EmployeeId))
        """;
    private static readonly string ManagerInScopeSql = $"""
        u.IsActive=TRUE
        AND (u.ClientId=@ClientId OR (u.ClientId IS NULL AND (u.ClientAccessMode='Legacy'
            OR EXISTS(SELECT 1 FROM authuser_clients uc WHERE uc.UserId=u.Id AND uc.ClientId=@ClientId))))
        AND (COALESCE(u.EmployeeId,0)=0 OR EXISTS(SELECT 1 FROM employees p WHERE p.Id=u.EmployeeId AND p.ClientId=@ClientId AND {EmployeeEmploymentRules.EligibleOn("p", "@today")}))
        """;
    internal static readonly string ReportingManagerEligibleSql = $"""
        {ManagerInScopeSql}
        AND ((u.ClientId=@ClientId AND {MssManagerRoleSql}) OR EXISTS(SELECT 1 FROM employees e WHERE {ManagerReportMatchSql}))
        """;

    // Updating an email or mobile also changes login/recovery information. This screen
    // only owns single-client, standalone manager accounts with no additional roles.
    private const string OwnedContactSql = $"""
        u.ClientId=@ClientId AND COALESCE(u.EmployeeId,0)=0 AND u.ClientAccessMode='Legacy'
        AND {MssManagerRoleSql}
        AND NOT EXISTS(SELECT 1 FROM authuserroles ur JOIN authroles r ON r.Id=ur.RoleId WHERE ur.UserId=u.Id AND r.Code<>'mss_manager')
        AND NOT EXISTS(SELECT 1 FROM authuser_clients uc WHERE uc.UserId=u.Id AND uc.ClientId<>@ClientId)
        """;
    private const string HasApprovalDependencySql = """
        EXISTS(SELECT 1 FROM departmentheadassignments d WHERE d.UserId=u.Id) OR
        EXISTS(SELECT 1 FROM workflowstages s JOIN workflowmasters m ON m.Id=s.WorkflowId WHERE s.ApproverUserId=u.Id AND m.IsActive=TRUE) OR
        EXISTS(SELECT 1 FROM workflowtasks t WHERE t.ApproverUserId=u.Id AND t.Status='Pending')
        """;

    private const string EntryColumns = $"""
        u.Id,u.DisplayName,u.Email,COALESCE(u.Mobile,'') Mobile,u.EmployeeId,
        (@ManageContacts AND u.Id<>@ActorId AND {OwnedContactSql}) CanEdit, NOT ({HasApprovalDependencySql}) CanRemove,
        ({AuthRepository.DirectoryPasswordTargetSql}) CanResetPassword
        """;
    private static readonly string ManagerDirectorySql = $"""
        WITH reports AS (
          SELECT COALESCE(e.ReportingManagerUserId,0) loginId,
              IF(COALESCE(e.ReportingManagerUserId,0)=0, e.ReportingManagerId, 0) personId, COUNT(*) total
          FROM employees e WHERE e.ClientId=@ClientId AND {EmployeeEmploymentRules.EligibleOn("e", "@today")}
          GROUP BY loginId,personId
        )
        SELECT {EntryColumns}, COALESCE(direct.total,0)+COALESCE(legacy.total,0) AssignedCount
        FROM authusers u
        LEFT JOIN reports direct ON direct.loginId=u.Id
        LEFT JOIN reports legacy ON legacy.loginId=0 AND legacy.personId=u.EmployeeId AND u.EmployeeId>0
        WHERE {ManagerInScopeSql} AND ((u.ClientId=@ClientId AND {MssManagerRoleSql}) OR direct.total>0 OR legacy.total>0)
        ORDER BY AssignedCount DESC,u.DisplayName,u.Id
        """;

    public async Task<IEnumerable<ReportingManagerEntry>> GetReportingManagersAsync(int clientId, int actorId, bool manageContacts)
    {
        await using var db = Connection();
        var rows = (await db.QueryAsync<ReportingManagerEntry>(ManagerDirectorySql,
            new { clientId, actorId, manageContacts, today = EmployeeEmploymentRules.Today })).AsList();
        foreach (var row in rows) row.CanRemove &= row.CanEdit && row.AssignedCount == 0;
        return rows;
    }

    public async Task<ReportingManagerEntry?> CreateReportingManagerAsync(int clientId, ReportingManagerContact contact)
    {
        await using var db = Connection();
        if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@ClientId AND IsActive=TRUE)", new { clientId }))
            return null;
        var user = await authRepository.SaveUserAsync(new SaveAuthUserRequest
        {
            ClientId = clientId, Email = contact.Email, DisplayName = contact.DisplayName, Mobile = contact.Mobile,
            Roles = ["mss_manager"], Password = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
        }, clientId) ?? throw new InvalidOperationException("Unable to create the reporting manager.");
        return new ReportingManagerEntry { Id = user.Id, Email = user.Email, DisplayName = user.DisplayName, Mobile = user.Mobile, CanEdit = true, CanRemove = true };
    }

    public async Task<ReportingManagerEntry?> ChangeReportingManagerAsync(int clientId, int id, int actorId, ReportingManagerContact? contact, bool permanent = false)
    {
        await using var db = Connection();
        await db.OpenAsync();
        // After waiting on a concurrent assignee save, check references against its committed rows.
        await using var tx = permanent ? await db.BeginTransactionAsync(System.Data.IsolationLevel.ReadCommitted) : await db.BeginTransactionAsync();
        if (await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@ClientId AND IsActive=TRUE FOR UPDATE", new { clientId }, tx) is null)
            return null;
        if (permanent && await db.ExecuteScalarAsync<int?>("SELECT Id FROM authusers WHERE Id=@id AND ClientId=@clientId FOR UPDATE", new { id, clientId }, tx) is null)
            return null;
        var row = await db.QuerySingleOrDefaultAsync<ReportingManagerEntry>(
            $"""
            SELECT {EntryColumns}, (SELECT COUNT(*) FROM employees e WHERE {ManagerReportMatchSql}) AssignedCount
              FROM authusers u WHERE u.Id=@Id AND {ReportingManagerEligibleSql} FOR UPDATE
            """, new { clientId, id, actorId, ManageContacts = true, today = EmployeeEmploymentRules.Today }, tx);
        if (row is null) return null;
        if (!row.CanEdit) throw new InvalidOperationException("This account is shared, employee-linked or managed in Security.");
        row.CanRemove &= row.AssignedCount == 0;
        if (contact is null)
        {
            if (!row.CanRemove) throw new InvalidOperationException("Reassign the employees and any open approvals or workflow assignments before removing this manager.");
            if (permanent) await DeleteUnusedManagerAsync(db, tx, id);
            else await db.ExecuteAsync("""
                UPDATE authusers SET IsActive=FALSE WHERE Id=@Id;
                UPDATE authsessions SET RevokedAt=UTC_TIMESTAMP() WHERE UserId=@Id AND RevokedAt IS NULL;
                """, new { id }, tx);
        }
        else
        {
            await db.ExecuteAsync("UPDATE authusers SET DisplayName=@DisplayName,Email=@Email,Mobile=@Mobile WHERE Id=@Id",
                new { id, contact.DisplayName, contact.Email, contact.Mobile }, tx);
            row.DisplayName = contact.DisplayName; row.Email = contact.Email; row.Mobile = contact.Mobile;
        }
        await tx.CommitAsync();
        return row;
    }

    private static async Task DeleteUnusedManagerAsync(MySqlConnection db, MySqlTransaction tx, int id)
    {
        // Directory counts cover current employees. A historical assignment or closed approval
        // can still use this login to display its manager's name.
        var args = new { id };
        var reason = await db.ExecuteScalarAsync<string?>("""
            SELECT CASE
                WHEN EXISTS (SELECT 1 FROM employees WHERE ReportingManagerUserId=@id)
                  OR EXISTS (SELECT 1 FROM employee_it0001_org_assignment WHERE ReportingManagerUserId=@id)
                    THEN 'Employee assignment records still reference this manager. Use Remove to keep their history.'
                WHEN EXISTS (SELECT 1 FROM workflowstages WHERE ApproverUserId=@id)
                  OR EXISTS (SELECT 1 FROM workflowtasks WHERE ApproverUserId=@id)
                  OR EXISTS (SELECT 1 FROM workflowhistory WHERE ActorUserId=@id)
                  OR EXISTS (SELECT 1 FROM workflowinstances WHERE RequestorUserId=@id)
                    THEN 'Workflow records still reference this manager. Use Remove to keep their history.'
            END
            """, args, tx);
        if (reason is not null) throw new InvalidOperationException(reason);

        if (await CommunicationRepository.MailTableExistsAsync(db, "user_reporting_managers", tx) &&
            await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM user_reporting_managers WHERE UserId=@id OR ReportingManagerUserId=@id)", args, tx))
            throw new InvalidOperationException("A saved user assignment still references this manager.");
        if (await CommunicationRepository.MailTableExistsAsync(db, "communication_mailbox_drafts", tx) &&
            await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM communication_mailbox_drafts WHERE ActorUserId=@id OR (ContextType='Manager' AND ContextId=@id))", args, tx))
            throw new InvalidOperationException("A mailbox record still references this manager. Use Remove to keep its history.");

        if (await CommunicationRepository.MailTableExistsAsync(db, "auth_ess_activation_challenges", tx))
            await db.ExecuteAsync("DELETE FROM auth_ess_activation_challenges WHERE UserId=@id", args, tx);
        await db.ExecuteAsync("DELETE FROM authuser_clients WHERE UserId=@id", args, tx);
        await AuthRepository.DeleteUserRecordsAsync(db, tx, id);
    }
}
