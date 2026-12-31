using System.Data;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    internal static string? ValidateReviewedPolicyReassignments(IReadOnlyList<AttendancePolicyReassignment>? reviewed,
        int[] destinationEmployeeIds, bool destinationActive, IReadOnlyCollection<(int EmployeeId, int GroupId)> current)
    {
        if (reviewed is null || reviewed.Count == 0) return null;
        var selected = destinationEmployeeIds.ToHashSet();
        if (!destinationActive || reviewed.Count > selected.Count || reviewed.Any(row => row is null || row.EmployeeId <= 0
            || !selected.Contains(row.EmployeeId) || row.FromGroupIds is null || row.FromGroupIds.Count == 0
            || row.FromGroupIds.Count > 1000 || row.FromGroupIds.Any(id => id <= 0)
            || row.FromGroupIds.Distinct().Count() != row.FromGroupIds.Count)
            || reviewed.Select(row => row.EmployeeId).Distinct().Count() != reviewed.Count)
            return "Confirm valid employee policy reassignments for the selected active destination policy.";
        var expected = reviewed.SelectMany(row => row.FromGroupIds.Select(groupId => (row.EmployeeId, GroupId: groupId))).ToHashSet();
        return expected.SetEquals(current) ? null
            : "Attendance policy assignments changed since review. Refresh and confirm the employee move again; no mappings were changed.";
    }

    private static string[] SinglePolicyFilter(string? value) =>
        string.IsNullOrWhiteSpace(value) || value.Trim().Equals("All", StringComparison.OrdinalIgnoreCase) ? [] : [value.Trim()];

    internal sealed class PolicyRosterEmployee
    {
        public int Id { get; set; }
        public int WorkLocationId { get; set; }
        public string Department { get; set; } = "";
        public string Designation { get; set; } = "";
        public bool IsActive { get; set; }
    }

    private static async Task<List<PolicyRosterEmployee>> ReadPolicyRosterAsync(MySqlConnection db, IDbTransaction tx,
        int clientId, int[] locations, string[] departments, string[] designations)
    {
        var employees = await db.QueryAsync<PolicyRosterEmployee>(@"SELECT Id, COALESCE(WorkLocationId,0) WorkLocationId,
COALESCE(Department,'') Department, COALESCE(Designation,'') Designation, IsActive
FROM employees WHERE ClientId=@ClientId ORDER BY Id FOR UPDATE", new { ClientId = clientId }, tx);
        return employees.Where(e => MatchesAttendancePolicyScope(e.WorkLocationId, e.Department, e.Designation,
            locations, departments, designations)).ToList();
    }

    // The editor only lists active employees. Keep hidden members when rebuilding
    // a policy and extend Select all to unassigned inactive employees in the same scope.
    internal static int[] PolicyMembersForSave(IReadOnlyCollection<PolicyRosterEmployee> roster, int[] selected,
        bool activePolicy, IReadOnlySet<int> existing, IReadOnlySet<int> assignedElsewhere, IReadOnlySet<int> exited)
    {
        var all = activePolicy && selected.Length > 0 && roster.Where(e => e.IsActive).Select(e => e.Id).ToHashSet().SetEquals(selected);
        return selected.Concat(roster.Where(e => !e.IsActive && (existing.Contains(e.Id)
            || all && !assignedElsewhere.Contains(e.Id) && !exited.Contains(e.Id))).Select(e => e.Id)).Distinct().ToArray();
    }

    private static async Task<int[]> IncludeInactivePolicyMembersAsync(MySqlConnection db, IDbTransaction tx, int clientId,
        int groupId, string batchId, bool activePolicy, List<PolicyRosterEmployee> roster, int[] selected)
    {
        var inactive = roster.Where(e => !e.IsActive).Select(e => e.Id).ToArray();
        if (inactive.Length == 0) return selected;
        var memberships = (await db.QueryAsync<(int EmployeeId, bool Destination, bool Active)>(@"
SELECT m.employee_id, (g.id=@GroupId OR (@BatchId<>'' AND g.policy_batch_id=@BatchId)), g.is_active
FROM attendance_group_employees m JOIN attendance_groups g ON g.id=m.attendance_group_id
WHERE g.client_id=@ClientId AND m.employee_id IN @Ids FOR UPDATE",
            new { ClientId = clientId, Ids = inactive, GroupId = groupId, BatchId = batchId }, tx)).ToList();
        var exited = await db.QueryAsync<int>($@"SELECT e.Id FROM employees e
WHERE e.ClientId=@ClientId AND e.Id IN @Ids AND {EmployeeEmploymentRules.LatestAction("e", "@Today")} IN ('Resign','Retire','Terminate')",
            new { ClientId = clientId, Ids = inactive, Today = EmployeeEmploymentRules.Today }, tx);
        return PolicyMembersForSave(roster, selected, activePolicy,
            memberships.Where(m => m.Destination).Select(m => m.EmployeeId).ToHashSet(),
            memberships.Where(m => !m.Destination && m.Active).Select(m => m.EmployeeId).ToHashSet(), exited.ToHashSet());
    }

    // The caller owns the client lock and transaction. No source row is removed
    // until the complete current source set matches the user's reviewed move.
    private static async Task<string?> ApplyReviewedPolicyReassignmentsAsync(MySqlConnection db,
        IDbTransaction tx, int clientId, string batchId, int targetGroupId, int[] employeeIds, bool destinationActive,
        List<AttendancePolicyReassignment>? reviewed)
    {
        if (reviewed is null || reviewed.Count == 0) return null;
        (int EmployeeId, int GroupId)[] current = employeeIds.Length == 0 ? [] : (await db.QueryAsync<(int EmployeeId, int GroupId)>(@"SELECT age.employee_id EmployeeId,age.attendance_group_id GroupId
FROM attendance_group_employees age JOIN attendance_groups g ON g.id=age.attendance_group_id
WHERE g.client_id=@ClientId AND g.is_active=TRUE AND age.employee_id IN @Ids AND g.id<>@TargetGroupId
AND (@BatchId='' OR COALESCE(g.policy_batch_id,'')<>@BatchId)
ORDER BY age.employee_id,g.id FOR UPDATE", new { ClientId = clientId, BatchId = batchId, TargetGroupId = targetGroupId, Ids = employeeIds }, tx)).ToArray();
        var error = ValidateReviewedPolicyReassignments(reviewed, employeeIds, destinationActive, current);
        if (error is not null) return error;
        var sourceIds = reviewed.SelectMany(row => row.FromGroupIds).Distinct().ToArray();
        // The complete current set was checked above; this bounded delete is
        // exactly those reviewed pairs, even when several source groups differ.
        await db.ExecuteAsync(@"DELETE age FROM attendance_group_employees age JOIN attendance_groups g ON g.id=age.attendance_group_id
WHERE g.client_id=@ClientId AND g.is_active=TRUE AND age.employee_id IN @MovedIds AND age.attendance_group_id IN @FromGroupIds",
            new { ClientId = clientId, MovedIds = reviewed.Select(row => row.EmployeeId).ToArray(), FromGroupIds = sourceIds }, tx);
        return null;
    }
}
