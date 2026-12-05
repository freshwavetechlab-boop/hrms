using System.Data;
using System.Globalization;
using Dapper;
using MySqlConnector;

namespace Payroll.API.Services;

internal static class DefaultPayrollAttendanceScope
{
    private const string Prefix = "default:";

    internal static string Key(int clientId) => Prefix + clientId.ToString(CultureInfo.InvariantCulture);

    internal static bool HasReservedPrefix(string? key) => key?.Trim().StartsWith(Prefix, StringComparison.OrdinalIgnoreCase) == true;

    internal static bool IsSelected(int clientId, string? key) =>
        clientId > 0 && string.Equals(Key(clientId), key?.Trim(), StringComparison.Ordinal);

    internal static string UnassignedSql(string employeeAlias) => $@"NOT EXISTS (
SELECT 1 FROM attendance_group_employees scoped_membership
JOIN attendance_groups scoped_policy ON scoped_policy.id=scoped_membership.attendance_group_id
AND scoped_policy.client_id={employeeAlias}.ClientId AND scoped_policy.is_active=TRUE
WHERE scoped_membership.employee_id={employeeAlias}.Id)";

    internal static string EligibleUnassignedSql(string employeeAlias, string periodExpression) =>
        $"({UnassignedSql(employeeAlias)} AND {EmployeeEmploymentRules.EligibleInPolicyCycle(employeeAlias, periodExpression)})";

    internal static Task<bool> IsActiveClientAsync(MySqlConnection db, IDbTransaction? tx, int clientId) =>
        db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@ClientId AND IsActive=TRUE)", new { ClientId = clientId }, tx);

    internal static async Task RequireActiveClientAsync(MySqlConnection db, IDbTransaction? tx, int clientId)
    {
        if (!await IsActiveClientAsync(db, tx, clientId))
            throw new InvalidOperationException("The active client is unavailable.");
    }
}
