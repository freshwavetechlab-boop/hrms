using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class QuickRoleGuideTests
{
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
    [InlineData("12 LPA", "12", null)]
    [InlineData("INR 45000 per month", "45000", null)]
    [InlineData("Budget 18 LPA", "8 LPA", null)]
    [InlineData("INR 4,80,000 per year", "4,80,000", "4,80,000")]
    public void BudgetMustRetainAnnualUnitsAndFullAmounts(string brief, string suggestion, string? expected)
    {
        var payload = JsonSerializer.SerializeToElement(new { salaryBudget = suggestion });
        var fields = RecruitmentQuickRepository.ReadRoleSuggestion(payload, brief);
        Assert.Equal(expected, fields.GetValueOrDefault("salaryBudget"));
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
