using System.Data;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    private sealed record SplitContext(ManualLocationAttendanceDocument Document, List<WorkLocation> Locations,
        string Source, string Version, string Remarks, EmployeeMonthlyAttendance Attendance);

    private static async Task<SplitContext> ReadSplitContextAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, int employeeId, string month, bool writing)
    {
        ManualLocationAttendance.CalendarDays(month);
        if (clientId <= 0 || employeeId <= 0) throw new InvalidOperationException("Select a client and employee.");
        var scope = new { clientId, employeeId, month };
        if (writing && await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId AND IsActive=1 FOR UPDATE", scope, tx) is null)
            throw new InvalidOperationException("Select an active client.");
        var row = await db.QuerySingleOrDefaultAsync<EmployeeMonthlyAttendance>("""
            SELECT e.Id EmployeeId, COALESCE(a.source_type,'Monthly') SourceType, COALESCE(a.remarks,'') Remarks,
                   a.working_days WorkingDays, a.present_days PresentDays, a.payable_days PayableDays
            FROM employees e LEFT JOIN employee_monthly_attendance a
              ON a.client_id=e.ClientId AND a.employee_id=e.Id AND a.attendance_month=@month
            WHERE e.ClientId=@clientId AND e.Id=@employeeId
            """ + (writing ? " FOR UPDATE" : ""), scope, tx)
            ?? throw new InvalidOperationException("Select an employee belonging to this client.");
        var doc = await ManualLocationAttendance.ReadAsync(db, tx, clientId, month);
        if (doc.Rows.Any(r => r.EmployeeId == employeeId) ||
            row.SourceType is not ("Monthly" or SalaryDivisorRules.OverrideSource or "MonthlySplit"))
            throw new InvalidOperationException("This employee has date-wise or reviewed attendance. Use its original attendance screen.");
        if ((row.SourceType == "MonthlySplit") != doc.MonthlySplits.ContainsKey(employeeId))
            throw new InvalidOperationException("The monthly attendance and saved split disagree. Review them before continuing.");
        var locations = (await db.QueryAsync<WorkLocation>(
            "SELECT Id,Name,State FROM worklocations WHERE ClientId=@clientId AND IsActive=1 ORDER BY Name,Id", scope, tx)).AsList();
        var version = FormattableString.Invariant($"{clientId}/{employeeId}/{month}/{doc.Revision}/{row.SourceType}/{row.WorkingDays}/{row.PresentDays}/{row.PayableDays}");
        return new(doc, locations, row.SourceType, version, row.Remarks ?? "", row);
    }

    public async Task<object> GetMonthlySplitAsync(int clientId, int employeeId, string month)
    {
        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true);
        var ctx = await ReadSplitContextAsync(db, tx, clientId, employeeId, month, false);
        return new { ctx.Version, locations = ctx.Locations.Select(l => new { l.Id, l.Name, l.State }),
            rows = ctx.Document.MonthlySplits.GetValueOrDefault(employeeId)?.Rows ?? [] };
    }

    internal static decimal ValidateMonthlySplit(MonthlySplitRequest request, IEnumerable<int> activeLocations)
    {
        if (request.PayrollDays is < 1 or > 31 || request.Rows is not { Count: >= 2 and <= 50 }
            || request.Rows.Any(r => r is null || r.PayableDays <= 0 || r.PayableDays > request.PayrollDays
                || decimal.Round(r.PayableDays, 2) != r.PayableDays)
            || request.Rows.Select(r => r.WorkLocationId).Intersect(activeLocations).Count() != request.Rows.Count)
            throw new InvalidOperationException("Choose at least two distinct active work locations and enter positive days with up to two decimals.");
        var days = request.Rows.Sum(r => r.PayableDays);
        if (days > request.PayrollDays) throw new InvalidOperationException("Combined payable days exceed the payroll divisor.");
        return days;
    }

    public async Task<object> ReviewMonthlySplitAsync(MonthlySplitRequest request, PayRunRepository payroll, int userId, bool save, CancellationToken token)
    {
        await using var db = CreateConnection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: !save, token);
        var id = request.EmployeeId;
        var ctx = await ReadSplitContextAsync(db, tx, request.ClientId, id, request.Month, save);
        var doc = ctx.Document;
        if (ctx.Version != request.Version)
            throw new InvalidOperationException("Attendance changed. Reopen Split Location to see the current values.");
        var prior = doc.MonthlySplits.GetValueOrDefault(id);
        var locked = await CanonicalMonthlyPayrollLockAsync(db, tx, request.ClientId, request.Month, [id]);
        if (locked.HasValue) throw new InvalidOperationException($"Payroll #{locked} already covers this employee and month.");
        if (save && request.Rows is { Count: 0 } && prior is not null)
        {
            var error = await WeeklyOffAttendanceService.ValidateMonthlyChangesAsync(db, tx, request.ClientId, [id], request.Month);
            if (error is not null) throw new InvalidOperationException(error);
            doc.MonthlySplits.Remove(id);
            await db.ExecuteAsync("""
                UPDATE employee_monthly_attendance SET source_type=@PreviousSource
                WHERE client_id=@ClientId AND employee_id=@EmployeeId AND attendance_month=@Month AND source_type='MonthlySplit'
                """, new { prior.PreviousSource, request.ClientId, request.EmployeeId, request.Month }, tx);
        }
        else
        {
            var days = ValidateMonthlySplit(request, ctx.Locations.Select(l => l.Id));
            var split = new MonthlyLocationSplit(request.PayrollDays, request.Rows, prior?.PreviousSource ?? ctx.Source);
            var preview = await payroll.PreviewMonthlySplitAsync(db, tx, request, split.Inputs(), days, token);
            if (!save) return new { monthlySplit = preview };
            var monthly = new SaveMonthlyAttendanceRequest
            {
                ClientId = request.ClientId, Month = request.Month, AllowBeforeJoiningDate = request.AllowBeforeJoiningDate,
                Rows = [new() { EmployeeId = id, WorkingDays = request.PayrollDays, PresentDays = days,
                    PayableDays = days, Remarks = ctx.Remarks }]
            };
            var error = await WriteMonthlyAttendanceAsync(db, tx, monthly, userId, split);
            if (error is not null) throw new InvalidOperationException(error);
            doc.MonthlySplits[id] = split;
        }
        doc.Revision++;
        doc.UpdatedAt = DateTime.UtcNow;
        doc.UpdatedBy = userId;
        await ClientModuleSettings.WriteVerifiedAsync(db, tx, request.ClientId, ManualLocationAttendance.ModuleCode(request.Month), JsonSerializer.Serialize(doc));
        await tx.CommitAsync(token);
        return new { saved = true };
    }
}
