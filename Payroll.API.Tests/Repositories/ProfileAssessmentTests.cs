using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public class ProfileAssessmentTests
{
    private static readonly QuickReviewProfile Job = new("v", "Engineering", [], "3-5 years", 36,
        [new("SQL", 0, ""), new("C#", 0, "")], ["Python"], ["BE"], ["BE"], ["PMP"],
        "Mumbai", "Engineer", 60, "BE", "Engineer", "Mumbai", 15, ["SQL"], ["PMP"]);
    private static readonly QuickReviewAnswers Empty = new("v", null, null, null, null, null, null, null);
    private static RecruitmentAtsScoringCriterion Rule(string name, decimal weight) =>
        new() { CriterionCode = name, CriterionLabel = name, Weight = weight, IsActive = true };
    private static ProfileResumeDraft? Assess(QuickReviewAnswers answers, bool enabled = true) =>
        RecruitmentTalentRepository.AssessProfile(Job, answers,
            [Rule("requiredSkills", 40), Rule("experience", 30), Rule("qualification", 20), Rule("certifications", 10)],
            new Dictionary<string, decimal> { ["SQL"] = 75, ["C#"] = 25 }, enabled);

    [Fact]
    public void Skipped_questions_never_inherit_candidate_or_job_suggestions()
    {
        Assert.Null(Assess(Empty));
        Assert.Null(Assess(Empty with { Skills = [], Certifications = [] }));
        var result = Assess(Empty with { Skills = ["sql", "SQL"], ExperienceMonths = 18 })!;
        Assert.Equal(45m, result.Score);
        Assert.Equal(["SQL"], result.Answers.Skills!);
        Assert.Null(result.Answers.Qualification);
        Assert.Null(result.Answers.Certifications);
        Assert.Equal(2, result.Components.Count(c => !c.Answered));
    }

    [Theory]
    [InlineData("Queued", null, 66, true)]
    [InlineData("Failed", null, 66, true)]
    [InlineData("Completed", 0, 0, false)]
    [InlineData("Completed", 89, 89, false)]
    public void Resume_score_takes_over_only_when_available(string state, int? resume, int expected, bool showingDraft)
    {
        var row = new RecruitmentCandidateApplication
        {
            HasProfileDraft = true, ProfileAtsScore = 66, AtsScore = resume, AtsJobStatus = state,
            EligibilityStatus = "NeedsReview"
        };
        RecruitmentTalentRepository.ApplyProfileScoreForDisplay(row);
        Assert.Equal((decimal)expected, row.AtsScore);
        Assert.Equal(showingDraft, row.ProfileAtsScore.HasValue);
        Assert.True(row.HasProfileDraft);
        Assert.False(row.AtsOverridden);
        Assert.Equal("NeedsReview", row.EligibilityStatus);
    }

    [Fact]
    public void Only_verified_location_and_notice_add_their_share_to_the_default_profile()
    {
        var job = Job with { MinimumMonths = 12, ExperienceRange = "1-3 years", JobTitle = "test roll", JobLocation = "Test 1" };
        var answers = Empty with { ExperienceMonths = 12, Title = "consultant" };
        decimal? Score(QuickReviewAnswers a) => RecruitmentTalentRepository.AssessProfile(job, a,
            [Rule("experience", 20), Rule("roleSimilarity", 10), Rule("location", 5), Rule("noticePeriod", 5)],
            new Dictionary<string, decimal>(), true)!.Score;
        Assert.Equal(50m, Score(answers));
        Assert.Equal(30, job.SuggestedNoticeDays);
        Assert.Equal(75m, Score(answers with { Location = job.JobLocation, NoticeDays = job.SuggestedNoticeDays }));
        Assert.Equal(70m, Score(answers with { Location = job.JobLocation, NoticeDays = 31 }));
    }

    [Fact]
    public void Confirmed_answers_produce_a_score_without_any_document()
    {
        var result = Assess(Empty with { ExperienceMonths = 36, Skills = ["SQL", "C#"], Qualification = " BE ", Certifications = ["PMP"] })!;
        Assert.Equal(100m, result.Score);
        Assert.Equal("BE", result.Answers.Qualification);
        Assert.All(result.Components, c => Assert.True(c.Answered));
        Assert.Equal(0m, Assess(Empty with { ExperienceMonths = 0 })!.Score);
        Assert.Null(Assess(Empty with { ExperienceMonths = 36 }, false)!.Score);
    }

    [Fact]
    public void Only_applicable_criteria_and_the_selected_jobs_weights_contribute()
    {
        var result = RecruitmentTalentRepository.AssessProfile(Job with { Certifications = [] },
            Empty with { Location = "Mumbai", Title = "Engineer", NoticeDays = 60, Skills = ["Python"] },
            [Rule("location", 10), Rule("roleSimilarity", 10), Rule("noticePeriod", 20), Rule("preferredSkills", 10),
             Rule("certifications", 50)], new Dictionary<string, decimal>(), true)!;
        Assert.Equal(84m, result.Score);
        Assert.Equal(4, result.Components.Count);
    }
}
