using System.Data;
using System.Text.Json;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

public sealed record MonthlyOvertimeState(int ClientId, string Month, bool Enabled, Dictionary<int, decimal> Hours)
{
    // Hours is the approved total read by payroll. Older records are entirely manual.
    public Dictionary<int, decimal> ImportedHours { get; init; } = [];

    public void SetApprovedTotal(int employeeId, decimal total)
    {
        if (total <= 0)
        {
            Hours.Remove(employeeId);
            ImportedHours.Remove(employeeId);
            return;
        }
        Hours[employeeId] = total;
        if (ImportedHours.GetValueOrDefault(employeeId) > total) ImportedHours[employeeId] = total;
    }
}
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
            || state.Hours.Any(entry => entry.Key <= 0 || entry.Value <= 0 || !ValidHours(entry.Value, month))
            || state.ImportedHours is null || state.ImportedHours.Any(entry => entry.Value <= 0
                || entry.Value > state.Hours.GetValueOrDefault(entry.Key) || !ValidHours(entry.Value, month)))
            throw new InvalidOperationException("The saved monthly overtime does not match this client and period.");
        return state;
    }

    internal static bool ValidHours(decimal hours, string month) => MonthlyPayrollCalendar.TryGetDays(month, out var days)
        && hours >= 0 && hours <= days * 24 && decimal.Round(hours, 2) == hours;

    // Replace only the previously imported portion, retaining any manually approved hours.
    internal static (MonthlyOvertimeState? State, string? Error) PrepareImport(MonthlyOvertimeState saved,
        IReadOnlyList<EmployeeMonthlyAttendance> rows, Func<EmployeeMonthlyAttendance, decimal?> resolveShift)
    {
        var hours = new Dictionary<int, decimal>(saved.Hours);
        var imported = new Dictionary<int, decimal>(saved.ImportedHours);
        var reviewed = new HashSet<int>();
        var removedImport = false;
        if (!MonthlyPayrollCalendar.TryGetDays(saved.Month, out var days))
            return (null, "Select a valid attendance month.");
        foreach (var row in rows)
        {
            // On a policy switch, remove only the hours previously converted from Excel.
            if (row.AllowPayableAbovePayrollDays && row.PayableDays > row.WorkingDays
                && imported.Remove(row.EmployeeId, out var previous))
            {
                var remaining = hours[row.EmployeeId] - previous;
                if (remaining > 0) hours[row.EmployeeId] = remaining;
                else hours.Remove(row.EmployeeId);
                removedImport = true;
            }
            if (row.OvertimeImport is not { } input) continue;
            reviewed.Add(row.EmployeeId);
            if (row.OvertimeEnabled != saved.Enabled || saved.Hours.GetValueOrDefault(row.EmployeeId) != input.ExpectedHours)
                return (null, $"Employee {row.EmployeeId}: overtime changed. Refresh attendance and review the upload again.");
            if (row.PayableDays != row.WorkingDays || input.PayableDays <= row.WorkingDays || decimal.Round(input.PayableDays, 2) != input.PayableDays)
                return (null, $"Employee {row.EmployeeId}: review payroll days and extra payable days.");
            var shift = resolveShift(row);
            if (shift is null or <= 0)
                return (null, $"Employee {row.EmployeeId}: one consistent shift duration is required to convert extra days to overtime.");
            var extraDays = input.PayableDays - row.WorkingDays;
            if (extraDays > (days * 24m + 0.005m) / shift.Value)
                return (null, $"Employee {row.EmployeeId}: extra payable days exceed the monthly overtime limit.");
            var converted = decimal.Round(extraDays * shift.Value, 2, MidpointRounding.AwayFromZero);
            var manual = input.ExpectedHours - saved.ImportedHours.GetValueOrDefault(row.EmployeeId);
            var total = manual + converted;
            if (converted <= 0 || !ValidHours(total, saved.Month) || converted != input.ConvertedHours || total != input.Hours)
                return (null, $"Employee {row.EmployeeId}: review the extra payable days and policy shift hours. Refresh attendance and try again.");
            imported[row.EmployeeId] = converted;
            hours[row.EmployeeId] = total;
        }
        if (reviewed.Count == 0 && !removedImport) return (null, null);
        if (!saved.Enabled && reviewed.Count > 0 && hours.Keys.Any(id => !reviewed.Contains(id)))
            return (null, "Overtime is off with saved hours for other employees. Review those hours and enable Calculate overtime before importing.");
        return (saved with { Enabled = saved.Enabled || reviewed.Count > 0, Hours = hours, ImportedHours = imported }, null);
    }

    internal static Task WriteAsync(MySqlConnection db, IDbTransaction tx, MonthlyOvertimeState state) =>
        ClientModuleSettings.WriteVerifiedAsync(db, tx, state.ClientId, Key(state.Month), JsonSerializer.Serialize(state), state.Enabled);
}
