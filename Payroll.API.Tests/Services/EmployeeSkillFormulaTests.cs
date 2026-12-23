using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class EmployeeSkillFormulaTests
{
    private static PayrollSimulationRequest Scenario(string? category)
    {
        var basic = new PayrollReviewComponent("1", "BASIC", "Earning", "Regular Earning", "None", "Formula", "",
            "MONTHLY_CTC * IF(SKILL_IS_SKILLED, 13%, IF(SKILL_IS_SEMI_SKILLED, 14%, 5%))", "", true, true, true, 1, "Fixed Pay");
        return new() { Mode = "Template", ClientId = 1, TemplateId = "Main", AnnualCtc = 120000,
            SkillCategory = category, PayrollDays = 30, PresentDays = 15, PayableDays = 15, PayPeriod = "2026-06",
            Snapshot = new("Template", 1, "", 120000, [basic], [new("1")]) };
    }

    [Theory]
    [InlineData("Skilled", 650)]
    [InlineData("SEMI-SKILLED", 700)]
    [InlineData("Semi Skilled", 700)]
    [InlineData("semiskilled", 700)]
    [InlineData("Semi–Skilled", 700)]
    [InlineData("Highly skilled", 250)]
    public void TemplateAndLocationPartsUseSameCategory(string category, int expected)
    {
        var request = Scenario(category);
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        Assert.Equal(expected, result.Gross);
        request.LocationInputs = [new(1, 5, 5), new(2, 10, 10)];
        var locations = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 1, Name = $"Site {id}" });
        var multiSite = PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 1 }, locations);
        Assert.True(multiSite.Complete, string.Join(" | ", multiSite.Issues.Select(i => i.Message)));
        Assert.Equal(expected, multiSite.Gross);
    }

    [Fact]
    public void MissingCategoryIsActionableOnlyWhenTheTemplateUsesIt()
    {
        var request = Scenario(null);
        var missing = PayRunRepository.SimulateTemplate(request);
        Assert.Null(missing.Gross);
        Assert.Contains(missing.Issues, issue => issue.Message.Contains("employee category"));
        request.Snapshot = request.Snapshot! with { Lines = [new("1", Formula: "MONTHLY_CTC")] };
        Assert.True(PayRunRepository.SimulateTemplate(request).Complete);
    }

    [Fact]
    public void EmployeeTypeAliasesAreDistinctFromOtherFlags()
    {
        const string part = "EMPLOYEE_TYPE_IS_PART_TIME";
        Assert.Equal(part, EmployeeSkillFormula.EmployeeTypeToken(" Part-Time "));
        Assert.Equal(1m, EmployeeSkillFormula.Value(part, null, null, "part time"));
        Assert.Equal(0m, EmployeeSkillFormula.Value(part, "Part Time", "Part Time", null));
        Assert.Equal(0m, EmployeeSkillFormula.Value(part, null, null, "Full-Time"));
        Assert.NotEqual(EmployeeSkillFormula.EmployeeTypeToken("Contract-A"), EmployeeSkillFormula.EmployeeTypeToken("Contract A"));
    }

    [Theory]
    [InlineData("Part-Time", 7680)]
    [InlineData("Full Time", 15360)]
    [InlineData(null, 15360)]
    public void EmployeeTypeAndSkillWorkInTemplateAndSplitPreviews(string? type, int expected)
    {
        var request = Scenario("Skilled");
        request.EmploymentType = type;
        request.Snapshot = request.Snapshot! with { Lines = [new("1", Formula: "IF(SKILL_IS_SKILLED, 1024, 840) * PAYROLL_DAYS / IF(EMPLOYEE_TYPE_IS_PART_TIME, 2, 1)")] };
        var normal = PayRunRepository.SimulateTemplate(request);
        Assert.True(normal.Complete, string.Join(" | ", normal.Issues.Select(i => i.Message)));
        Assert.Equal(expected, normal.Gross);
        request.LocationInputs = [new(1, 6, 6), new(2, 9, 9)];
        var locations = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 1, Name = $"Site {id}" });
        var split = PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 1 }, locations);
        Assert.True(split.Complete, string.Join(" | ", split.Issues.Select(i => i.Message)));
        Assert.Equal(expected, split.Gross);
    }

    [Fact]
    public void DesignationsUseDistinctTokensEvenForPunctuationAndNonEnglishNames()
    {
        var names = new[] { "Team Leader", "Team-Leader", "Team_Leader", "टीम लीडर", "LABEL A" };
        Assert.Equal(names.Length, names.Select(EmployeeSkillFormula.DesignationToken).Distinct().Count());
        Assert.Equal("DESIGNATION_IS_TEAM_LEADER", EmployeeSkillFormula.DesignationToken(" team leader "));
        Assert.All(names, name => Assert.Equal(1m, EmployeeSkillFormula.Value(EmployeeSkillFormula.DesignationToken(name), null, name)));
    }

    [Theory]
    [InlineData("Team Leader", "Regular", 4000)]
    [InlineData("Engineer", "Team Leader", 500)]
    [InlineData(null, "Regular", 500)]
    [InlineData("Team Leader", "Fixed", 0)]
    public void DesignationAndCategoryAreIndependentAndProrateAcrossLocations(string? designation, string category, int expected)
    {
        var request = Scenario(category);
        request.Designation = designation;
        request.Snapshot = request.Snapshot! with { Lines = [new("1", Formula: "IF(SKILL_IS_FIXED, 0, IF(DESIGNATION_IS_TEAM_LEADER, 8000, MONTHLY_CTC*10%))")] };
        var normal = PayRunRepository.SimulateTemplate(request);
        Assert.True(normal.Complete, string.Join(" | ", normal.Issues.Select(i => i.Message)));
        Assert.Equal(expected, normal.Gross);
        request.LocationInputs = [new(1, 6, 6), new(2, 9, 9)];
        var locations = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 1, Name = $"Site {id}" });
        var split = PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 1 }, locations);
        Assert.True(split.Complete, string.Join(" | ", split.Issues.Select(i => i.Message)));
        Assert.Equal(expected, split.Gross);
    }

    [Fact]
    public void DifferentCustomLabelsKeepDifferentTokens()
    {
        var labels = new[] { "Semi-skilled", "Team A", "Team-A", "Team_A", "श्रेणी", "LABEL A" };
        Assert.Equal(labels.Length, labels.Select(EmployeeSkillFormula.Token).Distinct().Count());
        Assert.Equal("SKILL_IS_TEAM_A", EmployeeSkillFormula.Token("Team A"));
        Assert.All(labels, name => Assert.Equal(1m, EmployeeSkillFormula.Value(EmployeeSkillFormula.Token(name), name)));
    }
}
