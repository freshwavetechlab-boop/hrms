using System.Globalization;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class SalarySplitRules
{
    internal static SalarySplitPeriod Period(long id, DateTime start, DateTime end) =>
        new(id.ToString(CultureInfo.InvariantCulture), DateOnly.FromDateTime(start), DateOnly.FromDateTime(end), 0);

    internal static bool Matches(IReadOnlyList<SalarySplitPeriod> expected, IReadOnlyList<SalarySplitPeriod> rows) =>
        expected.Count == rows.Count && expected.Zip(rows).All(pair =>
            pair.Second is not null && pair.First == (pair.Second with { PayableDays = 0 }));

    internal static void Validate(IReadOnlyList<SalarySplitPeriod> periods, IReadOnlyList<SalarySplitPeriod> rows,
        decimal payable, bool allowExtra = true)
    {
        if (periods.Count < 2 || !Matches(periods, rows))
            throw new InvalidOperationException("Salary profiles changed. Review Salary Split for this payroll cycle.");
        if (periods.Zip(periods.Skip(1)).Any(p => p.First.End.AddDays(1) != p.Second.Start))
            throw new InvalidOperationException("Check gaps or overlaps in the employee's Basic Pay profile dates.");
        if (rows.Any(r => r.PayableDays < 0 || r.PayableDays > SalaryDivisorRules.MaximumPayableUnits ||
            decimal.Round(r.PayableDays, 2) != r.PayableDays ||
            !allowExtra && r.PayableDays > r.End.DayNumber - r.Start.DayNumber + 1))
            throw new InvalidOperationException("Check each profile's payable days and use up to two decimal places.");
        if (payable <= 0 || rows.Sum(r => r.PayableDays) != payable)
            throw new InvalidOperationException("Salary Split must add up to the saved monthly payable days.");
    }

    internal static SalarySplitView View(List<SalarySplitPeriod> periods, decimal payable,
        IReadOnlyDictionary<DateOnly, decimal> daily, MonthlySalarySplit? saved, long revision, bool dated)
    {
        if (daily.Count > 0 && daily.Values.Sum() == payable && payable > 0)
            return new(revision, true, false, false, periods.Select(p => p with
            {
                PayableDays = daily.Where(d => d.Key >= p.Start && d.Key <= p.End).Sum(d => d.Value)
            }).ToList());
        if (dated) return new(revision, true, false, true, periods);
        var valid = saved is not null && Matches(periods, saved.Rows) && saved.Rows.Sum(p => p.PayableDays) == payable;
        return new(revision, false, saved is not null, saved is not null && !valid, valid ? saved!.Rows : periods);
    }
}
