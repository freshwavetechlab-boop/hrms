using Dapper;
using MySqlConnector;

namespace Payroll.API.Repositories;

public partial class EssMssRepository
{
    internal const string DefaultRegularizationCode = "ESS_ATTENDANCE_REGULARIZATION";
    private const string DefaultRegularizationName = "Attendance regularization";
    private const string SystemRegularizationDescription = "ESS system request type for attendance corrections.";

    private const string CustomRegularizationTypes = """
        FROM leave_types l JOIN leave_type_policies p ON p.leave_type_id=l.id
        WHERE l.client_id=@ClientId AND l.is_active=TRUE AND p.attendance_action='Mark as present'
            AND l.code<>@DefaultCode
        """;

    private static async Task<bool> ResolveDefaultRegularizationTypeAsync(MySqlConnection db, MySqlTransaction tx, int clientId)
    {
        // The caller holds the client lock before the employee lock. This serializes first use
        // with other regularization submissions and the reporting-manager workflow setting.
        var args = new { ClientId = clientId, DefaultCode = DefaultRegularizationCode, Name = DefaultRegularizationName, Description = SystemRegularizationDescription };
        var saved = await db.QuerySingleOrDefaultAsync<(int Id, string? Description, string Type, bool IsActive, string? Action)>("""
            SELECT l.id,l.description,l.type,l.is_active,p.attendance_action
            FROM leave_types l LEFT JOIN leave_type_policies p ON p.leave_type_id=l.id
            WHERE l.client_id=@ClientId AND l.code=@DefaultCode FOR UPDATE
            """, args, tx);
        if (saved.Id != 0)
            return saved.Description == SystemRegularizationDescription && saved.Type == "Unpaid" && saved.IsActive && saved.Action == "Mark as present";

        var id = await db.ExecuteScalarAsync<int>("""
            INSERT INTO leave_types (client_id,name,code,type,description,is_active)
            VALUES (@ClientId,@Name,@DefaultCode,'Unpaid',@Description,TRUE);
            SELECT LAST_INSERT_ID();
            """, args, tx);
        await db.ExecuteAsync("""
            INSERT INTO leave_type_policies (leave_type_id,allow_half_day,attendance_action,allow_past_dates,effective_from)
            VALUES (@Id,TRUE,'Mark as present',TRUE,'1900-01-01');
            INSERT INTO leave_type_applicability (leave_type_id,applicability_mode) VALUES (@Id,'All employees');
            """, new { Id = id }, tx);
        return true;
    }
}
