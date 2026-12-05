using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private const string SelfPhotoAccountFilter = """
        account.Id=@Id AND account.IsActive=TRUE AND account.MustChangePassword=FALSE
        AND account.ClientId<=>@ClientId AND COALESCE(account.EmployeeId,0)=COALESCE(@EmployeeId,0)
        """;

    private const string SelfPhotoEmployeeJoin = """
        JOIN employees employee ON employee.Id=account.EmployeeId AND employee.ClientId=account.ClientId AND employee.IsActive=TRUE
        JOIN employee_profile_photos photo ON photo.EmployeeId=employee.Id
        """;

    internal async Task<bool> HasAccountPhotoAsync(AuthUser actor, CancellationToken token)
    {
        await using var db = Connection();
        await db.OpenAsync(token);
        var condition = actor.EmployeeId is > 0
            ? $"{SelfPhotoEmployeeJoin} WHERE {SelfPhotoAccountFilter}"
            : $"WHERE {SelfPhotoAccountFilter} AND account.ProfilePhotoBytes IS NOT NULL AND account.ProfilePhotoContentType IS NOT NULL";
        try
        {
            return await db.ExecuteScalarAsync<bool>(new CommandDefinition(
                $"SELECT EXISTS(SELECT 1 FROM authusers account {condition})", SelfPhotoArguments(actor), cancellationToken: token));
        }
        catch (MySqlException error) when (IsEmployeePhotoStorageMissing(error) || IsReportingManagerPhotoStorageMissing(error))
        {
            return false;
        }
    }

    internal async Task<EmployeePhoto?> GetAccountPhotoAsync(AuthUser actor, CancellationToken token)
    {
        await using var db = Connection();
        await db.OpenAsync(token);
        var sql = actor.EmployeeId is > 0
            ? $"""
               SELECT photo.ImageBytes AS Bytes, photo.ContentType
               FROM authusers account {SelfPhotoEmployeeJoin}
               WHERE {SelfPhotoAccountFilter}
               """
            : $"""
               SELECT account.ProfilePhotoBytes AS Bytes, account.ProfilePhotoContentType AS ContentType
               FROM authusers account WHERE {SelfPhotoAccountFilter}
                 AND account.ProfilePhotoBytes IS NOT NULL AND account.ProfilePhotoContentType IS NOT NULL
               """;
        return await db.QuerySingleOrDefaultAsync<EmployeePhoto>(new CommandDefinition(
            sql, SelfPhotoArguments(actor), cancellationToken: token));
    }

    internal async Task<EmployeePhotoSaveResult> SaveAccountPhotoAsync(AuthUser actor, EmployeePhoto photo, bool replace, CancellationToken token)
    {
        await using var db = Connection();
        await db.OpenAsync(token);
        await using var transaction = await db.BeginTransactionAsync(token);
        // Lock the current account before choosing storage so a stale employee link cannot change another person's photo.
        var ownerId = await db.ExecuteScalarAsync<int?>(new CommandDefinition(
            $"SELECT account.Id FROM authusers account WHERE {SelfPhotoAccountFilter} FOR UPDATE",
            SelfPhotoArguments(actor), transaction, cancellationToken: token));
        if (!ownerId.HasValue) return EmployeePhotoSaveResult.Forbidden;

        EmployeePhotoSaveResult result;
        if (actor.EmployeeId is int employeeId && employeeId > 0)
        {
            if (actor.ClientId is not > 0) return EmployeePhotoSaveResult.Forbidden;
            result = await SaveEmployeePhotoCoreAsync(db, transaction, employeeId, actor.ClientId, true, photo, replace, token);
        }
        else result = await SaveAuthUserPhotoCoreAsync(db, transaction, ownerId.Value, photo, replace, token);

        if (result == EmployeePhotoSaveResult.Saved) await transaction.CommitAsync(token);
        return result;
    }

    private static object SelfPhotoArguments(AuthUser actor) => new { actor.Id, actor.ClientId, actor.EmployeeId };

    // Both callers have already locked and verified the standalone account.
    private static async Task<EmployeePhotoSaveResult> SaveAuthUserPhotoCoreAsync(MySqlConnection db, MySqlTransaction transaction,
        int userId, EmployeePhoto photo, bool replace, CancellationToken token)
    {
        var parameters = new { UserId = userId, photo.Bytes, photo.ContentType };
        var alreadyExists = await db.ExecuteScalarAsync<bool>(new CommandDefinition(
            "SELECT ProfilePhotoBytes IS NOT NULL AND ProfilePhotoContentType IS NOT NULL FROM authusers WHERE Id=@UserId",
            new { UserId = userId }, transaction, cancellationToken: token));
        if (alreadyExists && !replace) return EmployeePhotoSaveResult.AlreadyExists;
        if (!alreadyExists && replace) return EmployeePhotoSaveResult.PhotoNotFound;

        await db.ExecuteAsync(new CommandDefinition("""
            UPDATE authusers SET ProfilePhotoBytes=@Bytes, ProfilePhotoContentType=@ContentType
            WHERE Id=@UserId
            """, parameters, transaction, cancellationToken: token));
        return EmployeePhotoSaveResult.Saved;
    }
}
