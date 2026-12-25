using System.Globalization;
using Payroll.API.Models;

namespace Payroll.API.Services;

// Only the formula decides how to apply attendance and any part-time factor.
internal sealed record CategoryWages(DateTime Start, DateTime End, CategoryWageRate[] Rates,
    IReadOnlyDictionary<DateTime, decimal>? Paid = null,
    IReadOnlyDictionary<int, Dictionary<DateTime, decimal>>? Sites = null)
{
    internal static void Save(LocationSalaryRulesDocument rules, CategoryWageRate? input, IEnumerable<string> categories)
    {
        if (input is null || string.IsNullOrWhiteSpace(input.Category) || input.EffectiveFrom == default
            || input.Rate is <= 0 or > 1_000_000_000m || decimal.Round(input.Rate, 2) != input.Rate)
            throw new InvalidOperationException("Choose a category, an effective date and a positive daily wage with up to two decimal places.");
        if (input.EsicEligibilityDays is < 1 or > 31)
            throw new InvalidOperationException("Enter 1 to 31 ESIC eligibility days or leave blank for monthly wages.");
        var token = EmployeeSkillFormula.Token(input.Category);
        var category = EmployeeSkillFormula.StandardCategories.Concat(categories)
            .FirstOrDefault(c => EmployeeSkillFormula.Token(c) == token)
            ?? throw new InvalidOperationException("Choose an active employee category for this client.");
        rules.WageRates.RemoveAll(r => r.EffectiveFrom == input.EffectiveFrom && EmployeeSkillFormula.Token(r.Category) == token);
        rules.WageRates.Add(input with { Category = category });
    }

    internal static CategoryWages? ForPeriod(LocationSalaryRulesDocument rules, int clientId, string? category,
        string month, DateTime? start = null, DateTime? end = null)
    {
        if (rules.WageRates.Count == 0 || string.IsNullOrWhiteSpace(category)) return null;
        if (rules.ClientId != clientId) throw new InvalidOperationException("Wage rates belong to another client.");
        if (!DateTime.TryParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var first)) return null;
        var last = end ?? first.AddMonths(1).AddDays(-1);
        var token = EmployeeSkillFormula.Token(category);
        var rates = rules.WageRates.Where(r => r.EffectiveFrom <= DateOnly.FromDateTime(last) && EmployeeSkillFormula.Token(r.Category) == token)
            .OrderByDescending(r => r.EffectiveFrom).ToArray();
        return rates.Length == 0 ? null : new(start ?? first, last, rates);
    }

    // Changing just the eligibility setting does not require dated attendance.
    internal bool Changes => Rates[0].EffectiveFrom > DateOnly.FromDateTime(Start)
        && (Rates.FirstOrDefault(r => r.EffectiveFrom <= DateOnly.FromDateTime(Start))?.Rate != Rates[0].Rate
            || Rates.Any(r => r.EffectiveFrom > DateOnly.FromDateTime(Start) && r.Rate != Rates[0].Rate));
    internal int? EsicEligibilityDays => Rates[0].EsicEligibilityDays;

    internal CategoryWages ForSite(int id) =>
        Sites?.TryGetValue(id, out var site) == true ? this with { Paid = site } : this;

    internal CategoryWages? ForProfile(DateTime start, DateTime end, decimal cyclePayable)
    {
        if (!Changes || start == Start && end == End) return this;
        var rates = Rates.Where(rate => rate.EffectiveFrom <= DateOnly.FromDateTime(end)).ToArray();
        if (rates.Length == 0) return null;
        var part = this with { Start = start, End = end, Rates = rates };
        // The profile calculation uses full-cycle attendance, then applies its share once.
        if (!part.Changes || Sites is not null || Paid is null
            || Paid.Where(d => d.Key >= Start && d.Key <= End).Sum(d => d.Value) != cyclePayable) return part;
        var units = Paid.Where(d => d.Key >= start && d.Key <= end).Sum(d => d.Value);
        return units > 0 && part.Resolve(units, (end - start).Days + 1) is decimal rate
            ? part with { Rates = [rates[0] with { EffectiveFrom = DateOnly.FromDateTime(start), Rate = rate }] } : part;
    }

    internal decimal? Resolve(decimal payable, int divisor)
    {
        if (!Changes) return Rates[0].Rate;
        var dates = Enumerable.Range(0, (End - Start).Days + 1).Select(i => Start.AddDays(i)).ToArray();
        var known = payable > 0 && Paid is not null && dates.Sum(d => Paid.GetValueOrDefault(d)) == payable;
        if (!known && payable > 0 && payable != divisor && payable != dates.Length)
            throw new InvalidOperationException("The category wage changes in this cycle. Record dated payable attendance to apply both rates.");
        decimal wages = 0;
        foreach (var date in dates)
        {
            var units = known ? Paid!.GetValueOrDefault(date) : 1m;
            if (units == 0) continue;
            var rate = Rates.FirstOrDefault(r => r.EffectiveFrom <= DateOnly.FromDateTime(date));
            if (rate is null) return null;
            wages += units * rate.Rate;
        }
        return wages / (known ? payable : dates.Length);
    }
}
