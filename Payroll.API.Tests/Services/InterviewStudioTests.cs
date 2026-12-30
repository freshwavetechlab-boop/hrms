using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class InterviewStudioTests
{
    private static InterviewQuestion Question(string text = "Test scenario?") =>
        new() { ClientId = 1, PositionId = 2, Skill = "SQL", Question = text, EvaluationCriteria = "Index and execution plan" };

    private static StudioSave Save(params InterviewQuestion[] questions) => new("new", "Hybrid", 120, 1, [..questions]);
    private static InternalInterviewConfiguration Validate(StudioSave draft) =>
        InternalInterviewRepository.ValidatePlan(draft, new(null, [], "new"), 2, 1);

    [Fact]
    public void Expert_questions_can_be_saved_and_unknown_levels_are_rejected()
    {
        var question = Question();
        question.Difficulty = "Expert";
        Assert.Equal("Expert", Validate(Save(question)).Difficulty);
        question.Difficulty = "Unsupported";
        Assert.Throws<InternalInterviewException>(() => Validate(Save(question)));
    }

    [Fact]
    public void Defaults_use_consent_without_recording_and_count_main_questions()
    {
        var config = Validate(Save(Question(), Question("How did you verify the result?")));
        Assert.Equal(2, config.MaxQuestions);
        Assert.True(config.TranscriptionEnabled);
        Assert.False(config.RecordingEnabled);
        Assert.Equal("Hybrid", config.Mode);
    }

    [Fact]
    public void Rejects_out_of_scope_edits_duplicates_stale_and_incomplete_drafts()
    {
        var other = Question(); other.PositionId = 5;
        var existing = Question(); existing.Id = 32;
        var incomplete = Question(); incomplete.EvaluationCriteria = "";
        var mismatch = Question("Another question"); mismatch.Language = "hi";
        foreach (var invalid in new[] { Save(), Save(other), Save(existing), Save(incomplete), Save(Question(), mismatch),
            Save(Question(), Question("TEST  SCENARIO?")), Save(Question()) with { Version = "stale" } })
            Assert.Throws<InternalInterviewException>(() => Validate(invalid));
    }

    [Fact]
    public void Manual_bank_changes_invalidate_old_plan_version()
    {
        var q = Question(); var config = Validate(Save(q));
        var old = InternalInterviewRepository.MakePlan(config, [q]);
        q.EvaluationCriteria = "Different evidence";
        Assert.NotEqual(old.Version, InternalInterviewRepository.MakePlan(config, [q]).Version);
    }

    private sealed class Model(string json) : IInternalInterviewLanguageModel
    {
        public Task<JsonElement> GenerateAsync(string prompt, string instruction, CancellationToken ct)
        {
            Assert.Contains("SQL", prompt);
            Assert.Contains("Reconcile monthly invoices", prompt);
            Assert.Contains("requiredSkills", prompt);
            return Task.FromResult(JsonSerializer.Deserialize<JsonElement>(json));
        }
    }
    private static Task<StudioSuggestion> Draft(string reply) =>
        new InternalInterviewAiService(new Model(reply)).DraftQuestionAsync(
            new StudioBrief("Analyst", "2 years", "Reconcile monthly invoices", [], [], [], [], "Finance", [new("requiredSkills", "Skills", 50)]),
            new("SQL", "en", "Intermediate", "Old question"), default);

    [Fact]
    public async Task Model_receives_the_job_and_returns_only_the_three_approved_fields()
    {
        var probes = await Draft("""{"question":"How do you check the total?","expected":"Reconciliation","followUp":"What do you compare?","alternative":"How do you verify the result?"}""");
        Assert.Equal("What do you compare?\nHow do you verify the result?", probes.FollowUpInstructions);
        var row = await Draft("""{"question":"How would you reconcile?","expected":"Check for duplicate IDs","followUp":"Which query?","id":12}""");
        Assert.Equal("Check for duplicate IDs", row.EvaluationCriteria);
        Assert.Equal("Which query?", row.FollowUpInstructions);
    }

    [Theory]
    [InlineData("null")]
    [InlineData("{}")]
    [InlineData("""{"question":"OLD question","expected":"Any","followUp":"Why?"}""")]
    [InlineData("""{"question":"Next question","expected":"","followUp":"Why?"}""")]
    public async Task Rejects_incomplete_and_repeated_suggestions(string reply) =>
        await Assert.ThrowsAsync<InternalInterviewException>(() => Draft(reply));
}
