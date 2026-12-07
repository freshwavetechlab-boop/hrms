using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EssMssRepository
{
    private async Task<bool> SubmitPunchPairAsync(MySqlConnection db, MySqlTransaction tx, int clientId, int employeeId,
        int actor, int managerId, int workflowId, DateTime attendanceDate, ExistingAttendancePunch checkIn,
        long checkOutId, DateTime checkOut, string? reason)
    {
        var employee = await db.QuerySingleAsync<(string Code, string Name)>("""
            SELECT EmployeeCode,TRIM(CONCAT_WS(' ',FirstName,LastName)) FROM employees WHERE Id=@employeeId AND ClientId=@clientId
            """, new { employeeId, clientId }, tx);
        var payload = JsonSerializer.Serialize(new {
            clientId, employeeId, employeeCode = employee.Code, employeeName = employee.Name,
            attendanceDate = attendanceDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            checkIn = checkIn.CapturedAt, checkOut, checkInId = checkIn.Id, checkOutId, reason
        });
        var workflow = await new WorkflowRepository(configuration).StartInTransactionAsync(db, tx, new StartWorkflowRequest {
            WorkflowId = workflowId, ResourceType = ManagerAttendanceApproval.PunchResource,
            ResourceId = checkOutId.ToString(CultureInfo.InvariantCulture), PayloadJson = payload
        }, actor, expectedClientId: clientId, attendanceManagerId: managerId);
        if (workflow is null) return false;
        // A pre-existing accepted IN (e.g. from a machine) retains its original decision.
        await db.ExecuteAsync("""
            UPDATE employee_attendance_punches SET decision='AwaitingManager'
            WHERE id=@Id AND client_id=@clientId AND employee_id=@employeeId AND decision='AwaitingCheckOut'
            """, new { checkIn.Id, clientId, employeeId }, tx);
        return true;
    }

    internal static async Task ApplyPunchApprovalAsync(MySqlConnection db, MySqlTransaction tx, WorkflowInstance instance)
    {
        using var payload = JsonDocument.Parse(instance.PayloadJson);
        var data = payload.RootElement;
        var clientId = data.GetProperty("clientId").GetInt32();
        var employeeId = data.GetProperty("employeeId").GetInt32();
        var date = DateTime.ParseExact(data.GetProperty("attendanceDate").GetString()!, "yyyy-MM-dd", CultureInfo.InvariantCulture);
        var checkInId = data.GetProperty("checkInId").GetInt64();
        var checkOutId = data.GetProperty("checkOutId").GetInt64();
        var args = new { clientId, employeeId, date, checkInId, checkOutId, instance.Id };
        if (instance.ClientId != clientId || instance.ResourceId != checkOutId.ToString(CultureInfo.InvariantCulture))
            throw new AttendanceApprovalException("The approval does not match this attendance punch.");
        var status = await db.ExecuteScalarAsync<string>("SELECT Status FROM workflowinstances WHERE Id=@Id", args, tx);
        if (status is not ("Approved" or "Rejected" or "Sent Back")) return;
        var pendingIds = (await db.QueryAsync<long>("""
            SELECT id FROM employee_attendance_punches WHERE client_id=@clientId AND employee_id=@employeeId
            AND ((id=@checkInId AND action='CheckIn') OR (id=@checkOutId AND action='CheckOut'))
            AND decision='AwaitingManager' FOR UPDATE
            """, args, tx)).ToArray();
        if (!pendingIds.Contains(checkOutId)) throw new AttendanceApprovalException("This attendance submission has already been processed.");
        if (status == "Approved" && await IsLeavePeriodLockedAsync(db, tx, clientId, employeeId, date, date))
            throw new AttendancePeriodLockedException("This attendance date is already locked by payroll.");
        await db.ExecuteAsync("""
            UPDATE employee_attendance_punches
            SET decision=CASE WHEN @status='Approved' THEN IF(COALESCE(reason,'')='','Accepted','AcceptedWithReason')
                WHEN @status='Rejected' THEN 'ManagerRejected' ELSE 'ManagerSentBack' END
            WHERE client_id=@clientId AND employee_id=@employeeId AND decision='AwaitingManager'
            AND ((id=@checkInId AND action='CheckIn') OR (id=@checkOutId AND action='CheckOut'))
            """, new { clientId, employeeId, checkInId, checkOutId, status }, tx);
        if (status != "Approved") return;

        // HR may have saved a daily entry or approved a correction while the task was pending.
        var daily = await db.QueryFirstOrDefaultAsync<AttendanceDailyStateRow>("""
            SELECT status Status,COALESCE(remarks,'') Remarks,payable_value PayableValue,check_in_time CheckInTime,
                check_out_time CheckOutTime,total_hours TotalHours FROM employee_daily_attendance
            WHERE client_id=@clientId AND employee_id=@employeeId AND attendance_date=@date FOR UPDATE
            """, args, tx);
        var reopened = daily is not null && IsReopenedPunchDay(daily.Status, daily.Remarks);
        if (daily is not null && !reopened && !daily.Remarks.StartsWith("Mobile Punch", StringComparison.Ordinal)
            && !daily.Remarks.StartsWith("Machine attendance:", StringComparison.Ordinal)) return;
        var resolver = await AttendanceShiftResolver.LoadAsync(db, tx, clientId, employeeId);
        var bounds = resolver.Bounds(employeeId, date);
        var checkIn = data.GetProperty("checkIn").GetDateTime();
        var checkOut = data.GetProperty("checkOut").GetDateTime();
        var settings = resolver.Resolve(employeeId, date);
        if (settings.ResolutionError is not null || checkIn < bounds.Start || checkOut >= bounds.End)
            throw new AttendanceApprovalException("The shift for this date changed. Review the attendance in Attendance Review.");
        var rules = (await AttendanceIntegrationRepository.ReadAsync(db, tx, clientId)).Rules;
        if (daily is not null && !reopened)
        {
            // A manual edit may retain the generated remark. Only replace a row that still
            // matches the attendance derived from the punches accepted before this decision.
            var prior = await CalculateRecordedPunchesAsync(db, tx, clientId, employeeId, date, settings, rules, bounds, pendingIds);
            if (daily.Status != (prior.Payable > 0 ? "Present" : "A") || daily.PayableValue != prior.Payable
                || daily.CheckInTime != prior.CheckIn || daily.CheckOutTime != prior.CheckOut || daily.TotalHours != prior.Hours) return;
        }
        await ProjectRecordedPunchesAsync(db, tx, clientId, employeeId, date, settings, rules, "Mobile Punch:", bounds);
    }
}
