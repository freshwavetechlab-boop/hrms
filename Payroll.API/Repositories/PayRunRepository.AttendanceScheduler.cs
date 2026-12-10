using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    internal Task<PayRun?> QueueAttendancePayrollAsync(int clientId, string payPeriod, DateOnly cycleEnd,
        AttendancePayrollOccurrencePolicy policy, LeaveAttendanceRepository attendanceRepository, string performedBy)
    {
        var groupIds = policy.GroupIds.ToList();
        PayrollLocationAttendancePlan.ValidateScope(clientId, payPeriod, groupIds);
        var request = new CreatePayRunRequest
        {
            ClientId = clientId,
            PayPeriod = payPeriod,
            PayDate = cycleEnd,
            TotalWorkingDays = DateTime.DaysInMonth(cycleEnd.Year, cycleEnd.Month),
            AttendanceGroupId = groupIds[0],
            AttendanceGroupIds = groupIds,
            AttendancePolicyBatchId = policy.PolicyBatchId,
            RunName = "Regular payroll · Scheduled",
            Reason = "Scheduled at the attendance policy cycle end."
        };
        return QueueCoreAsync(request, performedBy, (db, tx) =>
            SelectScheduledEmployeesAsync(db, tx, request, attendanceRepository));
    }

    private static async Task<List<int>> SelectScheduledEmployeesAsync(MySqlConnection db, MySqlTransaction tx,
        CreatePayRunRequest request, LeaveAttendanceRepository attendanceRepository)
    {
        var groups = (await db.QueryAsync<ScheduledAttendanceGroup>(@"
SELECT id AS Id, attendance_cycle_start_day AS StartDay, attendance_cycle_end_day AS EndDay
FROM attendance_groups WHERE client_id=@ClientId AND is_active=TRUE
AND COALESCE(NULLIF(TRIM(policy_batch_id),''), CONCAT('group:',id))=@AttendancePolicyBatchId",
            new { request.ClientId, request.AttendancePolicyBatchId }, tx)).ToArray();
        if (!groups.Select(group => group.Id).ToHashSet().SetEquals(request.AttendanceGroupIds)
            || groups.Length == 0 || DateOnly.FromDateTime(groups.Max(group => CycleRangeFor(request.PayPeriod, group.StartDay, group.EndDay).End)) != request.PayDate)
            throw new InvalidOperationException("Attendance policy scope or cycle end changed after this occurrence was scheduled.");

        var employeeIds = (await db.QueryAsync<int>(@"
SELECT DISTINCT e.Id FROM employees e
JOIN attendance_group_employees m ON m.employee_id=e.Id
WHERE e.ClientId=@ClientId AND m.attendance_group_id IN @AttendanceGroupIds AND "
            + EmployeeEmploymentRules.EligibleInPolicyCycle("e", "@PayPeriod"),
            new { request.ClientId, request.AttendanceGroupIds, request.PayPeriod }, tx)).ToHashSet();
        if (employeeIds.Count == 0) return [];

        var cycleStart = groups.Min(group => CycleRangeFor(request.PayPeriod, group.StartDay, group.EndDay).Start);
        var pendingRegularization = await db.QueryAsync<int>(@"
SELECT DISTINCT r.EmployeeId FROM essleaverequests r
JOIN leave_types t ON t.Id=r.LeaveTypeId AND t.client_id=r.ClientId
JOIN leave_type_policies p ON p.leave_type_id=t.Id AND p.attendance_action='Mark as present'
WHERE r.ClientId=@ClientId AND r.EmployeeId IN @EmployeeIds AND r.Status IN ('Pending Approval','Sent Back')
AND r.FromDate<=@CycleEnd AND r.ToDate>=@CycleStart",
            new { request.ClientId, EmployeeIds = employeeIds.ToArray(), CycleStart = cycleStart, CycleEnd = request.PayDate.ToDateTime(TimeOnly.MinValue) }, tx);
        employeeIds.ExceptWith(pendingRegularization);
        if (employeeIds.Count == 0) return [];

        var location = await attendanceRepository.ReadPayrollLocationAttendanceAsync(db, tx, request.ClientId,
            request.PayPeriod, request.AttendancePolicyBatchId, request.AttendanceGroupIds);
        employeeIds.ExceptWith(location.Rows.Where(row => row.NativePart && (!row.Recorded || row.Issue.Length > 0))
            .Select(row => row.EmployeeId));
        if (employeeIds.Count == 0) return [];

        var attendance = await GetPayRunAttendanceCoreAsync(db, tx, request.ClientId, request.PayPeriod, null, null, usePolicyCycle: true);
        var divisors = await ReadAttendanceCycleDivisorsAsync(db, tx, request.ClientId, request.PayPeriod, employeeIds.ToArray());
        // Raw dated totals must cover the whole effective period before normalizing their divisor.
        var available = attendance.Where(row => employeeIds.Contains(row.EmployeeId)
            && (row.InputSource != "Legacy daily attendance" || divisors.TryGetValue(row.EmployeeId, out var days) && row.WorkingDays == days)).ToList();
        await ApplyAttendanceCycleDivisorsAsync(db, tx, request.ClientId, available, request.PayPeriod);
        var ready = available.Where(row => row is { WorkingDays: > 0 and <= 31, PayableDays: >= 0 }
            && (row.PresentDays is decimal present ? present >= 0 && present <= (row.ActualCycleDays ?? row.WorkingDays) : row.PayableOnlyEvidence is not null)
            && NativePayableUnits(row, AttendanceWorkingDays(row, request.TotalWorkingDays)) == row.PayableDays
            && string.IsNullOrWhiteSpace(row.PolicyError)).ToList();
        // The header can describe a shared cycle. Each employee keeps their own divisor in mixed scopes.
        if (ready.Count > 0 && ready.All(row => row.EffectivePolicyDivisor.HasValue && row.WorkingDays == ready[0].WorkingDays))
            request.TotalWorkingDays = (int)ready[0].WorkingDays;
        return ready.Select(row => row.EmployeeId).Order().ToList();
    }

    private sealed record ScheduledAttendanceGroup(int Id, int StartDay, int EndDay);
}
