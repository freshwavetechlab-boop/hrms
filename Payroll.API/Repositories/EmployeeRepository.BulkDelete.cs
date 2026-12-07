using System.Data;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed record BulkEmployeeDeletePreviewRequest(int ClientId, int[] EmployeeIds);
public sealed record BulkEmployeeDeleteConfirmRequest(int ClientId, string ReviewToken);
public sealed record BulkEmployeeDeleteRow(int EmployeeId, string EmployeeCode, string EmployeeName, IReadOnlyList<string> Links, bool CanDelete);
public sealed record BulkEmployeeDeleteResult(IReadOnlyList<int> DeletedEmployeeIds, IReadOnlyList<BulkEmployeeDeleteRow> BlockedEmployees);

public partial class EmployeeRepository
{
    internal const int BulkDeleteLimit = 5000;
    internal sealed record EmployeeDeleteReviewRow(int EmployeeId, string EmployeeCode, DateTime UpdatedAt);

    private sealed class EmployeeDeleteSelection : Employee
    {
        public DateTime UpdatedAt { get; set; }
    }

    internal async Task<(BulkEmployeeDeleteRow[] Rows, EmployeeDeleteReviewRow[] Eligible)> PreviewBulkDeleteAsync(
        BulkEmployeeDeletePreviewRequest request, CancellationToken token)
    {
        var ids = request.EmployeeIds;
        if (ids is null || ids.Length is < 1 or > BulkDeleteLimit || ids.Any(id => id <= 0) || ids.Distinct().Count() != ids.Length)
            throw new InvalidOperationException($"Select 1–{BulkDeleteLimit:N0} distinct employees from one client.");

        await using var db = Connection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, token);
        var selected = await ReadDeletionSelectionAsync(db, tx, request.ClientId, ids, lockRows: false, token);
        var rows = BuildBulkDeleteRows(ids, selected, includeInactive: false);
        var eligible = rows.Where(row => row.CanDelete).Select(row =>
        {
            var employee = selected.Employees[row.EmployeeId];
            return new EmployeeDeleteReviewRow(employee.Id, employee.EmployeeCode, employee.UpdatedAt);
        }).ToArray();
        return (rows, eligible);
    }

    internal Task<BulkEmployeeDeleteResult> ConfirmBulkDeleteAsync(int clientId, EmployeeDeleteReviewRow[] review, CancellationToken token) =>
        ApplyGuardedEmployeeDeletionAsync(clientId, review.Select(row => row.EmployeeId).ToArray(),
            review.ToDictionary(row => row.EmployeeId), token);

    private async Task<BulkEmployeeDeleteResult> ApplyGuardedEmployeeDeletionAsync(int? clientId, int[] employeeIds,
        IReadOnlyDictionary<int, EmployeeDeleteReviewRow>? review, CancellationToken token)
    {
        await using var db = Connection();
        await db.OpenAsync(token);
        // Lock selected rows and read dependencies in the same transaction as the
        // employee update. The serializable read also protects new matching links.
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.Serializable, token);
        var selected = await ReadDeletionSelectionAsync(db, tx, clientId, employeeIds, lockRows: true, token);
        var rows = BuildBulkDeleteRows(employeeIds, selected, includeInactive: review is null, review);
        var eligibleIds = rows.Where(row => row.CanDelete).Select(row => row.EmployeeId).ToArray();
        var activeIds = eligibleIds.Where(id => selected.Employees[id].IsActive).ToArray();
        if (activeIds.Length > 0)
        {
            var count = await db.ExecuteAsync(new CommandDefinition("""
                UPDATE employees SET IsActive=FALSE
                WHERE Id IN @EmployeeIds AND (@ClientId IS NULL OR ClientId=@ClientId) AND IsActive=TRUE
                """, new { EmployeeIds = activeIds, ClientId = clientId }, tx, cancellationToken: token));
            if (count != activeIds.Length)
                throw new DBConcurrencyException("The selection changed. Review the employees again.");
        }
        await tx.CommitAsync(token);
        return new(eligibleIds, rows.Where(row => !row.CanDelete).ToArray());
    }

    private static async Task<(Dictionary<int, EmployeeDeleteSelection> Employees, Dictionary<int, string[]> Links)>
        ReadDeletionSelectionAsync(MySqlConnection db, MySqlTransaction tx, int? clientId, int[] employeeIds, bool lockRows, CancellationToken token)
    {
        var employees = (await db.QueryAsync<EmployeeDeleteSelection>(new CommandDefinition("""
            SELECT Id, ClientId, EmployeeCode, FirstName, LastName, IsActive, UpdatedAt
            FROM employees WHERE Id IN @EmployeeIds AND (@ClientId IS NULL OR ClientId=@ClientId)
            ORDER BY Id
            """ + (lockRows ? " FOR UPDATE" : ""), new { EmployeeIds = employeeIds, ClientId = clientId }, tx, cancellationToken: token)))
            .ToDictionary(employee => employee.Id);
        if (employees.Count == 0) return (employees, []);
        await ApplyEmploymentStatusAsync(db, employees.Values, tx);
        var (available, counts, _) = await ReadEmployeeDependenciesAsync(db, tx, employees.Keys.ToArray(), token);
        var links = employees.Keys.ToDictionary(id => id, id =>
        {
            var byType = counts[id].ToDictionary(row => row.Key, row => row.Count);
            return available.Where(source => byType.ContainsKey(source.Key))
                .Select(source => EmployeeDependencyLabel(source.Label, byType[source.Key])).ToArray();
        });
        return (employees, links);
    }

    private static BulkEmployeeDeleteRow[] BuildBulkDeleteRows(int[] ids,
        (Dictionary<int, EmployeeDeleteSelection> Employees, Dictionary<int, string[]> Links) selection,
        bool includeInactive, IReadOnlyDictionary<int, EmployeeDeleteReviewRow>? review = null) => ids.Select(id =>
    {
        if (!selection.Employees.TryGetValue(id, out var employee))
            return new BulkEmployeeDeleteRow(id, "", "", ["Employee no longer belongs to this client or was removed."], false);
        List<string> links = [.. selection.Links[id]];
        if (!includeInactive && !employee.IsActive) links.Add(BulkExitReason);
        if (review is not null && review.TryGetValue(id, out var prior) &&
            (prior.EmployeeCode != employee.EmployeeCode || prior.UpdatedAt != employee.UpdatedAt))
            links.Add("Employee changed after review. Refresh the selection to review again.");
        return new BulkEmployeeDeleteRow(id, employee.EmployeeCode, EmployeeDeletionName(employee), links, links.Count == 0);
    }).ToArray();
}
