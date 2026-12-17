using Dapper;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    public async Task<MonthlyOvertimeState> SaveMonthlyOvertimeAsync(MonthlyOvertimeChange request)
    {
        if (request.ClientId <= 0 || !MonthlyPayrollCalendar.TryGetDays(request.Month, out _)
            || request.Enabled.HasValue == request.EmployeeId.HasValue
            || !MonthlyOvertime.ValidHours(request.Hours ?? 0, request.Month))
            throw new InvalidOperationException("Select a client and month, and enter valid overtime hours with up to two decimals.");
        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        if (await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@ClientId AND IsActive=TRUE FOR UPDATE", request, tx) is null)
            throw new InvalidOperationException("Select an active client.");
        var state = await MonthlyOvertime.ReadAsync(db, tx, request.ClientId, request.Month, locked: true);
        var ids = state.Hours.Keys.ToArray();
        if (request.EmployeeId is { } id)
        {
            if (!state.Enabled) throw new InvalidOperationException("Enable overtime for this month before saving hours.");
            if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM employees e WHERE e.Id=@EmployeeId AND e.ClientId=@ClientId AND "
                + EmployeeEmploymentRules.EligibleInPolicyCycle("e", "@Month") + ")", request, tx))
                throw new InvalidOperationException("This employee is outside the selected attendance period.");
            if (state.Hours.GetValueOrDefault(id) != (request.ExpectedHours ?? 0))
                throw new InvalidOperationException("These overtime hours changed. Refresh attendance before editing again.");
            ids = [id];
        }
        else if (state.Enabled == request.Enabled) return state;

        var locked = await CanonicalMonthlyPayrollLockAsync(db, tx, request.ClientId, request.Month, ids);
        if (locked.HasValue) throw new InvalidOperationException($"Payroll #{locked} already covers this attendance. Reopen the run before changing overtime.");
        if (request.EmployeeId is { } employeeId)
        {
            if (request.Hours is > 0) state.Hours[employeeId] = request.Hours.Value;
            else state.Hours.Remove(employeeId);
        }
        else state = state with { Enabled = request.Enabled!.Value };
        await MonthlyOvertime.WriteAsync(db, tx, state);
        await tx.CommitAsync();
        return state;
    }
}
