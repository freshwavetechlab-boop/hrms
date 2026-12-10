using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class SalaryTaxCalculation
{
    internal static string TaxYear(DateTime paymentDate)
    {
        var start = paymentDate.Month >= 4 ? paymentDate.Year : paymentDate.Year - 1;
        return $"{start}-{(start + 1) % 100:00}";
    }

    internal static decimal SlabTax(decimal income, IEnumerable<TaxSlab> slabs) => slabs.Sum(slab =>
        Math.Max(0, Math.Min(income, slab.IncomeTo ?? income) - slab.IncomeFrom) * slab.RatePercent / 100m);

    internal static IReadOnlyList<TaxSlab> ApplyResidentOldAgeRelief(IReadOnlyList<TaxSlab> slabs, string regime, bool resident,
        DateTime? dateOfBirth, DateTime taxYearEnd)
    {
        if (regime != "Old" || !resident || dateOfBirth is not DateTime birth) return slabs;
        // A birthday on 1 April qualifies on the preceding 31 March.
        var ageCutoff = taxYearEnd.AddDays(1);
        var exemption = birth <= ageCutoff.AddYears(-80) ? 500_000m : birth <= ageCutoff.AddYears(-60) ? 300_000m : 0m;
        if (exemption == 0) return slabs;
        return slabs.Where(slab=>slab.RatePercent==0 || !slab.IncomeTo.HasValue || slab.IncomeTo.Value>exemption)
            .Select(slab=>new TaxSlab { Id=slab.Id, RuleVersionId=slab.RuleVersionId, Regime=slab.Regime,
                IncomeFrom=slab.RatePercent==0?slab.IncomeFrom:Math.Max(slab.IncomeFrom,exemption),
                IncomeTo=slab.RatePercent==0?Math.Max(slab.IncomeTo??0,exemption):slab.IncomeTo, RatePercent=slab.RatePercent })
            .ToArray();
    }

    internal static decimal Rebate(decimal income, decimal slabTax, TaxRebateRule? rule, string regime, bool resident)
    {
        if (!resident || rule is null) return 0;
        if (income <= rule.IncomeLimit) return Math.Min(slabTax, rule.RebateAmount);
        return regime == "New" && rule.IncomeLimit == 1_200_000m && rule.RebateAmount == 60_000m
            ? Math.Max(0, slabTax - (income - rule.IncomeLimit)) : 0;
    }

    internal static (decimal Surcharge, decimal Relief) Surcharge(decimal income, decimal tax, string regime,
        IReadOnlyList<TaxSurcharge> brackets, IReadOnlyList<TaxSlab> slabs)
    {
        var current = brackets.FirstOrDefault(row => income >= row.IncomeFrom && (!row.IncomeTo.HasValue || income <= row.IncomeTo));
        // The shared schedule may stop at the Old regime's final threshold.
        // Continue the New regime's 25% band when it has no higher override.
        if (current is null && regime == "New" && brackets.FirstOrDefault() is { SurchargePercent: 25, IncomeTo: decimal end } last && income > end)
            current = last;
        decimal Rate(TaxSurcharge? row) => regime == "New" ? Math.Min(25m, row?.SurchargePercent ?? 0) : row?.SurchargePercent ?? 0;
        var rate = Rate(current);
        var surcharge = tax * rate / 100m;
        if (current is null || rate == 0) return (surcharge, 0);
        var previous = brackets.FirstOrDefault(row => row.IncomeFrom < current.IncomeFrom);
        if (rate <= Rate(previous)) return (surcharge, 0);
        var threshold = previous?.IncomeTo ?? current.IncomeFrom;
        var taxAtThreshold = SlabTax(threshold, slabs) * (1 + Rate(previous) / 100m);
        return (surcharge, Math.Min(surcharge, Math.Max(0, tax + surcharge - taxAtThreshold - (income - threshold))));
    }

    internal static bool SameWithholdingMonth(DateTime projected, DateTime actual) => projected.Year == actual.Year && projected.Month == actual.Month;

    internal static decimal RoundToTenRupees(decimal amount) => Math.Round(Math.Max(0,amount)/10m,0,MidpointRounding.AwayFromZero)*10m;

    internal static decimal HraExemption(ReviewedHraPeriod period, TaxHraRule rule)
    {
        var salaryLimit = period.EligibleSalary * (period.Metro ? rule.MetroSalaryPercent : rule.NonMetroSalaryPercent) / 100m;
        var rentLimit = period.RentPaid - period.EligibleSalary * rule.RentMinusBasicPercent / 100m;
        return Math.Max(0, Math.Min(period.Hra, Math.Min(salaryLimit, rentLimit)));
    }
}
