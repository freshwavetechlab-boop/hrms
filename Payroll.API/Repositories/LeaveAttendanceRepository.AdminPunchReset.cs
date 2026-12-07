using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    // The existing queue status carries the server-authenticated origin until the worker commits.
    private const string StagedAdminAbsencePrefix = "AdminAbsentReset:";

    private static bool IsExplicitAbsence(string? status) =>
        string.Equals(status?.Trim(), "A", StringComparison.OrdinalIgnoreCase)
        || string.Equals(status?.Trim(), "Absent", StringComparison.OrdinalIgnoreCase);

    private static string? ManualEditRemarks(string? remarks) =>
        remarks?.Trim() == EssMssRepository.AdminPunchResetRemarks ? "Attendance Review edit" : remarks;

    private static async Task<List<AttendanceBatchStagedRow>> ApplyAdminAbsencePunchResetsAsync(MySqlConnection db,
        MySqlTransaction tx, int clientId, IReadOnlyList<AttendanceBatchStagedRow> rows)
    {
        var now = EssMssRepository.AttendanceNow();
        var candidates = rows.Where(row => row.ReopenPunchActorId > 0 && row.Status == "A"
            && (row.AttendanceDate == now.Date || row.AttendanceDate == now.Date.AddDays(-1))).ToList();
        if (candidates.Count == 0) return [];

        var resolver = await AttendanceShiftResolver.LoadAsync(db, tx, clientId);
        var reopened = new List<AttendanceBatchStagedRow>();
        foreach (var row in candidates)
        {
            var employeeId = row.EmployeeId;
            var date = row.AttendanceDate;
            if (resolver.ResolvePunch(employeeId, now).Date != date) continue;
            if (await EssMssRepository.IsLeavePeriodLockedAsync(db, tx, clientId, employeeId, date, date))
                throw new InvalidOperationException("This attendance date is already locked by payroll.");
            var bounds = resolver.Bounds(employeeId, date);
            await EssMssRepository.SupersedePunchesForAdminResetAsync(db, tx, clientId, employeeId, bounds, row.ReopenPunchActorId);
            reopened.Add(row);
        }
        return reopened;
    }
}
