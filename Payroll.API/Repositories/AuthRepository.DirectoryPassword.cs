using Dapper;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AuthRepository
{
    // Both directories act on one client-owned login, even when its employee has additional roles.
    internal const string DirectoryPasswordTargetSql = """
        u.IsActive=TRUE AND u.ClientId=@ClientId AND u.Id<>@ActorId AND u.ClientAccessMode='Legacy'
        AND EXISTS(SELECT 1 FROM authusers actor JOIN authuserroles ar ON ar.UserId=actor.Id JOIN authroles r ON r.Id=ar.RoleId
                   WHERE actor.Id=@ActorId AND actor.IsActive=TRUE AND actor.MustChangePassword=FALSE
                   AND actor.ClientId IS NULL AND actor.ClientAccessMode='Legacy' AND r.Code='super_admin')
        AND NOT EXISTS(SELECT 1 FROM authuser_clients uc WHERE uc.UserId=u.Id AND uc.ClientId<>@ClientId)
        AND NOT EXISTS(SELECT 1 FROM authuserroles ur JOIN authroles r ON r.Id=ur.RoleId
                       WHERE ur.UserId=u.Id AND r.Code='super_admin')
        """;

    internal async Task<string?> ResetDirectoryPasswordAsync(int clientId, int id, int actorId, bool reportingManager, string password)
    {
        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
        var scope = reportingManager
            ? $"u.Id=@Id AND {EmployeeRepository.ReportingManagerEligibleSql}"
            : $"""
              u.EmployeeId=@Id AND u.IsActive=TRUE AND EXISTS(SELECT 1 FROM employees e
              WHERE e.Id=@Id AND e.ClientId=@ClientId AND {EmployeeEmploymentRules.EligibleOn("e", "@Today")})
              """;
        var targets = (await db.QueryAsync<(int UserId, int? EmployeeId, bool Allowed)>($"""
            SELECT u.Id,u.EmployeeId,({DirectoryPasswordTargetSql}) Allowed FROM authusers u
            WHERE {scope} AND EXISTS(SELECT 1 FROM clients c WHERE c.Id=@ClientId AND c.IsActive=TRUE)
            ORDER BY u.Id LIMIT 2 FOR UPDATE
            """, new { id, clientId, actorId, Today = EmployeeEmploymentRules.Today }, tx)).AsList();
        if (targets.Count == 0)
            return reportingManager ? "This reporting-manager login is no longer available for this client."
                : "No active login is linked to this employee for this client.";
        if (targets.Count > 1) return "Multiple active logins are linked to this employee. Review their accounts in Security.";
        var target = targets[0];
        if (!target.Allowed) return "This account cannot be reset here. Review its access in Security.";
        await db.ExecuteAsync("""
            UPDATE authusers SET PasswordHash=@PasswordHash, MustChangePassword=FALSE WHERE Id=@UserId;
            UPDATE authsessions SET RevokedAt=UTC_TIMESTAMP() WHERE UserId=@UserId AND RevokedAt IS NULL;
            """, new { target.UserId, PasswordHash = HashPassword(password) }, tx);
        if (await CommunicationRepository.MailTableExistsAsync(db, "auth_ess_activation_challenges", tx))
            await db.ExecuteAsync("""
                UPDATE auth_ess_activation_challenges SET ConsumedAtUtc=UTC_TIMESTAMP(6)
                WHERE ConsumedAtUtc IS NULL AND (UserId=@UserId OR EmployeeId=@EmployeeId)
                """, new { target.UserId, target.EmployeeId }, tx);
        await tx.CommitAsync();
        return null;
    }
}
