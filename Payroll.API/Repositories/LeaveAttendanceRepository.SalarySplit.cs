using System.Data;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    // Keep salary amounts out of the attendance permission scope. Only expose
    // the dates and stable history keys needed to allocate the existing total.
    private static async Task AttachSalarySplitsAsync(MySqlConnection db, MySqlTransaction? tx, int clientId,
        string month, List<EmployeeMonthlyAttendance> employees, ManualLocationAttendanceDocument? document = null,
        Dictionary<int, AttendanceSalaryDivisor>? datedDivisors = null)
    {
        var ranges = employees.ToDictionary(e => e.EmployeeId, e => MonthlyPayrollCalendar.CycleRange(
            month, e.AttendanceCycleStartDay ?? 1, e.AttendanceCycleEndDay ?? 31));
        var first = ranges.Values.Min(r => r.Start);
        var last = ranges.Values.Max(r => r.End);
        var profiles = (await db.QueryAsync<(int EmployeeId, long Id, DateTime Start, DateTime? End, string Action)>("""
            SELECT EmployeeId, Id, EffectiveFrom, EffectiveTo, ActionType
            FROM employee_it0008_basic_pay
            WHERE ClientId=@clientId AND EmployeeId IN @ids AND EffectiveFrom<=@last
              AND (EffectiveTo IS NULL OR (EffectiveTo>=EffectiveFrom AND EffectiveTo>=@first))
            ORDER BY EmployeeId, EffectiveFrom, Id
            """ + (tx is null ? "" : " FOR UPDATE"), new { clientId, ids = ranges.Keys.ToArray(), first, last }, tx))
            .Where(p => p.Start <= ranges[p.EmployeeId].End && !(p.End < ranges[p.EmployeeId].Start))
            .GroupBy(p => p.EmployeeId)
            .Where(g => g.Last().Action != "Closed Excel Salary" && g.Count(p => p.Action != "Closed Excel Salary") > 1)
            .ToDictionary(g => g.Key, g => g.Where(p => p.Action != "Closed Excel Salary").Select(p =>
            {
                var range = ranges[p.EmployeeId];
                return SalarySplitRules.Period(p.Id, p.Start > range.Start ? p.Start : range.Start,
                    p.End is { } end && end < range.End ? end : range.End);
            }).ToList());
        if (profiles.Count == 0) return;
        document ??= await ManualLocationAttendance.ReadAsync(db, tx, clientId, month);
        var dates = (await db.QueryAsync<(int EmployeeId, DateTime Day, decimal Units)>("""
            SELECT employee_id, attendance_date, payable_value FROM employee_daily_attendance
            WHERE client_id=@clientId AND employee_id IN @ids AND attendance_date BETWEEN @first AND @last
            """, new { clientId, ids = profiles.Keys.ToArray(), first, last }, tx))
            .Where(d => d.Day >= ranges[d.EmployeeId].Start && d.Day <= ranges[d.EmployeeId].End)
            .ToLookup(d => d.EmployeeId);
        foreach (var e in employees)
        {
            if (!profiles.TryGetValue(e.EmployeeId, out var periods)) continue;
            var scheduled = datedDivisors?.GetValueOrDefault(e.EmployeeId)?.ScheduledDates;
            var daily = dates[e.EmployeeId].Where(d => scheduled is null || scheduled.Contains(d.Day))
                .ToDictionary(d => DateOnly.FromDateTime(d.Day), d => d.Units);
            e.SalarySplit = SalarySplitRules.View(periods, e.PayableDays, daily,
                document.SalarySplits.GetValueOrDefault(e.EmployeeId), document.Revision,
                !MonthlyPayrollCalendar.IsManualMonthly(e.SourceType) || !e.PresentDays.HasValue && daily.Count > 0);
        }
    }

    public async Task SaveSalarySplitAsync(SaveSalarySplitRequest request, int actorId, CancellationToken token)
    {
        await using var db = CreateConnection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, token);
        var (clientId, id, month) = (request.ClientId, request.EmployeeId, request.Month);
        var ctx = await ReadSplitContextAsync(db, tx, clientId, id, month, true);
        var row = ctx.Attendance;
        var doc = ctx.Document;
        if (request.Rows is null || doc.Revision != request.Revision ||
            (row.PresentDays.HasValue ? row.PayableDays : (decimal?)null) != request.ExpectedPayable)
            throw new InvalidOperationException("Attendance changed. Refresh Monthly Attendance and reopen Salary Split.");
        var locked = await CanonicalMonthlyPayrollLockAsync(db, tx, clientId, month, [id]);
        if (locked.HasValue) throw new InvalidOperationException($"Payroll #{locked} already covers this employee and month.");
        var issue = await WeeklyOffAttendanceService.ValidateMonthlyChangesAsync(db, tx, clientId, [id], month);
        if (issue is not null) throw new InvalidOperationException(issue);
        var cycle = (await PayRunRepository.ReadEmployeePayrollCyclesAsync(db, tx, clientId, [id], month))[id];
        row.AttendanceCycleStartDay = (int)cycle.StartDay;
        row.AttendanceCycleEndDay = (int)cycle.EndDay;
        await AttachSalarySplitsAsync(db, tx, clientId, month, [row], doc);
        var view = row.SalarySplit ?? throw new InvalidOperationException("This payroll cycle needs at least two salary profiles.");
        if (view.Automatic) throw new InvalidOperationException("Salary Split is automatic for date-wise attendance.");
        if (request.Rows.Count == 0)
        {
            if (!doc.SalarySplits.Remove(id)) throw new InvalidOperationException("No saved Salary Split to clear.");
        }
        else
        {
            if (request.Rows.Any(r => r is null || r.PayableDays < 0 || r.PayableDays > SalaryDivisorRules.MaximumPayableUnits))
                throw new InvalidOperationException("Enter valid payable days for every salary profile.");
            var total = request.ExpectedPayable ?? request.Rows.Sum(r => r.PayableDays);
            var basis = (await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, clientId, month, [id])).GetValueOrDefault(id);
            SalarySplitRules.Validate(view.Rows.Select(p => p with { PayableDays = 0 }).ToList(), request.Rows,
                total, basis?.AllowPayableAbovePayrollDays == true);
            if (!row.PresentDays.HasValue)
            {
                // Only initialize a pending row. Existing present, LOP, divisor,
                // overtime and location allocations must not be rewritten.
                if (row.WorkingDays > 0 || ctx.Source == "MonthlySplit")
                    throw new InvalidOperationException("Review existing attendance before setting a salary split.");
                var monthly = new SaveMonthlyAttendanceRequest { ClientId = clientId, Month = month,
                    AllowBeforeJoiningDate = request.AllowBeforeJoiningDate,
                    Rows = [new() { EmployeeId = id, WorkingDays = request.PayrollDays, PresentDays = total,
                        PayableDays = total, Remarks = ctx.Remarks }] };
                var error = await WriteMonthlyAttendanceAsync(db, tx, monthly, actorId);
                if (error is not null) throw new InvalidOperationException(error);
            }
            doc.SalarySplits[id] = new(request.Rows);
        }
        doc.Revision++;
        doc.UpdatedBy = actorId;
        doc.UpdatedAt = DateTime.UtcNow;
        await ClientModuleSettings.WriteVerifiedAsync(db, tx, clientId, ManualLocationAttendance.ModuleCode(month), JsonSerializer.Serialize(doc));
        await tx.CommitAsync(token);
    }
}
