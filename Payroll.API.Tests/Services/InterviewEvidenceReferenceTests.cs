using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class InterviewEvidenceReferenceTests
{
    // Synthetic mixed interview. The MCQ is deliberately wrong and the SQL answer
    // includes punctuation, a null field and a query the model used to paraphrase.
    internal const string Scenario = "Walk me through a time you used SQL to debug a JavaScript error in a dashboard during Synthetic UAT. What specific query did you run to isolate the root cause?";
    internal const string Criteria = "Candidate names a specific SQL query (e.g., SELECT * FROM users WHERE id IN (...) OR explains filtering logic). Verifies they checked data consistency between frontend logs and backend tables. Confirms they identified the mismatch causing the JS error.";
    internal const string Submission = "During synthetic UAT I reproduced the JavaScript error using the dashboard request ID and found the API returned a null display_name. I ran SELECT id, display_name FROM users WHERE id IN (101, 102) AND display_name IS NULL on the test database. Only user 101 matched. I compared the SQL row to the network payload and frontend stack trace. The code called trim on that null field. I added a null guard, fixed the data in staging and reran both users plus a regression test. The error disappeared and valid names still rendered.";

    internal static InternalInterviewEvent Question() => new() { InterviewId = 39, Id = 3, Kind = "question", Actor = "ai-assistant", Text = Scenario, Source = "bank:-2" };
    internal static InternalInterviewEvent Answer() => new() { InterviewId = 39, Id = 4, Kind = "answer", Actor = "candidate", QuestionEventId = 3, Text = Submission };

    private sealed class Model(string response, string? correction = null) : IInternalInterviewLanguageModel
    {
        public JsonElement Prompt;
        public int Calls;
        public Task<JsonElement> GenerateAsync(string prompt, string instruction, CancellationToken ct)
        {
            Prompt = JsonSerializer.Deserialize<JsonElement>(prompt);
            Calls++;
            return Task.FromResult(JsonSerializer.Deserialize<JsonElement>(Calls == 1 ? response : correction ?? response));
        }
    }

    [Fact]
    public async Task Mixed_round_resolves_original_text_before_scoring_and_comparing_with_panel()
    {
        var q = Question(); var a = Answer();
        var model = new Model("""
            {"rubricBand":"substantial","observations":[{"kind":"skillEvidence","note":"The NULL filter isolates the affected record.","answerRef":"A2","criterionRef":"C1"}]}
            """);
        var review = await new InternalInterviewAiService(model).ReviewAnswerAsync(q, a, Criteria, default);
        var note = Assert.Single(review);
        Assert.StartsWith("I ran SELECT id, display_name", note.EvidenceQuote);
        Assert.StartsWith("Candidate names a specific SQL query", note.CriterionQuote);
        Assert.Contains(note.EvidenceQuote, a.Text, StringComparison.Ordinal);
        Assert.Contains(note.CriterionQuote!, Criteria, StringComparison.Ordinal);
        Assert.Equal(Submission, string.Concat(model.Prompt.GetProperty("answer").GetProperty("parts").EnumerateObject().Select(p => p.Value.GetString())));
        Assert.Equal(Criteria, string.Concat(model.Prompt.GetProperty("criteria").EnumerateObject().Select(p => p.Value.GetString())));
        var marks = Score(review);
        Assert.Equal(30m, marks.Total);
        Assert.Equal(-17m, InterviewScoring.Agreement([marks.Total!.Value - 47m]).MeanSignedGap);
    }

    internal static InterviewMarks Score(IReadOnlyList<InterviewDraftObservation> review)
    {
        var bank = new InterviewQuestion[] {
            new() { Id = -1, QuestionType = "MCQ", QuestionWeight = 60, Question = "What is your first action?", Options = ["Collect logs", "Run SQL", "Escalate", "Restart"], CorrectOptionIndex = 0 },
            new() { Id = -2, QuestionWeight = 40, Question = Scenario, EvaluationCriteria = Criteria }
        };
        var room = new InternalInterviewSession { InterviewId = 39, Status = "Completed", TranscriptionConsent = true,
            ConfigurationJson = """{"mode":"AI","maxQuestions":2,"questionFormat":"Mixed"}""",
            QuestionsJson = JsonSerializer.Serialize(bank, InternalInterviewSession.Json) };
        return InterviewScoring.Calculate(room, [
            new() { InterviewId = 39, Id = 1, Kind = "question", Actor = "ai-assistant", Text = bank[0].Question, Source = "bank:-1" },
            new() { InterviewId = 39, Id = 2, Kind = "answer", Actor = "candidate", QuestionEventId = 1, Text = "Run SQL" },
            Question(), Answer(),
            new() { InterviewId = 39, Id = 5, Kind = "ai-review", Actor = "ai-assistant", QuestionEventId = 3, EventKey = "review:4",
                Source = "frevopilot", Text = JsonSerializer.Serialize(review, InternalInterviewSession.Json) }
        ]);
    }

    [Fact]
    public async Task Summary_resolves_multiple_answers_to_the_original_events_not_the_model_order()
    {
        var q = Question(); var a = Answer();
        var q2 = new InternalInterviewEvent { InterviewId = 39, Id = 6, Kind = "question", Text = "Any follow-up tests?" };
        var a2 = new InternalInterviewEvent { InterviewId = 39, Id = 7, Kind = "answer", QuestionEventId = 6, Text = "मैंने production में बदलाव नहीं किया।", CreatedAtUtc = new(2026, 12, 31) };
        var model = new Model("""
            {"observations":[{"kind":"interviewSummary","note":"Reports testing in staging.","evidence":["A8","A2"]}]}
            """);
        var result = await new InternalInterviewAiService(model).ReviewInterviewAsync([q, q2], [a, a2], default);
        var refs = Assert.Single(result.Observations).Evidence;
        Assert.Equal(a2.Text, refs[0].EvidenceQuote);
        Assert.Equal(a2.CreatedAtUtc, refs[0].AnsweredAtUtc);
        Assert.Equal(a2.Id, refs[0].AnswerEventId);
        Assert.Equal(q.Id, refs[1].QuestionEventId);
        Assert.StartsWith("I ran SELECT", refs[1].EvidenceQuote);
    }

    [Theory]
    [InlineData(" [a2] ", "`c1`", 1)]
    [InlineData("A9", "C1", 2)]
    [InlineData("A2", "C21", 2)]
    [InlineData("A2, A3", "C1", 2)]
    public async Task Reference_formatting_and_one_strict_recheck_keep_original_source(string answerRef, string criterionRef, int calls)
    {
        var model = new Model(JsonSerializer.Serialize(new { rubricBand = "complete", observations = new[] {
            new { kind = "skillEvidence", note = "Matched.", answerRef, criterionRef }
        } }), """
            {"rubricBand":"partial","observations":[{"kind":"skillEvidence","note":"Filtered by id.","answerRef":"A2","criterionRef":"C1"}]}
            """);
        var row = Assert.Single(await new InternalInterviewAiService(model).ReviewAnswerAsync(Question(), Answer(), Criteria, default));
        Assert.Equal(calls, model.Calls);
        Assert.StartsWith("I ran SELECT", row.EvidenceQuote);
        Assert.StartsWith("Candidate names", row.CriterionQuote);
        Assert.Equal(calls == 1 ? "complete" : "partial", row.RubricBand);
        if (calls == 2) Assert.Contains("Allowed answerRef: A1, A2", model.Prompt.GetProperty("task").GetString());
    }

    [Theory]
    [InlineData("C1", "A1")]
    [InlineData("A0", "C1")]
    [InlineData("A1", "C99")]
    public async Task Wrong_source_or_out_of_range_keys_cannot_create_scores(string answerRef, string criterionRef)
    {
        var model = new Model(JsonSerializer.Serialize(new { rubricBand = "complete", observations = new[] {
            new { kind = "skillEvidence", note = "Matched.", answerRef, criterionRef }
        } }));
        var failure = await Assert.ThrowsAsync<InternalInterviewException>(() =>
            new InternalInterviewAiService(model).ReviewAnswerAsync(Question(), Answer(), Criteria, default));
        Assert.Equal(502, failure.StatusCode);
        Assert.Equal(2, model.Calls);
    }

    [Theory]
    [InlineData("interviewSummary", "C1", "A2")]
    [InlineData("interviewSummary", "A1", "A99")]
    [InlineData("crossAnswerInconsistency", "A1", "A2")]
    public async Task Summary_rejects_foreign_keys_and_two_passages_from_one_answer_as_a_contradiction(
        string kind, string first, string second)
    {
        var model = new Model(JsonSerializer.Serialize(new { observations = new[] {
            new { kind, note = "Compare the reported tests.", evidence = new[] { first, second } }
        } }));
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() =>
            new InternalInterviewAiService(model).ReviewInterviewAsync([Question()], [Answer()], default));
        Assert.Equal(502, error.StatusCode);
    }

    [Theory]
    [InlineData("""{"answerRef":"A2","criterionRef":"C1","evidenceQuote":"not in the answer"}""")]
    [InlineData("""{"answerRef":"A2","criterionRef":"C1","criterionQuote":"not in the job"}""")]
    [InlineData("""{"answerRef":"A2","criterionRef":null}""")]
    [InlineData("""{"answerRef":"A2"}""")]
    public async Task Invalid_grade_is_retryable_instead_of_saving_an_unscorable_review(string fields)
    {
        var response = JsonSerializer.Deserialize<Dictionary<string, object>>(fields)!;
        response["kind"] = "skillEvidence";
        response["note"] = "A filter was used.";
        var model = new Model(JsonSerializer.Serialize(new { rubricBand = "complete", observations = new[] { response } }));
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() =>
            new InternalInterviewAiService(model).ReviewAnswerAsync(Question(), Answer(), Criteria, default));
        Assert.Equal(502, error.StatusCode);
    }

    [Fact]
    public async Task Uncertain_observation_remains_unscored_and_followups_do_not_add_marks()
    {
        var model = new Model("""
            {"rubricBand":null,"observations":[{"kind":"needsHumanReview","note":"Confirm the scope.","answerRef":"A1","criterionRef":null}]}
            """);
        var review = await new InternalInterviewAiService(model).ReviewAnswerAsync(Question(), Answer(), Criteria, default);
        Assert.Null(Assert.Single(review).RubricBand);
        Assert.Null(Score(review).Total);
        var followup = Question();
        followup.QuestionEventId = 1;
        var graded = new Model("""
            {"rubricBand":"complete","observations":[{"kind":"skillEvidence","note":"Filtered by id.","answerRef":"A2","criterionRef":"C1"}]}
            """);
        var extra = await new InternalInterviewAiService(graded).ReviewAnswerAsync(followup, Answer(), Criteria, default);
        Assert.Null(Assert.Single(extra).RubricBand);
    }

    [Theory]
    [InlineData(160)]
    [InlineData(240)]
    [InlineData(600)]
    public void Long_multilingual_sources_round_trip_without_splitting_surrogate_pairs(int limit)
    {
        var text = new string('x', limit - 1) + "😀\r\n" + new string('ह', limit + 5) + " No change. अपडेट नहीं किया।";
        var parts = InternalInterviewAiService.EvidenceParts(text, "A", limit);
        Assert.Equal(text, string.Concat(parts.Values));
        Assert.All(parts.Values, p => {
            Assert.InRange(p.Length, 1, limit);
            Assert.False(char.IsLowSurrogate(p[0]) || char.IsHighSurrogate(p[^1]));
        });
    }
}
