using System.Text;
using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using static Payroll.API.Repositories.InternalInterviewRepository;

namespace Payroll.API.Tests.Services;

public sealed class InterviewChoiceTests
{
    // Fixtures have no candidate contacts, provider credentials, or network dependencies.
    private sealed class Model(Func<JsonElement, string, object> reply) : IInternalInterviewLanguageModel
    {
        public int Calls { get; private set; }
        public Task<JsonElement> GenerateAsync(string prompt, string instruction, CancellationToken ct)
        {
            Calls++;
            Assert.True(Encoding.UTF8.GetByteCount(LocalLlmProtocol.SystemInstruction + instruction + prompt + "\n") <= LocalLlmProtocol.ContentBytes);
            return Task.FromResult(JsonSerializer.SerializeToElement(reply(JsonSerializer.Deserialize<JsonElement>(prompt), instruction)));
        }
    }

    private static readonly string[] Options = ["Wait for next month", "Reconcile the source totals", "Delete the reports", "Assume a rounding error"];
    private static InterviewQuestion Choice(long id = 7) => new()
    {
        Id = id, ClientId = 51, PositionId = 8, Skill = "Reconciliation", Question = "Which check identifies the discrepancy?",
        QuestionType = "MCQ", CorrectOptionIndex = 1, Options = [.. Options], EvaluationCriteria = "Private rationale."
    };
    private static InternalInterviewEvent Turn(long id = 21, long bank = 7) => new()
        { InterviewId = 61, Id = id, Kind = "question", Source = "bank:" + bank, Text = "Which check identifies the discrepancy?" };
    private static InternalInterviewEvent Answer(long question, string text) => new()
        { InterviewId = 61, Id = question + 10, Kind = "answer", Actor = "candidate", QuestionEventId = question, Text = text };
    private static readonly JsonSerializerOptions Json = InternalInterviewSession.Json;

    public static IEnumerable<object[]> Jobs()
    {
        foreach (var mode in new[] { "MCQ", "Mixed", "Open" })
        foreach (var (title, skill, sample) in new[] {
            ("MBA Sales Executive", "Renewals", "Confirm the buyer's renewal criteria"),
            ("TA-QA-Software Support Engineer", "Triage", "Reproduce the failing workflow"),
            ("Chief Technology Officer", "Resilience", "Test the recovery plan"),
            ("test roll", "Coordination", "Confirm handover ownership"),
            ("Payroll Analyst", "Reconciliation", "Reconcile pay totals"),
            ("Recruiter", "Scheduling", "Verify panel availability")
        }) yield return [mode, title, skill, sample];
    }

    [Theory, MemberData(nameof(Jobs))]
    public async Task Role_drafting_approval_round_trip_and_review(string mode, string title, string skill, string sample)
    {
        var job = new StudioBrief(title, "3 years", $"Handle {skill} for the operations team.", [sample],
            [new(skill, true, 1, "Working", 80)], [], [], "Test", [new("requiredSkills", "Skills", 60)])
            { ClientId = 51, PositionId = 8 };
        var brief = InternalInterviewAiService.RoundMaterial(job, new() { ApplicationId = 2, InterviewId = 61, RoundCode = "Round 2" },
            22, [skill], [$"Applied {skill} to improve monthly reporting by 18 percent."], 36, []);
        var model = new Model((p, rules) =>
        {
            Assert.Equal(title, p.GetProperty("Title").GetString());
            Assert.Equal(skill, p.GetProperty("focus").GetString());
            Assert.Equal(80, p.GetProperty("skill").GetProperty("Weight").GetDecimal());
            Assert.Contains(skill, p.GetProperty("profile").GetProperty("workExample").GetString());
            var number = p.GetProperty("taskNumber").GetInt32();
            var mcq = p.GetProperty("questionType").GetString() == "MCQ";
            Assert.Equal(mcq, rules.Contains("correctOptionIndex"));
            var scenario = number switch {
                1 => $"A {skill} deadline is at risk. Which check should come first?",
                2 => $"What evidence best proves the impact of {skill}?",
                _ => $"Which {skill} action reduces risk with a smaller budget?"
            };
            return mcq ? new { question = scenario, options = new[] { "Wait", sample, "Skip the check", "Guess" }, correctOptionIndex = 1, expected = sample }
                : new { question = scenario, expected = sample, followUp = "How would you confirm the outcome?" };
        });
        var ai = new InternalInterviewAiService(model);
        var config = new InternalInterviewConfiguration { Mode = "AI", QuestionFormat = mode, MaxQuestions = 3, TranscriptionEnabled = true };
        List<InterviewQuestion> drafts = [], snapshot = [];
        for (int i = 0; i < 3; i++)
        {
            var type = mode == "Mixed" ? i % 2 == 0 ? "MCQ" : "Open" : mode;
            drafts.Add(await ai.DraftRoundQuestionAsync(brief, new("en", "Intermediate", i, drafts.Select(q => q.Question).ToArray(), brief.Version, type), default));
        }
        AppendApprovedRound(config, snapshot, drafts, brief);
        InternalInterviewPolicy.ValidateQuestionFormat(config, snapshot);
        Assert.Equal(mode == "MCQ" ? 0 : 1, config.FollowUpLimit);
        var session = new InternalInterviewSession { QuestionsJson = JsonSerializer.Serialize(snapshot, Json) };
        var asked = session.Questions.Select((q,i) => Turn(i + 1, q.Id)).ToArray();
        AttachAskedChoices(session.Questions, asked);
        Assert.Equal(mode == "MCQ" ? 3 : mode == "Mixed" ? 2 : 0, asked.Count(q => q.Options != null));
        foreach (var e in asked.Where(q => q.Options != null))
        {
            var key = ChoiceQuestion(session.Questions, e)!;
            Assert.Empty(ApprovedFollowUps(key));
            Assert.Equal(sample, e.Options![1]);
            Assert.Equal("mcqCorrect", GradeSelection(key, e, Answer(e.Id, sample)).Kind);
            Assert.Equal("mcqIncorrect", GradeSelection(key, e, Answer(e.Id, e.Options[2])).Kind);
        }
        Assert.Equal(3, model.Calls);
    }

    [Fact]
    public void Candidate_receives_only_asked_options_never_keys_future_items_or_rubric()
    {
        var key = Choice(-2);
        var future = Choice(9);
        future.Options[0] = "Future choice";
        var session = new InternalInterviewSession { QuestionsJson = JsonSerializer.Serialize(new[] { key, future }, Json) };
        var view = InternalInterviewEndpoints.View(new(new(), session, null));
        var turn = Turn(bank: -2);
        var unrelated = Answer(turn.Id, Options[1]);
        AttachAskedChoices(session.Questions, [turn, unrelated]);
        Assert.Null(unrelated.Options);
        var json = JsonSerializer.Serialize(new { view, turn }, Json);
        Assert.Contains("Reconcile the source totals", json);
        Assert.DoesNotContain("correctOption", json);
        Assert.DoesNotContain("Private rationale", json);
        Assert.DoesNotContain("Future choice", json);
        key.CorrectOptionIndex = 2;
        Assert.Equal(1, session.Questions[0].CorrectOptionIndex);
        Assert.Throws<InternalInterviewException>(() => GradeSelection(key, turn, Answer(31, Options[1])));
        Assert.Throws<InternalInterviewException>(() => ValidateSelection(key, "A"));
        Assert.Throws<InternalInterviewException>(() => ValidateSelection(key, "not in the list"));
    }

    [Fact]
    public void Stored_key_and_job_default_roundtrip_and_mixed_limit_validation()
    {
        var q = Choice(0);
        var restored = new InterviewQuestion { ChoicesJson = q.ChoicesJson };
        Assert.Equal(q.Options, restored.Options);
        Assert.Equal(1, restored.CorrectOptionIndex);
        Assert.Equal("MCQ", restored.QuestionType);
        Assert.DoesNotContain("choicesJson", JsonSerializer.Serialize(q, Json));
        Assert.Equal("Open", JsonSerializer.Deserialize<InterviewQuestion>("{}", Json)!.QuestionType);
        var draft = new StudioSave("new", "AI", 60, 2, [q], "MCQ");
        var config = ValidatePlan(draft, new(null, [], "new"), 8, 51);
        Assert.Equal(0, config.FollowUpLimit);
        var before = MakePlan(config, [q]).Version;
        q.CorrectOptionIndex = 0;
        Assert.NotEqual(before, MakePlan(config, [q]).Version);
        Assert.Throws<InternalInterviewException>(() => ValidatePlan(draft with { QuestionFormat = "Mixed" }, new(null, [], "new"), 8, 51));
        Assert.Throws<InternalInterviewException>(() => ValidatePlan(draft with { QuestionFormat = "Open" }, new(null, [], "new"), 8, 51));
        config.QuestionFormat = "Mixed"; config.MaxQuestions = 2;
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateQuestionFormat(config, [q, q, new()]));
        InternalInterviewPolicy.ValidateQuestionFormat(config, [q, new()]);
    }

    [Theory]
    [InlineData("""{"options":["one","two","three"],"correctOptionIndex":1}""")]
    [InlineData("""{"options":["yes"," YES ","x","y"],"correctOptionIndex":0}""")]
    [InlineData("""{"options":["a","b","c","d"],"correctOptionIndex":4}""")]
    [InlineData("""{"options":["a","b","c","d"],"correctOptionIndex":"1"}""")]
    [InlineData("""{"options":["a","b","c","d"]}""")]
    [InlineData("""{"options":["a",null,"c","d"],"correctOptionIndex":1}""")]
    [InlineData("""{"options":["a","b","c","Selenium"],"correctOptionIndex":1}""")]
    [InlineData("""{"options":["a","b","c","x@example.com"],"correctOptionIndex":1}""")]
    public async Task Malformed_or_unrelated_MCQ_responses_never_reach_the_bank(string data)
    {
        var json = JsonSerializer.Deserialize<Dictionary<string, object>>(data)!;
        json["question"] = "Which action prevents a lost sale?";
        json["expected"] = "Check renewal terms.";
        var model = new Model((_, _) => json);
        var failure = await Assert.ThrowsAsync<InternalInterviewException>(() => new InternalInterviewAiService(model).DraftQuestionAsync(
            new("Sales", "2 years", "Renew contracts", [], [], [], [], "Test", []),
            new("Renewals", "en", "Intermediate", "", QuestionType: "MCQ"), default));
        Assert.Equal(502, failure.StatusCode);
    }

    [Fact]
    public async Task Only_open_answers_are_sent_for_summary_and_counts_include_all_questions()
    {
        var model = new Model((p, _) =>
        {
            Assert.DoesNotContain("Reconcile the source totals", p.GetRawText());
            Assert.Contains("Reviewed the payments", p.GetRawText());
            return new { observations = Array.Empty<object>() };
        });
        var ai = new InternalInterviewAiService(model);
        var q = Turn();
        AttachAskedChoices([Choice()], [q]);
        var answer = Answer(q.Id, Options[1]);
        var closed = await ai.ReviewInterviewAsync([q], [answer], default);
        Assert.Equal(0, model.Calls);
        Assert.Empty(closed.Observations);
        var mixed = await ai.ReviewInterviewAsync([q, Turn(22, 9), Turn(23, 8)], [answer, Answer(22, "Reviewed the payments")], default);
        Assert.Equal(1, model.Calls);
        Assert.Equal(3, mixed.QuestionCount);
        Assert.Equal(2, mixed.AnswerCount);
        Assert.Equal(23, Assert.Single(mixed.UnansweredQuestionEventIds));
    }
}
