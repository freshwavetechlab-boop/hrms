using System.Data;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed record BulkEmployeeDeletePreviewRequest(int ClientId, int[] EmployeeIds);
public sealed record BulkEmployeeDeleteConfirmRequest(int ClientId, string ReviewToken, bool Permanent = false);
public sealed record EmployeeBlockingGroup(string Key, string Label, int Count);
public sealed record BulkEmployeeDeleteRow(int EmployeeId, string EmployeeCode, string EmployeeName, IReadOnlyList<string> Links, bool CanDelete)
{
    public EmployeeBlockingGroup[] Groups { get; init; } = [];
}
public sealed record BulkEmployeeDeleteResult(IReadOnlyList<int> DeletedEmployeeIds, IReadOnlyList<BulkEmployeeDeleteRow> BlockedEmployees);

public partial class EmployeeRepository
{
    internal const int BulkDeleteLimit = 5000;
    internal sealed record EmployeeDeleteReviewRow(int EmployeeId, string EmployeeCode, DateTime UpdatedAt);

    private sealed class EmployeeDeleteSelection : Employee
    {
        public DateTime UpdatedAt { get; set; }
    }

    internal async Task<(BulkEmployeeDeleteRow[] Rows, EmployeeDeleteReviewRow[] Eligible, EmployeeUnlinkPlan Unlink)> PreviewBulkDeleteAsync(
        BulkEmployeeDeletePreviewRequest request, CancellationToken token, AuthUser? actor = null)
    {
        var ids = request.EmployeeIds;
        if (ids is null || ids.Length is < 1 or > BulkDeleteLimit || ids.Any(id => id <= 0) || ids.Distinct().Count() != ids.Length)
            throw new InvalidOperationException($"Select 1–{BulkDeleteLimit:N0} distinct employees from one client.");

        await using var db = Connection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, token);
        var selected = await ReadDeletionSelectionAsync(db, tx, request.ClientId, ids, lockRows: false, token);
        var rows = BuildBulkDeleteRows(ids, selected);
        var eligible = rows.Where(row => row.CanDelete).Select(row =>
        {
            var employee = selected.Employees[row.EmployeeId];
            return new EmployeeDeleteReviewRow(employee.Id, employee.EmployeeCode, employee.UpdatedAt);
        }).ToArray();
        var selectedIds = selected.Employees.Keys.ToArray();
        var unlink = actor is null || selectedIds.Length == 0 ? new EmployeeUnlinkPlan([], []) : await ReadUnlinkPlanAsync(
            db, tx, request.ClientId, selectedIds, actor.Id,
            CanUnlinkLogins(actor) && selected.Available.Contains("logins"),
            CanUnlinkAttendance(actor) && selected.Available.Contains("attendance-policy"), lockRows: false, token);
        return (rows, eligible, unlink);
    }

    internal Task<BulkEmployeeDeleteResult> ConfirmBulkDeleteAsync(int clientId, EmployeeDeleteReviewRow[] review, CancellationToken token) =>
        ApplyGuardedEmployeeDeletionAsync(clientId, review.Select(row => row.EmployeeId).ToArray(),
            review.ToDictionary(row => row.EmployeeId), token);

    private async Task<BulkEmployeeDeleteResult> ApplyGuardedEmployeeDeletionAsync(int? clientId, int[] employeeIds,
        IReadOnlyDictionary<int, EmployeeDeleteReviewRow>? review, CancellationToken token)
    {
        await using var db = Connection();
        await db.OpenAsync(token);
        // Recheck dependencies and remove owned records in the same transaction.
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.Serializable, token);
        var selected = await ReadDeletionSelectionAsync(db, tx, clientId, employeeIds, lockRows: true, token);
        var rows = BuildBulkDeleteRows(employeeIds, selected, review);
        var eligibleIds = rows.Where(row => row.CanDelete).Select(row => row.EmployeeId).ToArray();
        if (eligibleIds.Length > 0)
        {
            foreach (var owned in selected.Owned)
                await db.ExecuteAsync(new CommandDefinition($"DELETE FROM {EmployeeDeleteIdentifier(owned.Table)} WHERE {EmployeeDeleteIdentifier(owned.Column)} IN @EmployeeIds",
                    new { EmployeeIds = eligibleIds }, tx, cancellationToken: token));
            var count = await db.ExecuteAsync(new CommandDefinition("""
                DELETE FROM employees WHERE Id IN @EmployeeIds AND (@ClientId IS NULL OR ClientId=@ClientId)
                """, new { EmployeeIds = eligibleIds, ClientId = clientId }, tx, cancellationToken: token));
            if (count != eligibleIds.Length)
                throw new DBConcurrencyException("The selection changed. Review the employees again.");
        }
        await tx.CommitAsync(token);
        return new(eligibleIds, rows.Where(row => !row.CanDelete).ToArray());
    }

    private sealed record EmployeeDeletionSelection(Dictionary<int, EmployeeDeleteSelection> Employees,
        Dictionary<int, EmployeeBlockingGroup[]> Links, EmployeeOwnedTable[] Owned, HashSet<string> Available);

    private static async Task<EmployeeDeletionSelection>
        ReadDeletionSelectionAsync(MySqlConnection db, MySqlTransaction tx, int? clientId, int[] employeeIds, bool lockRows, CancellationToken token)
    {
        var employees = (await db.QueryAsync<EmployeeDeleteSelection>(new CommandDefinition("""
            SELECT Id, ClientId, EmployeeCode, FirstName, LastName, IsActive, UpdatedAt
            FROM employees WHERE Id IN @EmployeeIds AND (@ClientId IS NULL OR ClientId=@ClientId)
            ORDER BY Id
            """ + (lockRows ? " FOR UPDATE" : ""), new { EmployeeIds = employeeIds, ClientId = clientId }, tx, cancellationToken: token)))
            .ToDictionary(employee => employee.Id);
        if (employees.Count == 0) return new(employees, [], [], []);
        var (available, counts, _, owned) = await ReadEmployeeDependenciesAsync(db, tx, employees.Keys.ToArray(), token);
        var links = employees.Keys.ToDictionary(id => id, id =>
        {
            var byType = counts[id].ToDictionary(row => row.Key, row => row.Count);
            return available.Where(source => byType.ContainsKey(source.Key))
                .Select(source => new EmployeeBlockingGroup(source.Key, source.Label, byType[source.Key])).ToArray();
        });
        return new(employees, links, owned, available.Select(source => source.Key).ToHashSet());
    }

    private static BulkEmployeeDeleteRow[] BuildBulkDeleteRows(int[] ids, EmployeeDeletionSelection selection,
        IReadOnlyDictionary<int, EmployeeDeleteReviewRow>? review = null) => ids.Select(id =>
    {
        if (!selection.Employees.TryGetValue(id, out var employee))
            return new BulkEmployeeDeleteRow(id, "", "", ["Employee no longer belongs to this client or was removed."], false);
        var links = selection.Links[id].Select(group => EmployeeDependencyLabel(group.Label, group.Count)).ToList();
        if (review is not null && review.TryGetValue(id, out var prior) &&
            (prior.EmployeeCode != employee.EmployeeCode || prior.UpdatedAt != employee.UpdatedAt))
            links.Add("Employee changed after review. Refresh the selection to review again.");
        return new BulkEmployeeDeleteRow(id, employee.EmployeeCode, EmployeeDeletionName(employee), links, links.Count == 0)
            { Groups = selection.Links[id] };
    }).ToArray();
}
