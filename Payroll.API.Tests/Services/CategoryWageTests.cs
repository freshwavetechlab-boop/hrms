using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class CategoryWageTests
{
    private static LocationSalaryRulesDocument Rates() => new()
    {
        ClientId = 1,
        WageRates = [new("Skilled", new(2026, 9, 1), 900), new("Skilled", new(2026, 10, 26), 1024),
            new("Unskilled", new(2026, 9, 1), 840)]
    };

    private static PayrollSimulationRequest Scenario(string category, string type = "Full Time")
    {
        var basic = new PayrollReviewComponent("1", "BASIC", "Earning", "Regular Earning", "None", "Formula", "",
            "IF(SKILL_IS_FIXED, 20000, WAGE_RATE * PAYROLL_DAYS / IF(EMPLOYEE_TYPE_IS_PART_TIME,2,1))", "", true, true, true, 1, "Fixed Pay");
        return new() { Mode = "Template", ClientId = 1, TemplateId = "Main", AnnualCtc = 120000,
            SkillCategory = category, EmploymentType = type, PayrollDays = 30, PresentDays = 15, PayableDays = 15, PayPeriod = "2026-11",
            Snapshot = new("Template", 1, "", 120000, [basic], [new("1")]) };
    }

    [Fact]
    public void EditsAreScopedByClientCategoryAndDate()
    {
        var rules = Rates();
        CategoryWages.Save(rules, new("skilled", new(2026, 10, 26), 1050.75m), ["Skilled"]);
        CategoryWages.Save(rules, new("Unskilled - Area B", new(2026, 9, 1), 704), ["Unskilled - Area B"]);
        Assert.Equal(4, rules.WageRates.Count);
        Assert.Equal(1050.75m, CategoryWages.ForPeriod(rules, 1, "Skilled", "2026-11")!.Resolve(30, 30));
        Assert.Equal(900m, CategoryWages.ForPeriod(rules, 1, "Skilled", "2026-10", new(2026,9,26), new(2026,10,25))!.Resolve(30, 30));
        Assert.Equal(840m, CategoryWages.ForPeriod(rules, 1, "Unskilled", "2026-11")!.Resolve(30, 30));
        Assert.Equal(704m, CategoryWages.ForPeriod(rules, 1, "Unskilled - Area B", "2026-11")!.Resolve(30, 30));
        Assert.Null(CategoryWages.ForPeriod(rules, 1, "Skilled", "2026-08"));
        Assert.Throws<InvalidOperationException>(() => CategoryWages.ForPeriod(rules, 2, "Skilled", "2026-11"));
        Assert.Throws<InvalidOperationException>(() => CategoryWages.Save(rules, new("Unknown", new(2026,9,1), 400), []));
        Assert.Throws<InvalidOperationException>(() => CategoryWages.Save(rules, new("Skilled", new(2026,9,1), 0), []));
    }

    [Theory]
    [InlineData("Skilled", "Full Time", 15360)]
    [InlineData("Skilled", "Part-Time", 7680)]
    [InlineData("Fixed", "Full Time", 10000)]
    public void TemplateAndSplitUseTheSameDailyWageWithoutProratingTwice(string category, string type, int expected)
    {
        var request = Scenario(category, type);
        var rules = Rates();
        request.Wages = CategoryWages.ForPeriod(rules, 1, category, request.PayPeriod);
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        Assert.Equal(expected, result.Gross);
        request.LocationInputs = [new(1, 6, 6), new(2, 9, 9)];
        var locations = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 1, Name = $"Site {id}" });
        var split = PayRunRepository.SimulateManagedTemplate(request, rules, locations);
        Assert.True(split.Complete, string.Join(" | ", split.Issues.Select(i => i.Message)));
        Assert.Equal(expected, split.Gross);
        if (category == "Fixed") return;
        Assert.Equal(1024, result.Lines.Single().Inputs["WAGE_RATE"]);
        Assert.Equal(1024, split.Lines.Single().Inputs["WAGE_RATE"]);
    }

    [Fact]
    public void EligibilityDaysAreOptionalAndVersionedWithTheCategoryRate()
    {
        var rules = Rates();
        var rate = new CategoryWageRate("Skilled", new(2026, 11, 1), 794, 26);
        CategoryWages.Save(rules, rate, ["Skilled"]);
        Assert.Equal(26, CategoryWages.ForPeriod(rules, 1, "Skilled", "2026-11")!.EsicEligibilityDays);
        Assert.Null(CategoryWages.ForPeriod(rules, 1, "Skilled", "2026-10")!.EsicEligibilityDays);
        Assert.Null(CategoryWages.ForPeriod(rules, 1, "Unskilled", "2026-11")!.EsicEligibilityDays);
        foreach (var invalid in new[] { 0, 32 })
            Assert.Throws<InvalidOperationException>(() => CategoryWages.Save(rules, rate with { EsicEligibilityDays = invalid }, ["Skilled"]));
        CategoryWages.Save(rules, rate with { EsicEligibilityDays = null }, ["Skilled"]);
        Assert.Null(CategoryWages.ForPeriod(rules, 1, "Skilled", "2026-11")!.EsicEligibilityDays);
        CategoryWages.Save(rules, rate with { EffectiveFrom = new(2026, 11, 15) }, ["Skilled"]);
        var current = CategoryWages.ForPeriod(rules, 1, "Skilled", "2026-11")!;
        Assert.Equal(26, current.EsicEligibilityDays);
        Assert.Equal(794m, current.Resolve(27, 31));
    }

    [Theory]
    [InlineData("Skilled", "Full Time", 794, 26, 21438, 161, 697)]
    [InlineData("Skilled", "Full Time", 794, null, 21438, 0, 0)]
    [InlineData("Skilled", "Full Time", 1024, 26, 27648, 0, 0)]
    [InlineData("Skilled", "Part Time", 1024, 26, 13824, 104, 449)]
    [InlineData("Fixed", "Full Time", 794, 26, 18900, 0, 0)]
    public void CategoryDaysScaleOnlyEsicEligibilityAcrossTemplateAndSplit(string category, string type, int rate,
        int? days, int gross, int employee, int employer)
    {
        var request = Scenario(category, type);
        request.PayrollDays = 31;
        request.PresentDays = request.PayableDays = 27;
        // Fixed pay above the ceiling stays ineligible even when earned pay is below it.
        var basic = request.Snapshot!.Components[0];
        request.Snapshot.Components[0] = basic with { Formula = basic.Formula.Replace("20000", "21700") };
        request.Snapshot!.Components.AddRange([
            new("2", "EE", "Deduction", "Statutory Deduction", "ESI Employee", "Formula", "", "ROUND(BASIC_EARNED*0.75%,0)", "", false, false, true, 2, "Fixed Pay"),
            new("3", "ER", "Benefit", "Employer Contribution", "ESI Employer", "Formula", "", "ROUND(BASIC_EARNED*3.25%,0)", "", false, false, true, 3, "Fixed Pay")
        ]);
        request.Snapshot.Lines.AddRange([new("2"), new("3")]);
        var rules = Rates();
        rules.WageRates.Add(new("Skilled", new(2026,11,1), rate, days));
        request.Wages = CategoryWages.ForPeriod(rules, 1, category, request.PayPeriod);
        var policy = new EsicPolicy(true, 21000);
        var ordinary = PayRunRepository.SimulateTemplate(request, esicPolicy: policy);
        request.LocationInputs = [new(1, 12, 12), new(2, 15, 15)];
        var locations = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 1, IsActive = true });
        var split = PayRunRepository.SimulateManagedTemplate(request, rules, locations, esicPolicy: policy);
        foreach (var result in new[] { ordinary, split })
        {
            Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
            Assert.Equal(gross, result.Gross);
            Assert.Equal(employee, result.Deductions);
            Assert.Equal(employer, result.Benefits);
        }
    }

    [Fact]
    public void MidCycleChangeRespectsEachBasicPayProfileAndPaidDates()
    {
        var request = Scenario("Skilled");
        var first = new DateTime(2026, 11, 1);
        var paid = new Dictionary<DateTime, decimal> { [first] = 1, [first.AddDays(15)] = 1, [first.AddDays(25)] = 1 };
        request.PresentDays = request.PayableDays = 3;
        request.SalaryProfiles = new(first, first.AddDays(29), [
            new() { Id = 1, SalaryStructureId = "Main", EffectiveFrom = first, EffectiveTo = first.AddDays(9) },
            new() { Id = 2, SalaryStructureId = "Main", EffectiveFrom = first.AddDays(10) }
        ], Recorded: paid.ToDictionary(day => DateOnly.FromDateTime(day.Key), day => day.Value));
        var rules = Rates();
        rules.WageRates.Add(new("Skilled", new(2026,11,20), 1100));
        request.Wages = CategoryWages.ForPeriod(rules, 1, request.SkillCategory, request.PayPeriod)! with { Paid = paid };
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        Assert.Equal(1024 + 1024 + 1100, result.Gross);
    }

    [Fact]
    public void MissingRateInSelectedBranchDoesNotSilentlyPayZero()
    {
        var result = PayRunRepository.SimulateTemplate(Scenario("Skilled"));
        Assert.False(result.Complete);
        Assert.Contains(result.Issues, issue => issue.Message.Contains("WAGE_RATE"));
    }

    [Fact]
    public void RateChangeDuringTheCycleUsesDatedPayableDays()
    {
        var rates = CategoryWages.ForPeriod(Rates(), 1, "Skilled", "2026-10")!;
        Assert.Equal(25 * 900 + 6 * 1024, decimal.Round(rates.Resolve(31, 31)!.Value * 31, 2));
        Assert.Throws<InvalidOperationException>(() => rates.Resolve(2, 31));
        var dated = rates with { Paid = new Dictionary<DateTime, decimal> { [new(2026,10,25)] = 1, [new(2026,10,26)] = 1 } };
        Assert.Equal(962m, dated.Resolve(2, 31));
    }
}
