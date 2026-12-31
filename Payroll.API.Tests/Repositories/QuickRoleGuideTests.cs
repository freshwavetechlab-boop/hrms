using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public sealed class QuickRoleGuideTests
{
    [Fact]
    public void DictationIsAuthenticatedAndHiringScoped()
    {
        var actor = new AuthUser { Id = 18, ClientId = 51, IsActive = true, Permissions = ["recruitment.rfr.create"] };
        Assert.True(AgenticEndpoints.CanDictate(actor, "hiring", 51));
        Assert.False(AgenticEndpoints.CanDictate(actor, "hiring", 52));
        Assert.False(AgenticEndpoints.CanDictate(actor, "hiring", null));
        Assert.False(AgenticEndpoints.CanDictate(actor, "analytics", null));
        Assert.False(AgenticEndpoints.CanDictate(actor, "unknown", null));
        actor.MustChangePassword = true;
        Assert.False(AgenticEndpoints.CanDictate(actor, "hiring", 51));
        actor.MustChangePassword = false;
        actor.Permissions.Clear();
        Assert.False(AgenticEndpoints.CanDictate(actor, "assistant", null));
        Assert.False(AgenticEndpoints.CanDictate(actor, "hiring", 51));
    }

    [Fact]
    public void OnlyEditableFieldsCanComeFromTheLocalModel()
    {
        using var doc = JsonDocument.Parse("""
            {"clientId":2,"requesterUserId":19,"publication":"now","passScore":0,"workOrderId":5,
             "title":"  QA   Engineer ","location":"Noida","description":"A draft","openings":2,
             "experienceMin":"3","experienceMax":8,"salaryBudget":"12 LPA","skills":["SQL","sql","Azure"]}
            """);
        var fields = RecruitmentQuickRepository.ReadRoleSuggestion(doc.RootElement, "2 QA engineers in Noida, SQL, 3 years, 12 LPA");
        Assert.Equal("QA Engineer", fields["title"]);
        Assert.Equal(2m, fields["openings"]);
        Assert.Equal(3m, fields["experienceMin"]);
        Assert.Equal("12 LPA", fields["salaryBudget"]);
        Assert.Equal(new[] { "SQL" }, Assert.IsType<string[]>(fields["skills"]));
        foreach (var field in new[] { "experienceMax", "clientId", "requesterUserId", "publication", "passScore", "workOrderId" })
            Assert.False(fields.ContainsKey(field));
        var sparse = RecruitmentQuickRepository.ReadRoleSuggestion(doc.RootElement, "QA engineer");
        foreach (var field in new[] { "salaryBudget", "openings", "skills", "experienceMin" })
            Assert.False(sparse.ContainsKey(field));
    }

    [Theory]
    [InlineData("Budget ₹8–12 LPA", "8-12 LPA", "8-12 LPA")]
    [InlineData("12 LPA", "12", "12 LPA")]
    [InlineData("INR 45000 per month", "45000", null)]
    [InlineData("Budget 18 LPA", "8 LPA", "18 LPA")]
    [InlineData("Test QA Analyst, QA department, Noida. 1 opening, 2–4 years, INR 500000 to 700000 per year.", "", "500000-700000")]
    [InlineData("5 लाख से 7 लाख सालाना", "", "5-7 LPA")]
    [InlineData("₹5.5 to ₹7 lakh", "500000", "5.5-7 LPA")]
    [InlineData("3-5 years, 2 openings, ATS 70", "3-5 LPA", null)]
    [InlineData("INR 35000 monthly", "35000", null)]
    [InlineData("Monthly salary: INR 35000", "", null)]
    [InlineData("monthly pay of ₹45000", "", null)]
    [InlineData("Budget 55000/month", "", null)]
    [InlineData("₹4–6 LPA. Prepare monthly statements", "", "4-6 LPA")]
    [InlineData("Submit monthly reports. INR 400000 to 600000 per year", "", "400000-600000")]
    [InlineData("मासिक वेतन ₹38000", "", null)]
    [InlineData("₹9–6 LPA", "", null)]
    [InlineData("₹5–7 LPA or ₹8–9 LPA", "", null)]
    [InlineData("INR 4,80,000 per year", "4,80,000", "4,80,000")]
    public void BudgetMustRetainAnnualUnitsAndFullAmounts(string brief, string suggestion, string? expected)
    {
        var payload = JsonSerializer.SerializeToElement(new { salaryBudget = suggestion });
        var fields = RecruitmentQuickRepository.ReadRoleSuggestion(payload, brief);
        Assert.Equal(expected, fields.GetValueOrDefault("salaryBudget"));
    }

    [Fact]
    public void CityIsNotReplacedByAnInternalOfficeName()
    {
        var branch = new WorkLocation { Id = 10, Name = "test 2", City = "Jaipur", State = "Rajasthan" };
        var matching = RecruitmentQuickRepository.MatchingLocations([branch], "JAIPUR");
        Assert.Same(branch, Assert.Single(matching));
        Assert.Equal("Jaipur, Rajasthan", RecruitmentQuickRepository.PostingLabel(branch, "JAIPUR"));
        Assert.Equal("test 2", RecruitmentQuickRepository.PostingLabel(branch, "TEST 2"));
        var named = new WorkLocation { Id = 11, Name = "Jaipur, Rajasthan", City = "Jaipur" };
        Assert.Same(named, Assert.Single(RecruitmentQuickRepository.MatchingLocations([branch, named], "Jaipur")));
        Assert.Empty(RecruitmentQuickRepository.MatchingLocations([branch], "Jaipur East"));
    }

    [Fact]
    public void NonCompactResponsesAlsoFillAboutAndPreserveIndependentActionLines()
    {
        var fields = RecruitmentQuickRepository.ReadRoleSuggestion(JsonSerializer.SerializeToElement(new {
            title = "Operations Analyst", department = "Operations", location = "Pune",
            responsibilities = new[] { "Review invoices and receipts", "Prepare monthly reports", "Document discrepancies" }
        }), "Operations Analyst, Pune, 3 years");
        Assert.True(((string)fields["description"]).Split(' ').Length >= 30);
        Assert.Equal(new[] { "Review invoices and receipts", "Prepare monthly reports", "Document discrepancies" }, (string[])fields["responsibilities"]);
        Assert.Contains("Report errors", (string)RecruitmentQuickRepository.ReadRoleSuggestion(
            JsonSerializer.SerializeToElement(new { title = "Analyst", aboutTheJob = "Report errors." }), "Analyst")["description"]);
    }

    [Fact]
    public void MinimalBriefUsesModelDutiesWithoutInventingExperienceOrHeadcount()
    {
        const string text = "Sales Executive in Noida";
        Assert.Contains("duties", RecruitmentQuickRepository.RolePrompt(text));
        var fields = RecruitmentQuickRepository.ReadRoleSuggestion(JsonSerializer.SerializeToElement(new {
            title = "Sales Executive", location = "Noida",
            duties = "Build relationships with retailers, demonstrate product benefits, maintain an accurate sales pipeline and coordinate with the team to resolve customer concerns after each sale."
        }), text);
        var description = Assert.IsType<string>(fields["description"]);
        Assert.Contains("Build relationships with retailers", description);
        Assert.True(description.Split(' ').Length >= 30);
        Assert.DoesNotContain("experience", description);
        Assert.False(fields.ContainsKey("experienceMin"));
        Assert.False(fields.ContainsKey("openings"));
    }

    [Fact]
    public void ShortBriefUsesModelDutiesAndFullSalaryFromSource()
    {
        const string text = "Test QA Analyst, QA department, Noida. 1 opening, 2–4 years, INR 500000 to 700000 per year.";
        var prompt = RecruitmentQuickRepository.RolePrompt(text);
        Assert.Contains("duties", prompt);
        var fields = RecruitmentQuickRepository.ReadRoleSuggestion(JsonSerializer.SerializeToElement(new {
            title = "Test QA Analyst", department = "QA", location = "Noida",
            duties = "Test web forms, reproduce defects, clearly document the steps and verify the fixes before a new release reaches users."
        }), text);
        Assert.Equal(1m, fields["openings"]);
        Assert.Equal(2m, fields["experienceMin"]);
        Assert.Equal(4m, fields["experienceMax"]);
        Assert.Equal("500000-700000", fields["salaryBudget"]);
        var jd = Assert.IsType<string>(fields["description"]);
        Assert.Contains("Test web forms", jd);
        Assert.True(jd.Split(' ').Length >= 30);
        Assert.DoesNotContain("500000", jd);
    }

    [Fact]
    public void AtsCriteriaNeedEvidenceAndStayEditable()
    {
        var payload = JsonSerializer.SerializeToElement(new { passScore = 99, rejectScore = 0,
            qualification = "MBA", skills = new[] { "SQL", "Java" }, preferredSkills = new[] { "Excel" } });
        var fields = RecruitmentQuickRepository.ReadRoleSuggestion(payload, "MBA, SQL, preferred Excel. ATS shortlist 78%, reject 32%");
        Assert.Equal(78, fields["passScore"]);
        Assert.Equal(32, fields["rejectScore"]);
        Assert.Equal(new[] { "SQL" }, Assert.IsType<string[]>(fields["skills"]));
        Assert.Equal(new[] { "Excel" }, Assert.IsType<string[]>(fields["preferredSkills"]));
        Assert.Empty(RecruitmentQuickRepository.ReadRoleSuggestion(payload, "No details"));
    }

    [Fact]
    public void PostingDatesRespectIndiaMidnightAndRequireAnExplicitChoice()
    {
        var now = new DateTime(2026, 12, 28, 18, 30, 0, DateTimeKind.Utc);
        var today = new DateOnly(2026, 12, 29);
        void Check(QuickRolePublication p) => RecruitmentQuickRepository.ValidatePublication(p, now);
        Check(new("draft"));
        Check(new("now"));
        Check(new("now", Until: today));
        Check(new("schedule", today, today));
        foreach (var invalid in new QuickRolePublication[] {
            new(""), new("live"), new("draft", today), new("now", today),
            new("now", Until: today.AddDays(-1)), new("schedule", today),
            new("schedule", today.AddDays(-1), today), new("schedule", today.AddDays(1), today)
        }) Assert.Throws<InvalidOperationException>(() => Check(invalid));
    }
}
