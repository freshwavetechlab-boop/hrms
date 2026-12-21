using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    private static async Task<HashSet<int>> ReadPayrollEligibleIdsAsync(MySqlConnection db, MySqlTransaction tx,
        CreatePayRunRequest request, IReadOnlyCollection<int> candidateIds, bool offCycle = false)
    {
        if (candidateIds.Count == 0) return [];
        var employment = offCycle ? EmployeeEmploymentRules.EligibleInMonth("e", "@PayPeriod")
            : EmployeeEmploymentRules.EligibleInPolicyCycle("e", "@PayPeriod");
        var candidates = (await db.QueryAsync<PayRunSourceEmployee>($"""
            SELECT e.Id,e.ClientId,e.AnnualCtc,e.SalaryStructureId,e.SalaryJson
            FROM employees e WHERE e.ClientId=@ClientId AND e.Id IN @Ids AND e.IsActive=TRUE AND {employment}
            """, new { request.ClientId, request.PayPeriod, Ids = candidateIds.ToArray() }, tx)).AsList();
        var currentCtc = await EmployeeRepository.ReadCurrentPayrollCtcAsync(db, tx, request.ClientId, candidates);
        await LoadEmployeeBasicPayAsync(db, tx, candidates, request.PayPeriod, applyTemplatePolicy: true);
        return candidates.Where(employee => employee.AnnualCtc > 0 && (currentCtc[employee.Id] > 0 || employee.SalaryProfiles is { Profiles.Count: > 0 }))
            .Select(employee => employee.Id).ToHashSet();
    }
}
