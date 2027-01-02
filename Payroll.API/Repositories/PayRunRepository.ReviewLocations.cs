using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    // Project saved sites without multiplying an employee's salary or component rows.
    // Use the same as-of assignment as the final billing report for unsplit employees.
    private static async Task LoadReviewLocationsAsync(MySqlConnection connection, PayRun run)
    {
        if (run.Employees.Count == 0) return;
        var sites = await connection.QueryAsync<(int RowId, int SiteId, string Name, string State)>("""
            SELECT DISTINCT p.Id, COALESCE(part.SiteId,w.Id,0), COALESCE(w.Name,CONCAT('#',part.SiteId),''),
                COALESCE(w.State,'')
            FROM payruns r
            JOIN payrunemployees p ON p.PayRunId=r.Id AND p.ClientId=r.ClientId
            LEFT JOIN employees e ON e.Id=p.EmployeeId AND e.ClientId=p.ClientId
            LEFT JOIN JSON_TABLE(p.DetailsJson,'$[*].locationParts[*]' COLUMNS(SiteId INT PATH '$.WorkLocationId')) part ON part.SiteId>0
            LEFT JOIN employee_it0001_org_assignment a ON a.Id=(
                SELECT org.Id FROM employee_it0001_org_assignment org WHERE org.EmployeeId=p.EmployeeId AND org.ClientId=p.ClientId
                AND org.EffectiveFrom<=DATE(COALESCE(r.ProcessingCompletedAt,r.CreatedAt))
                AND (org.EffectiveTo IS NULL OR org.EffectiveTo>=DATE(COALESCE(r.ProcessingCompletedAt,r.CreatedAt)))
                AND org.CreatedAt<=COALESCE(r.ProcessingCompletedAt,r.CreatedAt)
                ORDER BY org.EffectiveFrom DESC,org.Id DESC LIMIT 1)
            LEFT JOIN worklocations w ON w.ClientId=p.ClientId AND w.Id=COALESCE(part.SiteId,
                IF(e.UpdatedAt<=COALESCE(r.ProcessingCompletedAt,r.CreatedAt),e.WorkLocationId,a.WorkLocationId))
            WHERE r.Id=@Id AND r.ClientId=@ClientId
            """, new { run.Id, run.ClientId });
        var byRow = sites.ToLookup(s => s.RowId);
        foreach (var employee in run.Employees)
            SetReviewLocations(employee, byRow[employee.Id].Select(s => (s.SiteId,s.Name,s.State)));
    }

    internal static void SetReviewLocations(PayRunEmployee employee, IEnumerable<(int Id, string Name, string State)> sites)
    {
        var list = sites.DistinctBy(s => s.Id).OrderBy(s => s.Id).ToArray();
        employee.WorkLocationName = string.Join(" / ", list.Select(s => s.Name.Trim()).Where(s => s.Length > 0));
        employee.WorkState = string.Join(" / ", list.Select(s => string.IsNullOrWhiteSpace(s.State) ? "Unmapped" : s.State.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase));
    }
}
