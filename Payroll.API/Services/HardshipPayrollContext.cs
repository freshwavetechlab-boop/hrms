using System.Globalization;
using Payroll.API.Models;

namespace Payroll.API.Services;

// A null rate is the existing template/employee input before a rule takes effect.
internal sealed record HardshipRateBand(decimal? Rate, decimal Weight);
internal sealed record HardshipRateSplit(IReadOnlyList<HardshipRateBand> Bands, bool Estimated, bool SplitByDays = false)
{
    public decimal Weighted(Func<decimal?, decimal> value) =>
        Bands.Sum(b => value(b.Rate) * b.Weight) / Bands.Sum(b => b.Weight);
    public string Source => Estimated ? "Estimate: hardship rates weighted by calendar days; dated payable units unavailable"
        : "Posting site / effective hardship rate";
}

internal sealed class HardshipPayrollContext(LocationSalaryRulesDocument rules, DateTime start, DateTime end,
    int workLocationId, IReadOnlyDictionary<int, Dictionary<DateTime, decimal>> siteDays, string employeeCode,
    IReadOnlyDictionary<DateTime, decimal>? recordedDays = null)
{
    private readonly DateTime[] days = Enumerable.Range(0, (end - start).Days + 1).Select(i => start.AddDays(i)).ToArray();

    internal static HardshipPayrollContext? ForTemplate(LocationSalaryRulesDocument rules, string month, int locationId,
        DateTime? start = null, DateTime? end = null)
    {
        if (rules.HardshipRates.Count == 0 || !DateTime.TryParseExact(month + "-01", "yyyy-MM-dd",
            CultureInfo.InvariantCulture, DateTimeStyles.None, out var monthStart)) return null;
        var first = start ?? monthStart;
        var last = end ?? monthStart.AddMonths(1).AddDays(-1);
        return new(rules, first, last, locationId, new Dictionary<int, Dictionary<DateTime, decimal>>(), "Template");
    }

    private decimal? RateAt(int location, DateTime date)
    {
        var category = rules.Locations.FirstOrDefault(row => row.WorkLocationId == location)?.HardshipCategory;
        if (string.IsNullOrEmpty(category)) return null;
        return rules.HardshipRates.Where(row => row.Category.Equals(category,StringComparison.OrdinalIgnoreCase) && row.EffectiveFrom <= DateOnly.FromDateTime(date))
            .MaxBy(row => row.EffectiveFrom)?.Rate;
    }

    internal decimal? MonthlyRate(int location)
    {
        var rates = days.Select(d => RateAt(location, d)).Distinct().Take(2).ToArray();
        if (rates.Length > 1)
            throw new InvalidOperationException("The hardship rate changes within this cycle. Use Location calendar to record the actual dates.");
        return rates.SingleOrDefault();
    }

    internal HardshipPayrollContext WithRecordedDays(IReadOnlyDictionary<DateTime,decimal> recorded) =>
        new(rules, start, end, workLocationId, siteDays, employeeCode, recorded);

    internal HardshipRateSplit? ForLocation(int? forcedLocation, decimal payableDays, bool estimate = false, bool projection = false)
    {
        if (forcedLocation is null && siteDays.Count > 0 && payableDays > 0 && !projection)
        {
            var siteBands=siteDays.SelectMany(site=>site.Value.Where(d=>d.Key>=start && d.Key<=end && d.Value>0)
                .Select(d=>new HardshipRateBand(RateAt(site.Key,d.Key),d.Value))).ToList();
            if(siteBands.Sum(b=>b.Weight)==payableDays)
                return siteBands.Any(b=>b.Rate.HasValue) ? new(siteBands,false) : null;
        }
        var dated = forcedLocation is > 0 ? siteDays.GetValueOrDefault(forcedLocation.Value) : null;
        var location = forcedLocation ?? workLocationId;
        var dates = days.Select(day => (Rate: RateAt(location, day),
            Units: dated is not null ? (decimal?)dated.GetValueOrDefault(day)
                : location == workLocationId && recordedDays?.TryGetValue(day, out var units) == true ? units : null)).ToArray();
        if (dates.All(d => d.Rate is null)) return null;
        var known = !projection && payableDays > 0 && dates.All(d => d.Units.HasValue) && dates.Sum(d => d.Units) == payableDays;
        var calendarWeights = dates.GroupBy(d => d.Rate)
            .Select(group => new HardshipRateBand(group.Key, known ? group.Sum(d => d.Units!.Value) : group.Count()))
            .Where(b => b.Weight > 0).ToArray();
        var ambiguous = calendarWeights.Length > 1 && !known && !projection && payableDays > 0 && payableDays != dates.Length;
        if (ambiguous && !estimate)
            throw new InvalidOperationException($"{employeeCode}: hardship rate changed during this cycle. Record dated payable attendance for the affected posting sites before payroll.");
        return new(calendarWeights, ambiguous);
    }
}
