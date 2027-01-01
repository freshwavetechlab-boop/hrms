using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    internal sealed record ProfilePfRules(List<PfPolicyVersion> Policies, List<PfWageCeilingVersion> Ceilings);

    internal sealed record SalaryProfileCycle(DateTime Start, DateTime End, List<EmployeeBasicPayInfotypeRow> Profiles,
        string? SetupJson = null, PayrollAttendanceSnapshot? Attendance = null, Dictionary<DateOnly, decimal>? Recorded = null,
        ProfilePfRules? PfRules = null, MonthlySalarySplit? SalarySplit = null, decimal? SplitPayable = null,
        IReadOnlySet<DateTime>? ScheduledDates = null);

    private static async Task LoadProfileAttendanceAsync(MySqlConnection db, MySqlTransaction tx, List<PayRunSourceEmployee> employees, string month)
    {
        var split = employees.Where(e => e.SalaryProfiles is { Profiles.Count: > 0 } cycle
            && (cycle.Profiles.Count > 1 || cycle.Profiles[0].EffectiveFrom > cycle.Start || cycle.Profiles[0].EffectiveTo < cycle.End)).ToList();
        if (split.Count == 0) return;
        var days = (await db.QueryAsync<(int EmployeeId, DateTime Day, decimal Units)>(@"
SELECT employee_id, attendance_date, payable_value FROM employee_daily_attendance
WHERE client_id=@clientId AND employee_id IN @ids AND attendance_date BETWEEN @first AND @last",
            new { clientId = employees[0].ClientId, ids = split.Select(e => e.Id).ToArray(),
                first = split.Min(e => e.SalaryProfiles!.Start), last = split.Max(e => e.SalaryProfiles!.End) }, tx))
            .ToLookup(d => d.EmployeeId);
        var allocations = split.Any(e => e.SalaryProfiles!.Profiles.Count > 1)
            ? (await ManualLocationAttendance.ReadAsync(db, tx, split[0].ClientId, month)).SalarySplits : null;
        var ids = split.Where(e => e.SalaryProfiles!.Profiles.Count > 1 &&
            (allocations?.ContainsKey(e.Id) == true || days.Contains(e.Id))).Select(e => e.Id).ToArray();
        var manual = new Dictionary<int, decimal>();
        var dated = new Dictionary<int, AttendanceSalaryDivisor>();
        if (ids.Length > 0)
        {
            var rows = (await db.QueryAsync<(int Id, string Source, decimal Payable)>("""
                SELECT employee_id, source_type, payable_days FROM employee_monthly_attendance
                WHERE client_id=@clientId AND attendance_month=@month AND employee_id IN @ids
                """, new { clientId = split[0].ClientId, month, ids }, tx)).AsList();
            manual = rows.Where(r => MonthlyPayrollCalendar.IsManualMonthly(r.Source)).ToDictionary(r => r.Id, r => r.Payable);
            var datedIds = rows.Where(r => r.Source == "Date-wise").Select(r => r.Id).ToArray();
            if (datedIds.Length > 0)
                dated = await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, split[0].ClientId, month, datedIds);
        }
        ProfilePfRules? pf = null;
        foreach (var employee in split)
        {
            var cycle = employee.SalaryProfiles!;
            var recorded = days[employee.Id].Where(d => d.Day >= cycle.Start && d.Day <= cycle.End)
                .ToDictionary(d => DateOnly.FromDateTime(d.Day), d => d.Units);
            if (cycle.Profiles.Any(r => r.SalaryStructureId != employee.SalaryStructureId))
                pf ??= await ReadProfilePfRulesAsync(db, tx, employee.ClientId);
            employee.SalaryProfiles = cycle with { Recorded = recorded, PfRules = pf,
                ScheduledDates = dated.GetValueOrDefault(employee.Id)?.ScheduledDates,
                SalarySplit = manual.ContainsKey(employee.Id) ? allocations?.GetValueOrDefault(employee.Id) : null,
                SplitPayable = manual.TryGetValue(employee.Id, out var total) ? total : null };
        }
    }

    internal sealed record SalaryShare(EmployeeBasicPayInfotypeRow Profile, DateTime Start, DateTime End, decimal Weight);

    // Prefer dated evidence, then the recorded monthly allocation. Keep the
    // calendar fallback for unallocated months and hypothetical preview totals.
    internal static List<SalaryShare> SalaryShares(SalaryProfileCycle cycle, PayrollAttendanceSnapshot? attendance, decimal payable)
    {
        var days = (cycle.End - cycle.Start).Days + 1;
        var actual = attendance?.Days.Where(d => d.Date >= DateOnly.FromDateTime(cycle.Start)
            && d.Date <= DateOnly.FromDateTime(cycle.End)).ToDictionary(d => d.Date, d => d.PayableValue);
        if (actual is not { Count: > 0 }) actual = cycle.Recorded;
        if (actual is not null && cycle.ScheduledDates is { } scheduled)
            actual = actual.Where(d => scheduled.Contains(d.Key.ToDateTime(TimeOnly.MinValue))).ToDictionary();
        var daily = payable > 0 && actual is not null && actual.Values.Sum() == payable;
        var result = new List<SalaryShare>();
        foreach (var row in cycle.Profiles.OrderBy(r => r.EffectiveFrom))
        {
            var start = row.EffectiveFrom > cycle.Start ? row.EffectiveFrom : cycle.Start;
            var end = row.EffectiveTo is { } last && last < cycle.End ? last : cycle.End;
            if (end < start) continue;
            if (result.Count > 0 && start <= result[^1].End)
                throw new InvalidOperationException($"Basic Pay profiles overlap on {start:dd MMM yyyy}. Edit the profile dates in Employee Master.");
            var fraction = daily ? actual!.Where(d => d.Key >= DateOnly.FromDateTime(start) && d.Key <= DateOnly.FromDateTime(end))
                .Sum(d => d.Value) / payable : ((end - start).Days + 1m) / days;
            result.Add(new(row, start, end, fraction));
        }
        if (result.Count == 0) throw new InvalidOperationException("No Basic Pay profile covers this payroll cycle.");
        if (result.Zip(result.Skip(1)).Any(p => p.First.End.AddDays(1) != p.Second.Start))
            throw new InvalidOperationException("There is a gap between Basic Pay profiles. Check the start and end dates in Employee Master.");
        // An exact daily ledger wins. A different what-if total (including full-month
        // revision previews) must never be calculated using another total's split.
        if (!daily && payable > 0 && result.Count > 1 && cycle.SalarySplit is { } split
            && (cycle.SplitPayable ?? split.Rows.Sum(r => r.PayableDays)) == payable)
        {
            var periods = result.Select(s => SalarySplitRules.Period(s.Profile.Id, s.Start, s.End)).ToList();
            SalarySplitRules.Validate(periods, split.Rows, payable);
            return result.Select((s, i) => s with { Weight = split.Rows[i].PayableDays / payable }).ToList();
        }
        // Monthly payable units already exclude days before joining or after departure.
        // Don't deduct those days a second time for a partial cycle.
        var covered = (result[^1].End - result[0].Start).Days + 1;
        if (!daily && covered < days && payable > 0)
        {
            var denominator = Math.Max(covered, payable);
            return result.Select(r => r with { Weight = ((r.End - r.Start).Days + 1m) / denominator }).ToList();
        }
        return result;
    }

    private static async Task<SalaryProfileCycle?> PreviewProfilesAsync(MySqlConnection db, MySqlTransaction tx,
        PayrollSimulationRequest request, int employeeId, string setupJson)
    {
        // The profile drawer shows one full monthly rate, even during a mid-cycle increment.
        if (request.PreviewSingleProfile) return null;
        var source = new PayRunSourceEmployee { Id = employeeId, ClientId = request.ClientId };
        await LoadEmployeeBasicPayAsync(db, tx, [source], request.PayPeriod, true);
        if (source.SalaryProfiles is not { } cycle) return null;
        if (cycle.PfRules is null && cycle.Profiles.Any(r => r.SalaryStructureId != request.TemplateId))
            cycle = cycle with { PfRules = await ReadProfilePfRulesAsync(db, tx, request.ClientId) };
        return cycle with { SetupJson = setupJson };
    }

    private static SalaryProfileCycle OverrideProfileInputs(SalaryProfileCycle cycle, PayrollSimulationRequest request, PayrollSetupData setup)
    {
        var updated = new List<EmployeeBasicPayInfotypeRow>();
        foreach (var row in cycle.Profiles)
        {
            if (request.Mode == "EmployeeTemplate" && request.TemplateId != row.SalaryStructureId)
            {
                updated.Add(row);
                continue;
            }
            var amounts = ParseSalaryComponentMap(row.SalaryJson);
            foreach (var (key, value) in request.AmountOverrides)
            {
                if (setup.Components.FirstOrDefault(c => c.Id == key) is { } component) amounts.Remove(component.Code);
                amounts[key] = value;
            }
            updated.Add(new() { Id = row.Id, EmployeeId = row.EmployeeId, SalaryStructureId = row.SalaryStructureId,
                EffectiveFrom = row.EffectiveFrom, EffectiveTo = row.EffectiveTo, AnnualCtc = request.AnnualCtc ?? row.AnnualCtc,
                SalaryJson = JsonSerializer.Serialize(amounts), IsBulkSalaryInput = true, ActionType = row.ActionType });
        }
        return cycle with { Profiles = updated };
    }

    private static string? ProfileCappingStatus(PayrollSetupData setup, SalaryProfileCycle? cycle, SalaryStructureSetup structure, string? personalJson) =>
        PfCappingStatus(setup.Components, cycle is { Profiles.Count: > 0 }
            ? setup.Structures.Where(s => cycle.Profiles.Any(p => p.SalaryStructureId == s.Id))
            : [structure], personalJson);

    private static PayrollSetupData ProfilePreviewSetup(PayrollSetupData draft, SalaryProfileCycle? cycle)
    {
        if (cycle?.SetupJson is not { } json) return draft;
        var saved = ReadPayrollSetup(json);
        return draft with
        {
            Components = draft.Components.Concat(saved.Components).DistinctBy(c => c.Id).ToList(),
            Structures = draft.Structures.Concat(saved.Structures).DistinctBy(s => s.Id).ToList()
        };
    }

    private static async Task<ProfilePfRules> ReadProfilePfRulesAsync(MySqlConnection db, MySqlTransaction tx, int clientId) =>
        new(await PfPolicyRepository.ReadVersionsAsync(db, tx, clientId), await PfPolicyRepository.ReadGlobalCeilingsAsync(db, tx));

    private static PfPolicyPeriod? ProfilePfPeriod(PayRunSourceEmployee employee, SalaryShare share, PayrollSetupData setup)
    {
        var cycle = employee.SalaryProfiles!;
        var id = share.Profile.SalaryStructureId;
        if (employee.PfExcluded) return null;
        if (id == employee.SalaryStructureId) return employee.PfPolicyPeriod;
        if (cycle.PfRules is not { } rules || setup.Structures.FirstOrDefault(s => s.Active && s.Id == id) is not { } template)
            return null;
        var start = DateOnly.FromDateTime(share.Start);
        var end = DateOnly.FromDateTime(share.End);
        var versions = PfPolicyCalculator.ApplicableVersions(rules.Policies, id, start, end);
        if (versions.Count == 0) versions = ApplicableGlobalPfVersions(setup, template, rules.Ceilings, start, end);
        if (versions.Count == 0) return null;
        var days = employee.PfPolicyPeriod?.Days;
        if (versions.Count > 1 && days is not { Count: > 0 } && cycle.Recorded is { } recorded)
            days = recorded.Select(d => new PfPolicyAttendanceDay(d.Key, d.Value, "Recorded")).ToList();
        return new(DateOnly.FromDateTime(cycle.Start), DateOnly.FromDateTime(cycle.End), versions, days ?? []);
    }

    // Intersect salary changes with statutory changes, then cap each continuous
    // PF rule once. Different templates can use different bases or rates.
    private static PfComponentSnapshot CombineProfilePf(string templateId, PayrollComponent component, int divisor, decimal payable,
        IEnumerable<(SalaryShare Share, PfPolicyPeriod Period, PfComponentSnapshot Snapshot)> contributions)
    {
        var windows = new List<(PfPolicyPeriod Period, PfPolicyVersion Version, PfContributionRule Rule,
            DateOnly From, DateOnly To, decimal Paid, decimal WageUnits)>();
        foreach (var (share, period, snapshot) in contributions)
        for (var i = 0; i < snapshot.Segments.Count; i++)
        {
            var segment = snapshot.Segments[i];
            var from = DateOnly.FromDateTime(share.Start);
            var to = DateOnly.FromDateTime(share.End);
            if (from < segment.From) from = segment.From;
            if (to > segment.To) to = segment.To;
            if (from > to) continue;
            var version = period.Versions[i];
            var rule = version.Contributions.Single(r => r.ComponentId == component.Id);
            var paid = period.Versions.Count == 1 ? payable * share.Weight
                : segment.Attendance.Count > 0 ? segment.Attendance.Where(d => d.Date >= from && d.Date <= to).Sum(d => d.PayableValue)
                : segment.PayableDays * (to.DayNumber - from.DayNumber + 1) / segment.CalendarDays;
            var units = segment.MonthlyBase * paid;
            if (windows.Count > 0 && windows[^1] is var prev && prev.To.DayNumber + 1 == from.DayNumber
                && prev.Version.Id == version.Id && prev.Version.BaseComponentCode == version.BaseComponentCode
                && prev.Rule.RatePercent == rule.RatePercent && prev.Rule.MonthlyWageCeiling == rule.MonthlyWageCeiling
                && prev.Version.CeilingBasis == version.CeilingBasis && prev.Version.EdliMonthlyWageCeiling == version.EdliMonthlyWageCeiling)
                windows[^1] = (prev.Period, prev.Version, prev.Rule, prev.From, to, prev.Paid + paid, prev.WageUnits + units);
            else windows.Add((period, version, rule, from, to, paid, units));
        }
        if (windows.Count == 0) throw new InvalidOperationException("PF dates do not cover this Basic Pay profile.");
        var segments = windows.Select(w => PfPolicyCalculator.CalculateSegment(w.Period, w.Version, w.Rule, w.From, w.To,
            w.Period.Days.Where(d => d.Date >= w.From && d.Date <= w.To).ToArray(), w.Paid > 0 ? w.WageUnits / w.Paid : 0, divisor, w.Paid)).ToList();
        return PfPolicyCalculator.Summarize(windows[0].Period, templateId, component.Id, component.Code, component.StatutoryType, divisor, payable, segments);
    }

    private static List<CalculatedPayrollComponent> CalculateProfileSalary(PayRunSourceEmployee employee, PayrollSetupData setup,
        string month, int divisor, decimal? present, decimal payable, List<PayrollSimulationLine>? trace, GrossBasis gross)
    {
        var cycle = employee.SalaryProfiles!;
        var shares = SalaryShares(cycle, employee.AttendancePolicySnapshot ?? cycle.Attendance, payable);
        var sameTemplate = shares.Count > 1 && payable > 0 &&
            shares.All(s => s.Profile.SalaryStructureId == shares[0].Profile.SalaryStructureId);
        var siteShares = new List<(decimal Weight, MonthlySplitLine Line)>();
        var parts = new List<(SalaryShare Share, PfPolicyPeriod? Period, List<CalculatedPayrollComponent> Lines, List<PayrollSimulationLine> Trace)>();
        foreach (var share in shares)
        {
            var profile = share.Profile;
            var part = employee.HistoricalContextClone();
            part.SalaryProfiles = null;
            part.Wages = employee.Wages?.ForProfile(share.Start, share.End, payable);
            part.DeferSplitLevies = true;
            part.EffectiveSalaryHistoryId = profile.Id;
            part.SalaryStructureId = profile.SalaryStructureId;
            part.SalaryInputTemplateId = profile.SalaryStructureId;
            part.PfPolicyPeriod = ProfilePfPeriod(employee, share, setup);
            part.AnnualCtc = profile.AnnualCtc;
            part.SalaryJson = profile.SalaryJson;
            part.SalaryComponents = ParseSalaryComponentMap(profile.SalaryJson);
            if (string.IsNullOrWhiteSpace(part.SalaryStructureId))
                throw new InvalidOperationException($"Assign a salary template to the Basic Pay profile starting {profile.EffectiveFrom:dd MMM yyyy}.");
            if (part.ManagedLocationContext is not null) part.LocationParts = null;
            var detail = trace is null ? null : new List<PayrollSimulationLine>();
            // A full-cycle equivalent uses the existing divisor, daily-rate, overtime and
            // attendance rules. Only the fraction of that result earned here is retained.
            var lines = CalculateConfiguredSalary(part, setup, month, divisor, present, payable, detail, gross,
                deferProfileSlabs: sameTemplate && employee.ReviewedProfessionalTax is null);
            parts.Add((share, part.PfPolicyPeriod, lines, detail ?? []));
            if (part.MonthlySplit is not null)
                siteShares.AddRange(part.MonthlySplit.Select(line => (share.Weight, line)));
            if (part.ManagedLocationContext is not null) employee.LocationParts = part.LocationParts;
        }
        void ApplySplit(List<CalculatedPayrollComponent> salary)
        {
            if (siteShares.Count == 0) return;
            employee.MonthlySplit = siteShares.GroupBy(s => s.Line.WorkLocationId).Select(group =>
            {
                var site = group.First().Line;
                return new MonthlySplitLine { WorkLocationId = site.WorkLocationId, State = site.State, Name = site.Name,
                    PayableDays = site.PayableDays, HardshipRate = site.HardshipRate,
                    Gross = decimal.Round(group.Sum(v => v.Line.Gross * v.Weight), 2),
                    HardshipAmount = decimal.Round(group.Sum(v => v.Line.HardshipAmount * v.Weight), 2) };
            }).ToList();
            ApplyMonthlySplitLevies(employee, setup, month, salary, employee.MonthlySplit, trace);
        }
        if (parts.Count == 1 && shares[0].Weight == 1)
        {
            trace?.AddRange(parts[0].Trace);
            ApplySplit(parts[0].Lines);
            return parts[0].Lines;
        }
        var factor = payable / divisor;
        var groups = parts.SelectMany(p => p.Lines.Select(l => (p.Share, p.Period, Line: l, Trace: p.Trace.FirstOrDefault(t => t.Code == l.Component.Code))))
            .GroupBy(x => x.Line.Component.Id).ToList();
        var monthly = groups.ToDictionary(g => g.First().Line.Component.Code, g => g.Sum(x => x.Line.Monthly * x.Share.Weight), StringComparer.OrdinalIgnoreCase);
        var results = new List<CalculatedPayrollComponent>();
        var monthlyRules = new List<PayrollComponent>();
        foreach (var group in groups)
        {
            var last = group.Last();
            var component = last.Line.Component;
            if (shares.Count > 1 && payable > 0 && IsProfileMonthlyLevy(component))
            {
                var paid = group.Where(x => x.Share.Weight > 0).Select(x => x.Line).ToList();
                if (paid.Count > 0 && IsMonthlyProfileRule(paid))
                    monthlyRules.Add(paid[^1].Component);
            }
            // When profiles use different templates preserve the precision of
            // each share. A single template posts the combined component once.
            var precision = group.All(item => item.Line.Precision == last.Line.Precision)
                ? last.Line.Precision : TemplatePrecision.Legacy;
            decimal Round(decimal value) => PostAmount(value, precision, gross);
            var equivalent = Round(monthly[component.Code]);
            var raw = group.Sum(item => (item.Line.BeforeRounding ?? item.Line.EarnedOverride ?? (item.Line.DailyRate is decimal dailyRate
                ? dailyRate * payable : item.Line.Component.ProRata ? item.Line.Monthly * factor : item.Line.Monthly)) * item.Share.Weight);
            var earned = Round(raw);
            var governed = group.Where(x => x.Line.PfPolicy is not null).ToList();
            var pf = governed.Count == 0 ? null : CombineProfilePf(employee.SalaryStructureId, component, divisor, payable,
                governed.Select(x => (x.Share, x.Period!, x.Line.PfPolicy!)));
            if (pf is not null)
            {
                var manual = group.Where(x => x.Line.PfPolicy is null).Sum(x => x.Line.Monthly * x.Share.Weight);
                raw = earned = equivalent = Round(pf.Contribution + manual);
            }
            results.Add(new(component with { ProRata = false }, equivalent, pf, EarnedOverride: earned,
                EsicCovered: group.Any(x => x.Line.EsicCovered == true && x.Share.Weight > 0)) { Precision = precision });
            if (trace is not null && last.Trace is { } line)
                trace.Add(line with { Monthly = equivalent, Earned = earned, Raw = raw, ProRata = false, DailyRate = null,
                    Rounding = pf is null ? RoundingDescription(precision) : line.Rounding,
                    TemplateRoundingDigits = TemplateDigits(precision), UnroundedEarned = raw, LocationParts = null,
                    Substituted = string.Join(" + ", group.Select(x => $"{x.Share.Start:dd MMM}–{x.Share.End:dd MMM} ({x.Share.Weight:P2})")) });
        }
        // Use posted earnings across profiles before state-specific location rules.
        if (monthlyRules.Count > 0)
            ApplyProfileMonthlyRules(employee, month, divisor, present, payable, gross, shares, results, monthlyRules, trace);
        ApplySplit(results);
        return results;
    }
}
