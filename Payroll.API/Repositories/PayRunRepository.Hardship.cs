using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class PayRunRepository
{
    private sealed record HardshipPosting(int EmployeeId, int WorkLocationId, DateTime EffectiveFrom, DateTime? EffectiveTo);

    private static async Task LoadSalaryRateContextsAsync(MySqlConnection db, MySqlTransaction tx, LocationSalaryRulesDocument rules,
        IReadOnlyCollection<PayRunSourceEmployee> employees, string month, IReadOnlyCollection<ManualLocationAttendanceRow> manualRows,
        bool wageProjection = false)
    {
        if (employees.Count == 0 || rules.HardshipRates.Count == 0 && rules.WageRates.Count == 0) return;
        if (employees.Any(e => e.ClientId != rules.ClientId)) throw new InvalidOperationException("The salary rate schedule belongs to a different client.");
        var ids = employees.Select(e => e.Id).ToArray();
        var cycles = await ReadEmployeePayrollCyclesAsync(db, tx, rules.ClientId, ids, month);
        var ranges = employees.ToDictionary(e => e.Id, e => {
            var cycle = cycles.GetValueOrDefault(e.Id);
            return CycleRangeFor(month, (int)(cycle?.StartDay ?? 1), (int)(cycle?.EndDay ?? 31));
        });
        var start = ranges.Values.Min(c => c.Start); var end = ranges.Values.Max(c => c.End);
        var hardshipActive = !wageProjection && rules.HardshipRates.Any(rate => rate.EffectiveFrom <= DateOnly.FromDateTime(end));
        if (!hardshipActive && rules.WageRates.Count == 0) return;
        var postings = !hardshipActive ? null : (await db.QueryAsync<HardshipPosting>("""
            SELECT EmployeeId,WorkLocationId,EffectiveFrom,EffectiveTo FROM employee_it0001_org_assignment
            WHERE ClientId=@clientId AND EmployeeId IN @ids AND EffectiveFrom<=@end AND (EffectiveTo IS NULL OR EffectiveTo>=@start)
            ORDER BY EffectiveFrom DESC,Id DESC
            """, new { clientId=rules.ClientId, ids, start, end }, tx)).ToLookup(p => p.EmployeeId);
        var dailyByEmployee = new Dictionary<int, Dictionary<DateTime, decimal>>();
        var siteRows = manualRows.ToLookup(row => row.EmployeeId);
        var split = new List<int>();
        foreach (var e in employees)
        {
            var range = ranges[e.Id];
            var locations = new Dictionary<int,Dictionary<DateTime,decimal>>();
            if (siteRows.Contains(e.Id) && ManualLocationAttendance.Validate(month, siteRows[e.Id].ToList()).Single().Complete)
                foreach (var row in siteRows[e.Id])
                    locations[row.WorkLocationId] = row.Days.Keys.ToDictionary(day => PayPeriodStart(month).AddDays(day-1),
                        day => ManualLocationAttendance.Units(row, day).Payable);
            e.Wages = CategoryWages.ForPeriod(rules, e.ClientId, e.PayrollSkillCategory, month, range.Start, range.End);
            if (!wageProjection && e.Wages is { Changes: true } wages)
            {
                if (locations.Count == 0) split.Add(e.Id);
                else e.Wages = wages with { Sites = locations, Paid = locations.Values.SelectMany(site => site)
                    .GroupBy(day => day.Key).ToDictionary(group => group.Key, group => group.Sum(day => day.Value)) };
            }
            if (postings is null) continue;
            var days = Enumerable.Range(0,(range.End-range.Start).Days+1).Select(offset => {
                var date = range.Start.AddDays(offset);
                var posting = postings[e.Id].FirstOrDefault(p => p.EffectiveFrom <= date && (p.EffectiveTo is null || p.EffectiveTo >= date));
                return new HardshipPayrollContext.Day(date, posting?.WorkLocationId ?? e.WorkLocationId);
            }).ToArray();
            var context = new HardshipPayrollContext(rules,days,locations,e.EmployeeCode,postings.Contains(e.Id));
            e.Hardship=context;
            if (locations.Count == 0 && context.ForLocation(null, days.Length)?.Bands.Count > 1)
                split.Add(e.Id);
        }
        if (split.Count == 0) return;
        var resolved = await WeeklyOffAttendanceService.ResolveAsync(db,tx,rules.ClientId,split.Distinct().ToArray(),start,end);
        foreach (var group in resolved.Days.GroupBy(day => day.EmployeeId))
            dailyByEmployee[group.Key] = group.Where(day => !day.Pending).ToDictionary(day => day.Date.Date, day => day.PayableValue);
        foreach (var e in employees)
            if (dailyByEmployee.TryGetValue(e.Id, out var recorded))
            {
                if (e.Hardship is not null) e.Hardship = e.Hardship.WithRecordedDays(recorded);
                if (e.Wages is not null) e.Wages = e.Wages with { Paid = recorded };
            }
    }

    private static bool UsesHardshipFormula(IEnumerable<PayrollComponent> components, SalaryStructureSetup structure) =>
        components.Any(c => c.Active && c.Category == "Correction" && c.Code.Equals("HARDSHIP_RATE",StringComparison.OrdinalIgnoreCase)
            && structure.Lines.Any(l => l.ComponentId == c.Id));

    private static bool ReferencesHardshipRate(string formula) =>
        FormulaReferences(formula).Contains("HARDSHIP_RATE",StringComparer.OrdinalIgnoreCase);
}
