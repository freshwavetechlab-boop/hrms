using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class CommunicationRepository
{
    public async Task<ReportingManagerMailboxProfile> ReportingManagerMailboxProfileAsync(AuthUser user, long sourceEmployeeId,
        int clientId, CancellationToken token = default)
    {
        RequireMailboxUser(user, new("Employee", sourceEmployeeId, clientId, 0, ""));
        await using var db = Db();
        await db.OpenAsync(token);
        return await ReadReportingManagerProfileAsync(db, sourceEmployeeId, clientId, token: token)
            ?? throw new UnauthorizedAccessException();
    }

    public async Task<CommunicationMailboxScope> ResolveReportingManagerMailboxScopeAsync(AuthUser user, long sourceEmployeeId,
        int clientId, string expectedManagerKey, CancellationToken token)
    {
        RequireMailboxUser(user, new("Employee", sourceEmployeeId, clientId, 0, ""));
        await using var db = Db();
        await db.OpenAsync(token);
        var manager = await ReadReportingManagerProfileAsync(db, sourceEmployeeId, clientId, token: token)
            ?? throw new UnauthorizedAccessException();
        if (!string.Equals(manager.ManagerKey, expectedManagerKey, StringComparison.Ordinal)) throw new UnauthorizedAccessException();
        return new("Manager", manager.MailboxId, clientId, 0, manager.Email)
        {
            ManagerSourceEmployeeId = sourceEmployeeId,
            ManagerAttachmentStorageExists = await MailTableExistsAsync(db, "entity_attachments"),
        };
    }

    private static bool HasMailboxAttachmentStorage(CommunicationMailboxScope? scope) =>
        scope?.Type != "Manager" || scope.ManagerAttachmentStorageExists;

    internal static async Task<ReportingManagerMailboxProfile?> ReadReportingManagerProfileAsync(MySqlConnection db,
        long sourceEmployeeId, int clientId, MySqlTransaction? transaction = null, CancellationToken token = default)
    {
        var manager = await db.QuerySingleOrDefaultAsync<ReportingManagerMailboxProfile>(new CommandDefinition("""
SELECT worker.ClientId, login.Id UserId, person.Id EmployeeId,
       COALESCE(NULLIF(TRIM(login.DisplayName), ''), NULLIF(TRIM(CONCAT_WS(' ', person.FirstName, person.LastName)), ''), '') DisplayName,
       COALESCE(login.Email, '') Email, COALESCE(person.WorkEmail, '') EmployeeEmail,
       COALESCE(NULLIF(TRIM(personal.Mobile), ''), NULLIF(TRIM(login.Mobile), '0000000000'), '') Mobile,
       COALESCE(NULLIF(TRIM(personal.CorrespondenceAddress), ''), NULLIF(TRIM(personal.Address), ''), NULLIF(TRIM(personal.PermanentAddress), ''), '') Address,
       COALESCE(location.Name, '') WorkLocation
FROM employees worker
LEFT JOIN authusers login ON login.Id=worker.ReportingManagerUserId AND login.IsActive=TRUE
    AND (login.ClientId=worker.ClientId OR (login.ClientId IS NULL AND (login.ClientAccessMode='Legacy'
        OR EXISTS(SELECT 1 FROM authuser_clients assigned WHERE assigned.UserId=login.Id AND assigned.ClientId=worker.ClientId))))
    AND (COALESCE(login.EmployeeId, 0)=0 OR EXISTS(SELECT 1 FROM employees linked WHERE linked.Id=login.EmployeeId AND linked.ClientId=worker.ClientId))
LEFT JOIN employees person ON person.ClientId=worker.ClientId AND person.Id=CASE
    WHEN COALESCE(worker.ReportingManagerUserId, 0)>0 THEN login.EmployeeId ELSE worker.ReportingManagerId END
    AND (login.Id IS NOT NULL OR person.IsActive=TRUE)
LEFT JOIN employeepersonaldetails personal ON personal.EmployeeId=person.Id
LEFT JOIN worklocations location ON location.Id=person.WorkLocationId AND location.ClientId=worker.ClientId
WHERE worker.Id=@EmployeeId AND worker.ClientId=@ClientId AND (login.Id IS NOT NULL OR person.Id IS NOT NULL)
""" + (transaction is null ? "" : " FOR UPDATE"), new { EmployeeId = sourceEmployeeId, ClientId = clientId }, transaction, cancellationToken: token));
        if (manager is null) return null;
        manager.Email = ExcelPayslipRepository.TryEmail(manager.Email, out var email) ? email
            : ExcelPayslipRepository.TryEmail(manager.EmployeeEmail, out email) ? email : "";
        if (manager.DisplayName.Length == 0) manager.DisplayName = manager.Email.Length > 0 ? manager.Email : "Reporting manager";
        return manager;
    }

    private static async Task RequireReportingManagerScopeAsync(MySqlConnection db, CommunicationMailboxScope scope, MySqlTransaction? transaction)
    {
        var manager = await ReadReportingManagerProfileAsync(db, scope.ManagerSourceEmployeeId, scope.ClientId, transaction);
        if (manager is null || manager.MailboxId != scope.Id || !string.Equals(manager.Email, scope.CandidateEmail, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException();
    }

    private static bool CanSendReportingManagerMail(AuthUser user, CommunicationMailboxScope scope) =>
        scope.CandidateEmail.Length > 0 && user.Permissions.Contains("employee.communication.send", StringComparer.OrdinalIgnoreCase);

    private static void RequireReportingManagerSend(AuthUser user, CommunicationMailboxScope? scope)
    {
        if (scope?.Type == "Manager" && !CanSendReportingManagerMail(user, scope)) throw new UnauthorizedAccessException();
    }

    internal static void ValidateReportingManagerRecipients(CommunicationMailboxScope? scope, SaveCommunicationMailboxDraft draft)
    {
        if (scope?.Type == "Manager" && (draft.To.Count != 1 || !string.Equals(draft.To[0], scope.CandidateEmail, StringComparison.OrdinalIgnoreCase)
            || draft.Cc.Count > 0 || draft.Bcc.Count > 0))
            throw new InvalidOperationException("Send this message to the selected reporting manager only.");
    }
}
