using System.Data;
using System.Text.Json;
using MySqlConnector;

namespace Payroll.API.Services;

public sealed record MonthlyOvertimeState(int ClientId, string Month, bool Enabled, Dictionary<int, decimal> Hours);
public sealed record MonthlyOvertimeChange(int ClientId, string Month, bool? Enabled, int? EmployeeId, decimal? Hours, decimal? ExpectedHours);
internal sealed record PayrollOvertime(decimal Hours, decimal? ShiftHours);

internal static class MonthlyOvertime
{
    private static string Key(string month) => $"monthly-overtime:{month}";

    internal static async Task<MonthlyOvertimeState> ReadAsync(MySqlConnection db, IDbTransaction? tx, int clientId, string month, bool locked = false)
    {
        var saved = await ClientModuleSettings.ReadAsync(db, tx, clientId, Key(month), locked);
        if (saved is null) return new(clientId, month, false, []);
        var state = JsonSerializer.Deserialize<MonthlyOvertimeState>(saved.Json)
            ?? throw new InvalidOperationException("The saved monthly overtime could not be read.");
        if (state.ClientId != clientId || state.Month != month || state.Enabled != saved.Enabled || state.Hours is null
            || state.Hours.Any(entry => entry.Key <= 0 || entry.Value <= 0 || !ValidHours(entry.Value, month)))
            throw new InvalidOperationException("The saved monthly overtime does not match this client and period.");
        return state;
    }

    internal static bool ValidHours(decimal hours, string month) => MonthlyPayrollCalendar.TryGetDays(month, out var days)
        && hours >= 0 && hours <= days * 24 && decimal.Round(hours, 2) == hours;

    internal static Task WriteAsync(MySqlConnection db, IDbTransaction tx, MonthlyOvertimeState state) =>
        ClientModuleSettings.WriteVerifiedAsync(db, tx, state.ClientId, Key(state.Month), JsonSerializer.Serialize(state), state.Enabled);
}
