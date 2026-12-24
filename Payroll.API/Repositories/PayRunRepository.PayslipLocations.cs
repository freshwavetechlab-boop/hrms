using System.Text.Json;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    internal static void ValidatePayslipLocations(PayRun? run, int runId, SavePayslipLocationsRequest request)
    {
        if (run is not { Status: "Draft", RunType: "Regular" } || run.Id != runId || runId <= 0 ||
            request.ClientId <= 0 || run.ClientId != request.ClientId || run.PayPeriod != request.PayPeriod)
            throw new InvalidOperationException("Refresh the selected regular payroll draft before saving locations.");
        if (!request.Confirmed || request.Rows is not { Count: > 0 and <= 1000 } ||
            request.Rows.Any(r => r is null || r.EmployeeId <= 0 || r.WorkLocationId <= 0 || r.Version is not { Length: 64 }) ||
            request.Rows.Select(r => r.EmployeeId).Distinct().Count() != request.Rows.Count)
            throw new InvalidOperationException("Review and confirm one location per selected employee.");
    }

    public async Task<SavedPayslipLocations> SavePayslipLocationsAsync(int runId, SavePayslipLocationsRequest request, string actor)
    {
        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var run = await db.QuerySingleOrDefaultAsync<PayRun>(
            "SELECT Id, ClientId, PayPeriod, RunType, Status FROM payruns WHERE Id=@runId AND ClientId=@ClientId FOR UPDATE",
            new { runId, request.ClientId }, tx);
        ValidatePayslipLocations(run, runId, request);
        // A protected calculation receipt binds the entire saved JSON, even non-monetary lines.
        if (await db.ExecuteScalarAsync<int?>(
            "SELECT 1 FROM modulesettings WHERE client_id=@ClientId AND ModuleCode=@code FOR UPDATE",
            new { request.ClientId, code = CurrencyPointerCode(runId) }, tx) is not null)
            throw new InvalidOperationException("This draft has a protected calculation receipt. Its saved references cannot be edited.");

        var ids = request.Rows.Select(row => row.EmployeeId).Order().ToArray();
        var sites = request.Rows.Select(row => row.WorkLocationId).Distinct().Order().ToArray();
        var scope = new { runId, request.ClientId, ids, sites };
        var activeSites = (await db.QueryAsync<int>("""
            SELECT w.Id FROM worklocations w JOIN clients c ON c.Id=w.ClientId AND c.IsActive=TRUE
            WHERE w.ClientId=@ClientId AND w.IsActive=TRUE AND w.Id IN @sites ORDER BY w.Id FOR UPDATE
            """, scope, tx)).ToHashSet();
        if (!activeSites.SetEquals(sites))
            throw new InvalidOperationException("A selected location is no longer active for this client. Reload the list.");
        var employees = (await db.QueryAsync<Employee>("""
            SELECT Id,ClientId,EmployeeCode,IsActive,WorkLocationId,Department,Designation,Grade,
                   ReportingManagerId,ReportingManagerUserId,WorkEmail,PortalAccess
            FROM employees WHERE ClientId=@ClientId AND Id IN @ids ORDER BY Id FOR UPDATE
            """, scope, tx)).ToDictionary(row => row.Id);
        var saved = (await db.QueryAsync<PayRunEmployee>("""
            SELECT * FROM payrunemployees WHERE ClientId=@ClientId AND PayRunId=@runId
              AND EmployeeId IN @ids AND IsSkipped=FALSE ORDER BY EmployeeId FOR UPDATE
            """, scope, tx)).ToDictionary(row => row.EmployeeId);
        if (employees.Count != ids.Length || saved.Count != ids.Length)
            throw new InvalidOperationException("Select only employees included in this client and draft.");
        var references = await EssMssRepository.LocationReferencesAsync(db, tx, request.ClientId, runId, forUpdate: true);
        var choices = request.Rows.ToDictionary(r => r.EmployeeId);
        foreach (var id in ids)
        {
            var current = employees[id];
            var row = saved[id];
            var existing = references[id].Distinct().ToList();
            if (existing.Count > 1 || !string.Equals(current.EmployeeCode, row.EmployeeCode, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("The assignment or employee code has changed. Reload the draft.");
            row.DetailsJson = PayrollLocationPayslipProjection.ApplyReference(row, current.WorkLocationId, choices[id], existing.FirstOrDefault());
        }

        var changed = 0;
        foreach (var id in ids)
        {
            var choice = choices[id];
            var employee = employees[id];
            var row = saved[id];
            if (employee.WorkLocationId != choice.WorkLocationId)
            {
                await EmployeeRepository.UpdatePayslipWorkLocationAsync(db, tx, employee, choice.WorkLocationId, runId, actor);
                changed++;
            }
            // Only append the zero-value reference summary. Cash, attendance and salary inputs stay frozen.
            if (await db.ExecuteAsync("""
                UPDATE payrunemployees SET DetailsJson=@DetailsJson
                WHERE Id=@Id AND PayRunId=@PayRunId AND EmployeeId=@EmployeeId AND ClientId=@ClientId AND IsSkipped=FALSE
                """, row, tx) != 1) throw new InvalidOperationException("The draft changed. Reload and review the locations.");
            await PayrollDataTableStore.SyncPayRunEmployeeLinesAsync(db, tx, row);
            await db.ExecuteAsync("""
                INSERT INTO payrun_step_logs(PayRunId,EmployeeId,StepNumber,StepName,StartTime,EndTime,InputJson,OutputJson,Status,PerformedBy,MachineName)
                VALUES(@runId,@EmployeeId,60,'Monthly payslip reference',UTC_TIMESTAMP(),UTC_TIMESTAMP(),@input,@output,'Success',@actor,@machine)
                """, new { runId, choice.EmployeeId, actor, machine = Environment.MachineName,
                    input = JsonSerializer.Serialize(new { request.PayPeriod, previousMasterLocationId = employee.WorkLocationId }),
                    output = JsonSerializer.Serialize(new { choice.WorkLocationId, masterChanged = choice.WorkLocationId != employee.WorkLocationId }) }, tx);
        }
        await tx.CommitAsync();
        return new(runId, request.ClientId, request.PayPeriod, ids.Length, changed);
    }
}
