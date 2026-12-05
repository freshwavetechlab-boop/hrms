using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    internal static bool IsReportingManagerPhotoStorageMissing(MySqlException error) =>
        error.Number == 1054 && (error.Message.Contains("ProfilePhotoBytes", StringComparison.OrdinalIgnoreCase)
            || error.Message.Contains("ProfilePhotoContentType", StringComparison.OrdinalIgnoreCase));

    internal async Task<bool> HasReportingManagerPhotoAsync(ReportingManagerMailboxProfile manager, CancellationToken token)
    {
        await using var db = Connection();
        await db.OpenAsync(token);
        if (manager.EmployeeId is { } employeeId) return await HasEmployeePhotoAsync(db, employeeId);
        if (manager.UserId is not { } userId) return false;
        try
        {
            return await db.ExecuteScalarAsync<bool>(new CommandDefinition("""
                SELECT EXISTS(SELECT 1 FROM authusers WHERE Id=@UserId AND IsActive=TRUE
                    AND (ClientId=@ClientId OR ClientId IS NULL) AND COALESCE(EmployeeId,0)=0
                    AND ProfilePhotoBytes IS NOT NULL AND ProfilePhotoContentType IS NOT NULL)
                """, new { UserId = userId, manager.ClientId }, cancellationToken: token));
        }
        catch (MySqlException error) when (IsReportingManagerPhotoStorageMissing(error)) { return false; }
    }

    internal async Task<bool> CanUploadReportingManagerPhotoAsync(AuthUser actor, ReportingManagerMailboxProfile manager, CancellationToken token)
    {
        if (!CanManageManagerPhoto(actor, manager.ClientId)) return false;
        if (manager.EmployeeId.HasValue) return true;
        if (manager.UserId is not { } userId) return false;
        await using var db = Connection();
        await db.OpenAsync(token);
        var owner = await ReadStandalonePhotoOwnerAsync(db, userId, null, token);
        return owner is not null && CanManageStandaloneManagerPhoto(actor, manager.ClientId, owner.ClientId);
    }

    internal async Task<EmployeePhoto?> GetReportingManagerPhotoAsync(ReportingManagerMailboxProfile manager, CancellationToken token)
    {
        if (manager.EmployeeId is { } employeeId)
            return await GetEmployeePhotoAsync(employeeId, manager.ClientId, false, token);
        if (manager.UserId is not { } userId) return null;
        await using var db = Connection();
        await db.OpenAsync(token);
        return await db.QuerySingleOrDefaultAsync<EmployeePhoto>(new CommandDefinition("""
            SELECT ProfilePhotoBytes AS Bytes, ProfilePhotoContentType AS ContentType
            FROM authusers WHERE Id=@UserId AND IsActive=TRUE
              AND (ClientId=@ClientId OR ClientId IS NULL) AND COALESCE(EmployeeId,0)=0
              AND ProfilePhotoBytes IS NOT NULL AND ProfilePhotoContentType IS NOT NULL
            """, new { UserId = userId, manager.ClientId }, cancellationToken: token));
    }

    internal async Task<EmployeePhotoSaveResult> SaveReportingManagerPhotoAsync(AuthUser actor, int sourceEmployeeId,
        ReportingManagerMailboxProfile expected, EmployeePhoto photo, bool replace, CancellationToken token)
    {
        if (!CanManageManagerPhoto(actor, expected.ClientId)) return EmployeePhotoSaveResult.Forbidden;
        await using var db = Connection();
        await db.OpenAsync(token);
        await using var transaction = await db.BeginTransactionAsync(token);
        var source = await db.ExecuteScalarAsync<int?>(new CommandDefinition(
            "SELECT Id FROM employees WHERE Id=@Id AND ClientId=@ClientId FOR UPDATE",
            new { Id = sourceEmployeeId, expected.ClientId }, transaction, cancellationToken: token));
        if (!source.HasValue) return EmployeePhotoSaveResult.ManagerChanged;

        // The assignment and account stay stable until the upload has been committed.
        if (expected.UserId is { } managerUserId)
            await db.ExecuteScalarAsync<int?>(new CommandDefinition("SELECT Id FROM authusers WHERE Id=@Id FOR UPDATE",
                new { Id = managerUserId }, transaction, cancellationToken: token));
        if (expected.EmployeeId is { } managerEmployeeId)
            await db.ExecuteScalarAsync<int?>(new CommandDefinition("SELECT Id FROM employees WHERE Id=@Id FOR UPDATE",
                new { Id = managerEmployeeId }, transaction, cancellationToken: token));

        var manager = await CommunicationRepository.ReadReportingManagerProfileAsync(db, sourceEmployeeId, expected.ClientId, transaction, token);
        if (manager is null || manager.UserId != expected.UserId || manager.EmployeeId != expected.EmployeeId)
            return EmployeePhotoSaveResult.ManagerChanged;

        EmployeePhotoSaveResult result;
        if (manager.EmployeeId is { } employeeId)
            result = await SaveEmployeePhotoCoreAsync(db, transaction, employeeId, manager.ClientId, false, photo, replace, token);
        else if (manager.UserId is { } userId)
        {
            var owner = await ReadStandalonePhotoOwnerAsync(db, userId, transaction, token);
            if (owner is null || !CanManageStandaloneManagerPhoto(actor, manager.ClientId, owner.ClientId))
                return EmployeePhotoSaveResult.Forbidden;
            result = await SaveAuthUserPhotoCoreAsync(db, transaction, userId, photo, replace, token);
        }
        else return EmployeePhotoSaveResult.ManagerChanged;
        if (result == EmployeePhotoSaveResult.Saved) await transaction.CommitAsync(token);
        return result;
    }

    private static bool CanManageManagerPhoto(AuthUser actor, int clientId) => actor.Id > 0 && actor.IsActive && !actor.MustChangePassword
        && actor.Permissions.Contains("employees.manage", StringComparer.OrdinalIgnoreCase) && SelectedClientAccess.Allows(actor, clientId)
        && (actor.ClientId is null || actor.ClientId == clientId);

    private static bool CanManageStandaloneManagerPhoto(AuthUser actor, int clientId, int? ownerClientId) => ownerClientId == clientId
        || (ownerClientId is null && SelectedClientAccess.IsUnrestrictedAdministrator(actor));

    private sealed record StandalonePhotoOwner(int? ClientId);

    private static Task<StandalonePhotoOwner?> ReadStandalonePhotoOwnerAsync(MySqlConnection db, int userId,
        MySqlTransaction? transaction, CancellationToken token) => db.QuerySingleOrDefaultAsync<StandalonePhotoOwner>(new CommandDefinition(
            "SELECT ClientId FROM authusers WHERE Id=@UserId AND IsActive=TRUE AND COALESCE(EmployeeId,0)=0",
            new { UserId = userId }, transaction, cancellationToken: token));
}
