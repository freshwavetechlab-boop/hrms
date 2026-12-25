using System.Data;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    public async Task<object> GetEmployeeDivisorsAsync(int clientId, string month, int? employeeId)
    {
        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true);
        var staff = (await db.QueryAsync<(int Id, string Code, string Name, string? Category, string? Location, int? Manual)>("""
            SELECT e.Id, e.EmployeeCode, TRIM(CONCAT_WS(' ',e.FirstName,e.LastName)),
                   NULLIF(JSON_UNQUOTE(JSON_EXTRACT(e.PersonalJson,'$.skillCategory')),'null'), w.Name,
                   CAST(a.working_days AS SIGNED)
            FROM employees e JOIN clients c ON c.Id=e.ClientId AND c.IsActive=1
            LEFT JOIN worklocations w ON w.Id=e.WorkLocationId AND w.ClientId=e.ClientId
            LEFT JOIN employee_monthly_attendance a ON a.client_id=e.ClientId AND a.employee_id=e.Id
                AND a.attendance_month=@month AND a.source_type=@manualSource
            WHERE e.ClientId=@clientId AND ((@employeeId IS NULL AND e.IsActive=1) OR e.Id=@employeeId)
            ORDER BY e.EmployeeCode
            """, new { clientId, month, employeeId, manualSource = SalaryDivisorRules.OverrideSource }, tx)).AsList();
        var ids = staff.Select(e => e.Id).ToArray();
        var settings = await AttendanceIntegrationRepository.ReadAsync(db, tx, clientId);
        var history = settings.EmployeeDivisors.ToLookup(p => p.EmployeeId);
        var custom = SalaryDivisorRules.EmployeePolicies(settings.EmployeeDivisors, month);
        var defaults = await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, clientId, month, ids, defaultsOnly: true);
        var specific = await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, clientId, month,
            ids.Where(id => custom.ContainsKey(id) || settings.EmployeeCycles.ContainsKey(id)).ToArray());
        var rows = staff.Select(e =>
        {
            var inherited = defaults.GetValueOrDefault(e.Id);
            var basis = specific.GetValueOrDefault(e.Id) ?? inherited;
            var profile = custom.GetValueOrDefault(e.Id);
            var cycles = settings.EmployeeCycles.GetValueOrDefault(e.Id) ?? [];
            var payableRules = settings.EmployeePayableRules.GetValueOrDefault(e.Id) ?? [];
            var cycle = SalaryDivisorRules.Cycle(cycles, month);
            return new
            {
                e.Id, e.Code, e.Name, e.Category, e.Location, e.Manual,
                defaultAllowPayableAbovePayrollDays = inherited?.AllowPayableAbovePayrollDays == true,
                allowPayableAbovePayrollDays = SalaryDivisorRules.PayableOverride(payableRules, month),
                payableHistory = payableRules.OrderByDescending(p => p.EffectiveMonth).ToArray(),
                inheritedDays = inherited?.Days, inheritedMode = inherited?.Mode, cycleDays = basis?.CycleDays,
                defaultStartDay = inherited?.StartDay, defaultEndDay = inherited?.EndDay,
                cycleStartDay = cycle?.StartDay, cycleEndDay = cycle?.EndDay,
                cycleHistory = cycles.OrderByDescending(p => p.EffectiveMonth).ToArray(),
                mode = profile?.Mode ?? SalaryDivisorRules.FollowDefault, fixedDays = profile?.FixedDays,
                days = basis?.Days, issue = basis?.Issue ?? "Review the employee's attendance cycle.",
                history = history[e.Id].OrderByDescending(p => p.EffectiveMonth).ToArray()
            };
        }).ToArray();
        return new { clientId, month, rows };
    }

    public async Task<string?> SaveEmployeeDivisorsAsync(SaveEmployeeDivisorRequest request)
    {
        if (SalaryDivisorRules.Validate(request) is { } error) return error;
        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var ids = request.EmployeeIds.ToHashSet();
        var clientId = request.ClientId;
        var eligible = await db.QueryAsync<int>("""
            SELECT e.Id FROM employees e JOIN clients c ON c.Id=e.ClientId AND c.IsActive=1
            WHERE e.ClientId=@clientId AND e.Id IN @EmployeeIds AND e.IsActive=1 ORDER BY e.Id FOR UPDATE
            """, request, tx);
        if (!ids.SetEquals(eligible)) return "Select active employees belonging to this client.";
        await AttendanceIntegrationRepository.EnsureRowAsync(db, tx, clientId);
        var settings = await AttendanceIntegrationRepository.ReadAsync(db, tx, clientId, true);
        ApplyEmployeePolicy(settings, request);
        await AttendanceIntegrationRepository.WriteAsync(db, tx, clientId, settings);
        var bases = await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, clientId, request.EffectiveMonth, request.EmployeeIds,
            includeDefaults: true);
        if (bases.Count != ids.Count) return "Review the selected employees' attendance cycles.";
        if (bases.Values.FirstOrDefault(b => b.Issue.Length > 0) is { } invalid) return invalid.Issue;
        await tx.CommitAsync();
        return null;
    }

    internal static void ApplyEmployeePolicy(AttendanceIntegrationRepository.IntegrationSettings settings, SaveEmployeeDivisorRequest request)
    {
        var ids = request.EmployeeIds.ToHashSet();
        if (request.UpdateDivisor)
        {
            settings.EmployeeDivisors.RemoveAll(p => ids.Contains(p.EmployeeId) && p.EffectiveMonth == request.EffectiveMonth);
            settings.EmployeeDivisors.AddRange(ids.Select(id =>
                new EmployeeDivisorProfile(id, request.EffectiveMonth, request.Mode, request.FixedDays)));
        }
        if (request.UpdatePayableRule)
        {
            foreach (var id in ids)
            {
                if (!settings.EmployeePayableRules.TryGetValue(id, out var versions))
                    settings.EmployeePayableRules[id] = versions = [];
                versions.RemoveAll(p => p.EffectiveMonth == request.EffectiveMonth);
                versions.Add(new(request.EffectiveMonth, request.AllowPayableAbovePayrollDays));
            }
        }
        if (request.UpdateCycle)
        {
            foreach (var id in ids)
            {
                if (!settings.EmployeeCycles.TryGetValue(id, out var versions))
                    settings.EmployeeCycles[id] = versions = [];
                versions.RemoveAll(p => p.EffectiveMonth == request.EffectiveMonth);
                versions.Add(new(request.EffectiveMonth, request.CycleStartDay, request.CycleEndDay));
            }
        }
    }
}
