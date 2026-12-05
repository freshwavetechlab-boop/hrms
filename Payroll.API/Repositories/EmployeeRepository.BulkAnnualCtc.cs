using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed record BulkAnnualCtcResult(int Updated, int Unchanged);

public partial class EmployeeRepository
{
    public async Task<BulkAnnualCtcResult> SetAnnualCtcAsync(int clientId, int[]? employeeIds, string? annualCtc, AuthUser actor, CancellationToken token = default)
    {
        if (!CanManageClientRoster(actor, clientId)) throw new UnauthorizedAccessException();
        if (employeeIds is null || employeeIds.Length is < 1 or > 5000 || employeeIds.Any(id => id <= 0)
            || employeeIds.Distinct().Count() != employeeIds.Length)
            throw new InvalidOperationException("Select 1 to 5,000 employees in this client, without duplicate IDs.");
        if (!decimal.TryParse(annualCtc, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var amount)
            || amount < 0 || amount > MaxAnnualCtc || decimal.Round(amount, 2) != amount)
            throw new InvalidOperationException("Enter a non-negative annual CTC with up to 16 integer digits and two decimal places.");

        await using var db = Connection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(token);
        var selectedClient = await db.ExecuteScalarAsync<int?>(new CommandDefinition(
            "SELECT Id FROM clients WHERE Id=@clientId AND IsActive=TRUE FOR UPDATE", new { clientId }, tx, cancellationToken: token));
        if (selectedClient is null) throw new InvalidOperationException("The selected client is no longer active.");

        var employees = await ReadTemplateAssignmentTargetsAsync(db, clientId, employeeIds, tx, policyOnly: false);
        if (employees.Count != employeeIds.Length)
            throw new InvalidOperationException("Some selected employees are no longer in this client. Refresh the selection before applying CTC.");

        var histories = (await ReadBulkSalaryHistoryAsync(db, tx, clientId, employeeIds, forUpdate: true)).ToLookup(row => row.EmployeeId);
        var policies = await ReadTemplatePoliciesAsync(db, clientId, employeeIds, tx, lockRows: true);
        var recurring = await ReadRecurringSalaryAsync(db, tx, clientId, employeeIds, lockRows: true);
        var changes = new List<AnnualCtcChange>(employees.Count);
        foreach (var employee in employees)
        {
            var policy = policies.GetValueOrDefault(employee.Id);
            var prior = recurring.GetValueOrDefault(employee.Id);
            var basis = RecurringSalaryBasis(employee, histories[employee.Id].ToList(), policy, prior);
            if (basis.AnnualCtc == amount) continue;

            var state = new RecurringSalaryState(prior?.TemplateId, prior?.PolicyAtAssignment, amount, prior?.Inputs ?? []);
            var components = basis.SalaryComponents;
            if (components.Count == 0 && TrySalaryMap(basis.SalaryJson, out var savedAmounts, true)) components = savedAmounts;
            var snapshot = new RecurringSalarySnapshot(basis.SalaryStructureId, amount, components, state);
            changes.Add(new(employee.Id, employee.EmployeeCode, basis.AnnualCtc, JsonSerializer.Serialize(snapshot)));
        }

        if (changes.Count > 0)
            await WriteAnnualCtcChangesAsync(db, tx, clientId, changes, amount, actor.Email, token);
        await tx.CommitAsync(token);
        return new(changes.Count, employees.Count - changes.Count);
    }

    private sealed record AnnualCtcChange(int EmployeeId, string EmployeeCode, decimal PreviousCtc, string Snapshot);

    private static async Task WriteAnnualCtcChangesAsync(MySqlConnection db, MySqlTransaction tx, int clientId,
        List<AnnualCtcChange> changes, decimal amount, string actor, CancellationToken token)
    {
        var savedOn = EmployeeEmploymentRules.Today;
        // Keep the same recurring snapshot and audit contract as individual Basic Pay.
        // Write bounded multi-row batches to keep larger rosters in one transaction.
        foreach (var chunk in changes.Chunk(100))
        {
            var ids = chunk.Select(change => change.EmployeeId).ToArray();
            var args = new DynamicParameters(new { clientId, ids, savedOn, action = RecurringSalaryAction, actor,
                newAmount = amount.ToString("0.##", CultureInfo.InvariantCulture) });
            var snapshots = new string[chunk.Length];
            var audit = new string[chunk.Length];
            for (var index = 0; index < chunk.Length; index++)
            {
                var change = chunk[index];
                args.Add($"id{index}", change.EmployeeId);
                args.Add($"code{index}", change.EmployeeCode);
                args.Add($"snapshot{index}", change.Snapshot);
                args.Add($"previous{index}", change.PreviousCtc.ToString("0.##", CultureInfo.InvariantCulture));
                snapshots[index] = $"(@id{index},@clientId,'0008','Basic Pay',@action,@savedOn,'Active',@snapshot{index},'Set Annual CTC',@actor)";
                audit[index] = $"(@id{index},@code{index},@action,'0008','AnnualCtc',@previous{index},@newAmount,@savedOn,@actor)";
            }
            await db.ExecuteAsync(new CommandDefinition($"""
                UPDATE employee_infotype_records SET Status='Historical'
                WHERE ClientId=@clientId AND EmployeeId IN @ids AND InfotypeCode='0008' AND ActionType=@action AND Status='Active';
                INSERT INTO employee_infotype_records
                    (EmployeeId,ClientId,InfotypeCode,InfotypeName,ActionType,EffectiveFrom,Status,DataJson,ChangeReason,CreatedBy)
                VALUES {string.Join(",", snapshots)};
                INSERT INTO employee_audit_trail
                    (EmployeeId,EmployeeCode,ActionType,InfotypeCode,FieldName,OldValue,NewValue,EffectiveFrom,ChangedBy)
                VALUES {string.Join(",", audit)};
                """, args, tx, cancellationToken: token));
        }
    }
}
