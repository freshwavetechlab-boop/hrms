using Dapper;
using MySqlConnector;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    internal const string EmployeePhotoSchema = """
        CREATE TABLE IF NOT EXISTS employee_profile_photos (
            EmployeeId INT PRIMARY KEY,
            ContentType VARCHAR(32) NOT NULL,
            ImageBytes MEDIUMBLOB NOT NULL,
            CreatedAt DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            CONSTRAINT FK_employee_profile_photo_employee FOREIGN KEY (EmployeeId) REFERENCES employees(Id) ON DELETE CASCADE
        ) ENGINE=InnoDB;
        """;

    internal static bool IsEmployeePhotoStorageMissing(MySqlException error) =>
        error.Number == 1146 && error.Message.Contains("employee_profile_photos", StringComparison.OrdinalIgnoreCase);

    internal static async Task<bool> HasEmployeePhotoAsync(MySqlConnection db, int employeeId)
    {
        try
        {
            return await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM employee_profile_photos WHERE EmployeeId=@EmployeeId)",
                new { EmployeeId = employeeId });
        }
        catch (MySqlException error) when (IsEmployeePhotoStorageMissing(error)) { return false; }
    }

    internal async Task<EmployeePhoto?> GetEmployeePhotoAsync(int employeeId, int? clientId, bool activeOnly, CancellationToken cancellationToken)
    {
        await using var db = Connection();
        await db.OpenAsync(cancellationToken);
        return await db.QuerySingleOrDefaultAsync<EmployeePhoto>(new CommandDefinition("""
            SELECT photo.ImageBytes AS Bytes, photo.ContentType
            FROM employee_profile_photos photo
            JOIN employees e ON e.Id=photo.EmployeeId
            WHERE e.Id=@EmployeeId AND (@ClientId IS NULL OR e.ClientId=@ClientId)
              AND (@ActiveOnly=FALSE OR e.IsActive=TRUE)
            """, new { EmployeeId = employeeId, ClientId = clientId, ActiveOnly = activeOnly }, cancellationToken: cancellationToken));
    }

    internal async Task<EmployeePhotoSaveResult> SaveEmployeePhotoAsync(int employeeId, int? clientId, bool activeOnly,
        EmployeePhoto photo, bool replace, CancellationToken cancellationToken)
    {
        await using var db = Connection();
        await db.OpenAsync(cancellationToken);
        await using var transaction = await db.BeginTransactionAsync(cancellationToken);
        var result = await SaveEmployeePhotoCoreAsync(db, transaction, employeeId, clientId, activeOnly, photo, replace, cancellationToken);
        if (result == EmployeePhotoSaveResult.Saved) await transaction.CommitAsync(cancellationToken);
        return result;
    }

    private static async Task<EmployeePhotoSaveResult> SaveEmployeePhotoCoreAsync(MySqlConnection db, MySqlTransaction transaction,
        int employeeId, int? clientId, bool activeOnly, EmployeePhoto photo, bool replace, CancellationToken cancellationToken)
    {
        var owner = await db.ExecuteScalarAsync<int?>(new CommandDefinition("""
            SELECT Id FROM employees
            WHERE Id=@EmployeeId AND (@ClientId IS NULL OR ClientId=@ClientId)
              AND (@ActiveOnly=FALSE OR IsActive=TRUE)
            FOR UPDATE
            """, new { EmployeeId = employeeId, ClientId = clientId, ActiveOnly = activeOnly }, transaction, cancellationToken: cancellationToken));
        if (!owner.HasValue) return EmployeePhotoSaveResult.EmployeeNotFound;

        // Lock the employee until the photo is written so concurrent first uploads cannot replace it.
        var alreadyExists = await db.ExecuteScalarAsync<bool>(new CommandDefinition(
            "SELECT EXISTS(SELECT 1 FROM employee_profile_photos WHERE EmployeeId=@EmployeeId)",
            new { EmployeeId = employeeId }, transaction, cancellationToken: cancellationToken));
        if (alreadyExists && !replace) return EmployeePhotoSaveResult.AlreadyExists;
        if (!alreadyExists && replace) return EmployeePhotoSaveResult.PhotoNotFound;

        var sql = replace
            ? "UPDATE employee_profile_photos SET ContentType=@ContentType, ImageBytes=@Bytes WHERE EmployeeId=@EmployeeId"
            : "INSERT INTO employee_profile_photos (EmployeeId, ContentType, ImageBytes) VALUES (@EmployeeId, @ContentType, @Bytes)";
        await db.ExecuteAsync(new CommandDefinition(sql,
            new { EmployeeId = employeeId, photo.ContentType, photo.Bytes }, transaction, cancellationToken: cancellationToken));
        return EmployeePhotoSaveResult.Saved;
    }
}

internal sealed record EmployeePhoto(byte[] Bytes, string ContentType);
internal enum EmployeePhotoSaveResult { Saved, EmployeeNotFound, PhotoNotFound, AlreadyExists, ManagerChanged, Forbidden }
