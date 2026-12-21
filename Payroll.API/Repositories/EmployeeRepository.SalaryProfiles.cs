using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    internal const string ProfileAction = "Salary Profile";

    internal static ClosedSalaryHistoryRow? ValidateSalaryProfile(SalaryProfileRequest request, List<ClosedSalaryHistoryRow> history)
    {
        if (request.EffectiveFrom.Year < 1000 || request.EffectiveTo < request.EffectiveFrom
            || request.EffectiveFrom.TimeOfDay != TimeSpan.Zero || request.EffectiveTo?.TimeOfDay > TimeSpan.Zero)
            throw new InvalidOperationException("Enter a start date and an end date on or after it, or leave the end date open.");
        if (request.AnnualCtc <= 0 || request.AnnualCtc > MaxAnnualCtc || decimal.Round(request.AnnualCtc, 2) != request.AnnualCtc
            || request.Inputs is null || request.Inputs.Any(i => i.Value < 0 || i.Value > 1_000_000_000m || decimal.Round(i.Value, 4) != i.Value)
            || request.ChangeReason?.Length > 500)
            throw new InvalidOperationException("Enter a positive annual CTC, valid amounts and a change reason of up to 500 characters.");
        if (request.Id.HasValue && !history.Any(r => r.Id == request.Id && r.ActionType != "Closed Excel Salary"))
            throw new InvalidOperationException("Select an editable Basic Pay profile for this employee.");
        var conflicts = history.Where(r => r.Id != request.Id && !(r.EffectiveTo < r.EffectiveFrom)
            && !(r.EffectiveTo < request.EffectiveFrom) && !(r.EffectiveFrom > request.EffectiveTo)).ToList();
        if (conflicts.Count == 0) return null;
        if (request.Id is null && conflicts is [{ EffectiveTo: null } previous] && previous.EffectiveFrom < request.EffectiveFrom
            && previous.ActionType != "Closed Excel Salary") return previous;
        throw new InvalidOperationException($"These dates overlap the salary record starting {conflicts[0].EffectiveFrom:dd MMM yyyy}. Edit that record or choose different dates.");
    }

    public async Task<long> SaveSalaryProfileAsync(int employeeId, SalaryProfileRequest request, string actor)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var id = await WriteSalaryProfileAsync(db, tx, employeeId, request, actor);
        await tx.CommitAsync();
        return id;
    }

    private static async Task<long> WriteSalaryProfileAsync(MySqlConnection db, MySqlTransaction tx, int employeeId,
        SalaryProfileRequest request, string actor)
    {
        var code = await db.ExecuteScalarAsync<string>("SELECT EmployeeCode FROM employees WHERE Id=@employeeId AND ClientId=@ClientId FOR UPDATE",
            new { employeeId, request.ClientId }, tx) ?? throw new InvalidOperationException("Employee not found in this client.");
        var history = await ReadBulkSalaryHistoryAsync(db, tx, request.ClientId, [employeeId], true);
        var previous = ValidateSalaryProfile(request, history);
        await ValidateSalaryTemplateAssignmentAsync(db, new() { ClientId = request.ClientId, SalaryStructureId = request.SalaryStructureId }, null, tx);
        var rules = (await ReadBulkSalaryRulesAsync(db, tx, request.ClientId, [request.SalaryStructureId], true))[request.SalaryStructureId].ToList();
        if (rules.Count == 0 || request.Inputs.Keys.Any(id => !rules.Any(rule => rule.ComponentId == id && rule.Editable)))
            throw new InvalidOperationException("Choose an active salary template and enter only its editable amounts.");
        var old = history.SingleOrDefault(r => r.Id == request.Id);
        if (previous is not null)
            await db.ExecuteAsync(@"UPDATE employee_it0008_basic_pay SET EffectiveTo=@lastDay, Status='Historical'
WHERE EmployeeId=@employeeId AND ClientId=@ClientId AND Id=@Id", new { lastDay = request.EffectiveFrom.AddDays(-1), employeeId, request.ClientId, previous.Id }, tx);
        var data = new { employeeId, request.ClientId, request.Id, request.EffectiveFrom, request.EffectiveTo,
            request.SalaryStructureId, request.AnnualCtc, salary = JsonSerializer.Serialize(request.Inputs), reason = request.ChangeReason ?? "",
            actor, action = ProfileAction, status = request.EffectiveTo.HasValue ? "Historical" : "Active" };
        var id = request.Id;
        if (id.HasValue)
            await db.ExecuteAsync(@"UPDATE employee_it0008_basic_pay SET ActionType=@action,EffectiveFrom=@EffectiveFrom,EffectiveTo=@EffectiveTo,
Status=@status,SalaryStructureId=@SalaryStructureId,AnnualCtc=@AnnualCtc,SalaryJson=@salary,ChangeReason=@reason
WHERE EmployeeId=@employeeId AND ClientId=@ClientId AND Id=@Id", data, tx);
        else
            id = await db.ExecuteScalarAsync<long>(@"INSERT INTO employee_it0008_basic_pay
(EmployeeId,ClientId,ActionType,EffectiveFrom,EffectiveTo,Status,SalaryStructureId,AnnualCtc,SalaryJson,ChangeReason,CreatedBy)
VALUES(@employeeId,@ClientId,@action,@EffectiveFrom,@EffectiveTo,@status,@SalaryStructureId,@AnnualCtc,@salary,@reason,@actor);
SELECT LAST_INSERT_ID();", data, tx);
        await db.ExecuteAsync(@"INSERT INTO employee_audit_trail
(EmployeeId,EmployeeCode,ActionType,InfotypeCode,FieldName,OldValue,NewValue,EffectiveFrom,ChangedBy)
VALUES(@employeeId,@code,@action,'0008','Salary profile',@before,@after,@EffectiveFrom,@actor)",
            new { employeeId, code, actor, action = ProfileAction, request.EffectiveFrom, before = JsonSerializer.Serialize(old ?? previous),
                after = JsonSerializer.Serialize(request with { Id = id }) }, tx);
        return id.Value;
    }
}
