using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private const string AllEmployeeLinks = "all-links";

    private sealed class LinkBatch(bool hasPayroll)
    {
        internal bool HasPayroll { get; } = hasPayroll;
        internal bool Executing { get; set; }
        internal HashSet<string> Records { get; } = new(StringComparer.Ordinal);
    }

    // The same read-only traversal runs for preview and again under lock for
    // confirmation. Never trust a client-supplied list of tables or operations.
    private static async Task<CleanupPlan> ReviewAllLinksAsync(LinkSelection selection, EmployeeCleanupRequest request,
        ILookup<int, EmployeeDependencyCount> counts, string? expectedVersion)
    {
        if (request.Path is not { Length: 0 }) throw new InvalidOperationException("Select all links from the employee list.");
        var (db, tx, employees, sources, actor, ip, agent, locking, token) = selection;
        var ids = request.EmployeeIds;
        var totals = counts.SelectMany(g => g).GroupBy(row => row.Key).ToDictionary(g => g.Key, g => g.Sum(row => row.Count));
        var batch = new LinkBatch(totals.ContainsKey("payroll"));
        var steps = new List<CleanupStep>();
        var operations = new List<(EmployeeCleanupRequest Request, int Count)>();
        var perEmployee = employees.ToDictionary(e => e.EmployeeId, _ => 0);
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        void Include(object value) => hash.AppendData(JsonSerializer.SerializeToUtf8Bytes(value));
        Include(new { request, employees });
        var visited = 0;
        async Task Visit(EmployeeCleanupRequest group, string label)
        {
            if (++visited > 512) throw new InvalidOperationException("Too many dependency paths. Review smaller groups.");
            var review = await ReviewLinkGroupAsync(selection, group, null, batch);
            if (review.Reason.Length > 0) throw new InvalidOperationException($"{label} — {review.Reason}");
            var blocked = review.Rows.FirstOrDefault(r => r.Count != r.Removable);
            if (blocked != null) throw new InvalidOperationException($"{label} · {blocked.EmployeeCode} — {blocked.Protection}.");
            Include(new { group.Group, group.Path, review.Version });
            foreach (var child in review.Children)
                await Visit(group with { Path = [..group.Path!, child.Key] }, child.Label);
            if (review.Removable == 0) return;
            steps.Add(new(label, review.Action, review.Removable));
            operations.Add((group, review.Removable));
            foreach (var row in review.Rows) perEmployee[row.EmployeeId] += row.Removable;
        }

        // Resolve dependent payroll details before draft removal, then release
        // adjustments and attendance. Prefer the owning path for shared references.
        static int Order(EmployeeDependencySpec source) => source.Table.ToLowerInvariant() switch
        {
            "tax_computation_snapshots" or "payroll_calculation_traces" or "payroll_validation_issues" => 0,
            "payrunemployees" => 1,
            "ess_travel_requests" => 2,
            "ess_travel_advances" or "ess_expense_claims" => 3,
            _ => 4
        };
        foreach (var source in sources.Where(s => totals.ContainsKey(s.Key) && s.Key is not ("attendance-policy" or "logins"))
            .OrderBy(Order).ThenBy(s => s.Key, StringComparer.Ordinal))
            await Visit(request with { Group = source.Key }, source.Label);

        var logins = totals.GetValueOrDefault("logins");
        var attendance = totals.GetValueOrDefault("attendance-policy");
        var unlink = await ReadUnlinkPlanAsync(db, tx, request.ClientId, ids, actor.Id,
            logins > 0 && CanUnlinkLogins(actor), attendance > 0 && CanUnlinkAttendance(actor), locking, token);
        if (unlink.Logins.Length != logins || unlink.Attendance.Length != attendance)
            throw new InvalidOperationException("Some login or policy mappings cannot be unlinked. Check access, client ownership and your own account.");
        if (logins > 0) steps.Add(new("Employee login accounts", "unlink", logins));
        if (attendance > 0) steps.Add(new("Attendance policy mappings", "unlink", attendance));
        foreach (var link in unlink.Logins.Concat(unlink.Attendance)) perEmployee[link.EmployeeId]++;
        Include(new { unlink, steps });
        var rows = employees.Where(e => perEmployee[e.EmployeeId] > 0).Select(e => new CleanupRow(e.EmployeeId,
            e.EmployeeCode, perEmployee[e.EmployeeId], perEmployee[e.EmployeeId], "", "", "")).ToArray();
        var plan = new CleanupPlan(rows, Convert.ToHexString(hash.GetHashAndReset())) { Steps = steps.ToArray(), Action = "bulk" };
        if (expectedVersion is null) return plan;
        if (expectedVersion != plan.Version || plan.Removable == 0)
            throw new DBConcurrencyException("Linked records changed. Review all records again.");

        batch.Executing = true;
        foreach (var op in operations)
        {
            var applied = await ReviewLinkGroupAsync(selection, op.Request, null, batch);
            if (applied.Removable != op.Count)
                throw new DBConcurrencyException("The number of linked records changed. Refresh the review.");
        }
        if (batch.Records.Count != 0) throw new DBConcurrencyException("Some reviewed records changed. Refresh the review.");
        if (logins + attendance > 0) await WriteEmployeeUnlinksAsync(db, tx, request.ClientId, unlink, actor, ip, agent, token);
        var (_, remaining, _, _) = await ReadEmployeeDependenciesAsync(db, tx, ids, token);
        if (remaining.Any()) throw new DBConcurrencyException("There are still blocking links. No changes were saved. Refresh the review.");
        return plan;
    }
}
