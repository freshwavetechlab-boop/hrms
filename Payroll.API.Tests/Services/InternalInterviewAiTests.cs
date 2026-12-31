using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class InternalInterviewAiTests
{
    [Fact]
    public void Literal_question_dedup_covers_human_handoff_and_duplicate_bank_ids_without_semantic_guessing()
    {
        InternalInterviewEvent[] events = [new() { Kind = "question", Source = "panel", Text = "  Explain\tAPI\r\nisolation? " },
            new() { Kind = "note", Text = "Explain C++?" }];
        Assert.True(InternalInterviewRepository.AlreadyAsked(events, "explain API isolation?"));
        Assert.False(InternalInterviewRepository.AlreadyAsked(events, "Explain API authentication?"));
        Assert.False(InternalInterviewRepository.AlreadyAsked(events, "Explain C++?"));
        Assert.NotEqual(InternalInterviewRepository.QuestionIdentity("Explain C++?"), InternalInterviewRepository.QuestionIdentity("Explain C#?"));
        Assert.Equal(new[] { "How do you test?", "Show an example." }, InternalInterviewRepository.ApprovedFollowUps(new() {
            FollowUpInstructions = "How do you test?\n  HOW   DO YOU TEST?\nShow an example."
        }));
    }
    private static readonly InternalInterviewEvent Question = new() { Id = 1, InterviewId = 7, Kind = "question", Text = "How did you validate the API?" };
    private static readonly InternalInterviewEvent Answer = new() { Id = 2, InterviewId = 7, Kind = "answer", QuestionEventId = 1, Text = "I tested authentication and verified HTTP 403 for a different client." };
    private sealed class SlowModel : IInternalInterviewLanguageModel
    {
        public readonly TaskCompletionSource<JsonElement> Pending = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public int Calls;
        public Task<JsonElement> GenerateAsync(string prompt, string instruction, CancellationToken ct)
        {
            Calls++;
            return Pending.Task;
        }
    }

    [Fact]
    public async Task Slow_selection_uses_only_relevant_approved_questions_without_queueing_more_inference()
    {
        var model = new SlowModel();
        var service = new InternalInterviewAiService(model);
        string[] choices = ["Which browser was used?", "How did you test client isolation?"];
        var timed = await service.SelectLiveFollowUpAsync(new(), Question, Answer, choices, TimeSpan.FromMilliseconds(10), default)
            .WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal(1, timed.Index);
        Assert.Equal("bank-followup-fallback", timed.Source);
        var concurrent = await service.SelectLiveFollowUpAsync(new(), Question, Answer, ["Which browser was used?"], TimeSpan.FromSeconds(2), default);
        Assert.Null(concurrent.Index);
        Assert.Equal(1, model.Calls);
        model.Pending.SetResult(JsonSerializer.SerializeToElement(new { index = 0 }));
        Assert.Equal(1, timed.Index);
        Assert.Null(InternalInterviewAiService.PickApprovedProbe("Please skip the client example.", choices));
        Assert.Null(InternalInterviewAiService.PickApprovedProbe("next question", choices));
        Assert.Equal(0, InternalInterviewAiService.PickApprovedProbe("रिपोर्ट भेजी", ["रिपोर्ट की जाँच कैसे की?"]));
    }

    [Fact]
    public async Task Fast_model_selection_and_cancellation_take_precedence_over_fallback()
    {
        var service = new InternalInterviewAiService(new Selector("""{"index":0}"""));
        string[] choices = ["How did you check permissions?", "How did you test client isolation?"];
        InterviewQuestion bank = new() { Question = Question.Text, EvaluationCriteria = "Verify tenant isolation" };
        var result = await service.SelectLiveFollowUpAsync(bank, Question, Answer, choices, TimeSpan.FromSeconds(3), default);
        Assert.Equal(0, result.Index);
        Assert.Equal("ai-bank-followup", result.Source);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => service.SelectLiveFollowUpAsync(bank, Question, Answer,
            choices, TimeSpan.FromSeconds(3), new CancellationToken(true)));
    }
    private sealed class Selector(string reply) : IInternalInterviewLanguageModel
    {
        public Task<JsonElement> GenerateAsync(string prompt, string instruction, CancellationToken ct)
        {
            using var request = JsonDocument.Parse(prompt);
            Assert.Equal(Answer.Text, request.RootElement.GetProperty("answer").GetString());
            Assert.Equal(Question.Text, request.RootElement.GetProperty("question").GetString());
            Assert.Equal("Verify tenant isolation", request.RootElement.GetProperty("criteria").GetString());
            Assert.Equal(2, request.RootElement.GetProperty("followUps").GetArrayLength());
            using var response = JsonDocument.Parse(reply);
            return Task.FromResult(response.RootElement.Clone());
        }
    }
    [Fact]
    public async Task Follow_up_uses_the_current_answer_and_only_an_approved_choice_or_skip()
    {
        var bank = new InterviewQuestion { Question = Question.Text, EvaluationCriteria = "Verify tenant isolation" };
        string[] choices = ["What went wrong?", "How did you verify access for another tenant?"];
        Task<int?> Choose(string json) => new InternalInterviewAiService(new Selector(json))
            .ChooseFollowUpAsync(bank, Question, Answer, choices, default);
        Assert.Equal(1, await Choose("""{"index":1}"""));
        Assert.Null(await Choose("""{"index":null}"""));
        await Assert.ThrowsAsync<InternalInterviewException>(() => Choose("""{"index":2}"""));
        await Assert.ThrowsAsync<InternalInterviewException>(() => Choose("""{"question":"new text"}"""));
        var fake = new ForbiddenModel();
        await Assert.ThrowsAsync<InternalInterviewException>(() => new InternalInterviewAiService(fake)
            .ChooseFollowUpAsync(bank, Question, new() { Kind = "answer", QuestionEventId = 1, InterviewId = 8 }, choices, default));
        Assert.Equal(0, fake.Calls);
    }
    [Fact]
    public void Review_keeps_host_bound_evidence_and_never_model_supplied_ids_scores_or_decisions()
    {
        using var body = JsonDocument.Parse("""{"hire":true,"score":100,"questionEventId":999,"observations":[{"kind":"skillEvidence","note":"Mentions authorization testing.","evidenceQuote":"verified HTTP 403 for a different client"}]}""");
        var review = Assert.Single(InternalInterviewAiService.ValidateReview(body.RootElement, Question, Answer));
        Assert.Equal(Question.Id, review.QuestionEventId); Assert.Equal(Answer.Id, review.AnswerEventId);
        var serialized = JsonSerializer.Serialize(review);
        Assert.DoesNotContain("hire", serialized); Assert.DoesNotContain("score", serialized); Assert.DoesNotContain("999", serialized);
    }
    [Theory]
    [InlineData("honesty", "I tested authentication")]
    [InlineData("reject", "I tested authentication")]
    [InlineData("skillEvidence", "I have 20 years of experience")]
    [InlineData("skillEvidence", "")]
    [InlineData("skillEvidence", " ")]
    [InlineData("skillEvidence", ".")]
    public void Unsupported_categories_and_fabricated_evidence_are_rejected(string kind, string evidenceQuote)
    {
        var body = JsonSerializer.SerializeToElement(new { observations = new[] { new { kind, note = "Unsupported claim", evidenceQuote } } });
        Assert.Throws<InternalInterviewException>(() => InternalInterviewAiService.ValidateReview(body, Question, Answer));
    }
    [Fact]
    public async Task Browser_and_other_interview_evidence_never_reaches_model()
    {
        var fake = new ForbiddenModel(); var service = new InternalInterviewAiService(fake);
        await Assert.ThrowsAsync<InternalInterviewException>(() => service.ReviewAnswerAsync(Question, new() { InterviewId = 7, Id = 3, Kind = "blur", QuestionEventId = 1 }, "test criteria", default));
        await Assert.ThrowsAsync<InternalInterviewException>(() => service.ReviewAnswerAsync(Question, new() { InterviewId = 7, Id = 3, Kind = "transcript", Text = "unsubmitted", QuestionEventId = 1 }, "test criteria", default));
        await Assert.ThrowsAsync<InternalInterviewException>(() => service.ReviewAnswerAsync(Question, new() { InterviewId = 7, Id = 3, Kind = "answer", Actor = "panel:7", Text = "panel-only note", QuestionEventId = 1 }, "test criteria", default));
        await Assert.ThrowsAsync<InternalInterviewException>(() => service.ReviewAnswerAsync(Question, new() { InterviewId = 8, Id = 3, Kind = "answer", QuestionEventId = 1 }, "test criteria", default));
        Assert.Equal(0, fake.Calls);
    }
    [Fact]
    public async Task Panel_review_compares_the_submitted_answer_with_the_saved_criteria_and_keeps_the_quote()
    {
        var result = await new InternalInterviewAiService(new ReviewModel())
            .ReviewAnswerAsync(Question, Answer, "Verify tenant isolation", default);
        var note = Assert.Single(result);
        Assert.Equal(Answer.Id, note.AnswerEventId);
        Assert.Equal(Question.Id, note.QuestionEventId);
        Assert.Equal("HTTP 403", note.EvidenceQuote);
        Assert.DoesNotContain("criterionQuote", JsonSerializer.Serialize(note, InternalInterviewSession.Json));
    }

    [Fact]
    public async Task Scenario_probe_review_links_both_sources_and_keeps_the_check_panel_only()
    {
        const string expected = "Measure renewal uplift against a baseline and account for the promotion.";
        const string probe = "Which baseline did you use to measure the improvement?";
        var followUp = new InternalInterviewEvent { Id = 5, InterviewId = 7, QuestionEventId = 4, Kind = "question", Text = "How did you measure impact?" };
        var submission = new InternalInterviewEvent { Id = 6, InterviewId = 7, QuestionEventId = 5, Kind = "answer", Actor = "candidate", Text = "Renewals दस प्रतिशत बढ़े थे।" };
        var main = new InternalInterviewEvent { Id = 4, InterviewId = 7, Kind = "question", Text = "Describe a discount campaign you ran." };
        var model = new ScenarioModel(JsonSerializer.SerializeToElement(new { observations = new[] {
            new { kind = "needsHumanReview", note = "The reported increase does not identify the comparison period.",
                evidenceQuote = "दस प्रतिशत बढ़े", criterionQuote = "against a baseline", verificationQuestion = probe }
        } }));
        var service = new InternalInterviewAiService(model);
        var note = Assert.Single(await service.ReviewAnswerAsync(followUp, submission, expected, default, main));
        using var data = JsonDocument.Parse(model.Prompt);
        Assert.Equal(main.Text, data.RootElement.GetProperty("mainQuestion").GetString());
        Assert.Equal(followUp.Text, data.RootElement.GetProperty("question").GetProperty("Text").GetString());
        Assert.Contains("दस प्रतिशत", model.Prompt);
        Assert.Equal(followUp.Id, note.QuestionEventId);
        Assert.Equal(submission.Id, note.AnswerEventId);
        Assert.Equal("दस प्रतिशत बढ़े", note.EvidenceQuote);
        Assert.Equal("against a baseline", note.CriterionQuote);
        Assert.Equal(probe, note.VerificationQuestion);
        var serialized = JsonSerializer.SerializeToElement(note, InternalInterviewSession.Json);
        Assert.Equal(note.CriterionQuote, serialized.GetProperty("criterionQuote").GetString());
        Assert.Equal(probe, serialized.GetProperty("verificationQuestion").GetString());
    }

    [Theory]
    [InlineData("Trust score 90%")]
    [InlineData("I recommend hiring this person.")]
    [InlineData("The applicant appears dishonest.")]
    [InlineData("Reject this candidate.")]
    public void Hiring_or_trust_verdicts_in_draft_text_are_rejected_even_with_real_quotes(string note)
    {
        var body = JsonSerializer.SerializeToElement(new { observations = new[] {
            new { kind = "skillEvidence", note, evidenceQuote = "verified HTTP 403" }
        } });
        Assert.Throws<InternalInterviewException>(() => InternalInterviewAiService.ValidateReview(body, Question, Answer));
    }

    [Theory]
    [InlineData("needsHumanReview", "tenant isolation", "Explain? Why?")]
    [InlineData("needsHumanReview", "tenant isolation", "Go to https://example.com?")]
    [InlineData("needsHumanReview", "Tenant Isolation", "What did you do?")]
    [InlineData("needsHumanReview", "HTTP 403", "What did you do?")]
    [InlineData("skillEvidence", "tenant isolation", "What did you do?")]
    public async Task Invalid_criteria_and_verification_questions_are_never_saved(string kind, string criterionQuote, string verificationQuestion)
    {
        var model = new ScenarioModel(JsonSerializer.SerializeToElement(new { observations = new[] {
            new { kind, note = "A check", evidenceQuote = "HTTP 403", criterionQuote, verificationQuestion }
        } }));
        var service = new InternalInterviewAiService(model);
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() => service.ReviewAnswerAsync(Question, Answer, "Verify tenant isolation", default));
        Assert.Equal(502, error.StatusCode);
    }

    [Fact]
    public async Task No_assumed_rubric_no_foreign_main_question_and_no_partial_answer()
    {
        var model = new ScenarioModel(JsonSerializer.SerializeToElement(new { observations = new[] {
            new { kind = "skillEvidence", note = "Checked access.", evidenceQuote = "HTTP 403", criterionQuote = "tenant isolation" }
        } }));
        await Assert.ThrowsAsync<InternalInterviewException>(() => new InternalInterviewAiService(model).ReviewAnswerAsync(Question, Answer, "", default));
        var fake = new ForbiddenModel();
        var service = new InternalInterviewAiService(fake);
        var followUp = new InternalInterviewEvent { Id = 5, InterviewId = 7, Kind = "question", QuestionEventId = 4, Text = "How?" };
        var answer = new InternalInterviewEvent { Id = 6, InterviewId = 7, Kind = "answer", QuestionEventId = 5, Text = "We checked HTTP 403." };
        var foreign = new InternalInterviewEvent { Id = 4, InterviewId = 8, Kind = "question", Text = "Other interview" };
        await Assert.ThrowsAsync<InternalInterviewException>(() => service.ReviewAnswerAsync(followUp, answer, "", default, foreign));
        answer.Text = new string('ह', 5000);
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() => service.ReviewAnswerAsync(followUp, answer, "", default));
        Assert.Equal(422, error.StatusCode);
        Assert.Equal(0, fake.Calls);
    }

    private sealed class ScenarioModel(JsonElement reply) : IInternalInterviewLanguageModel
    {
        public string Prompt = "";
        public Task<JsonElement> GenerateAsync(string prompt, string instruction, CancellationToken ct)
        { Prompt = prompt; return Task.FromResult(reply); }
    }

    private sealed class ReviewModel : IInternalInterviewLanguageModel
    {
        public Task<JsonElement> GenerateAsync(string prompt, string instruction, CancellationToken ct)
        {
            using var data = JsonDocument.Parse(prompt);
            Assert.Equal(Question.Text, data.RootElement.GetProperty("question").GetProperty("Text").GetString());
            Assert.Equal(Answer.Text, data.RootElement.GetProperty("answer").GetProperty("parts").GetProperty("A1").GetString());
            Assert.Equal("Verify tenant isolation", data.RootElement.GetProperty("criteria").GetProperty("C1").GetString());
            Assert.Contains("needsHumanReview", data.RootElement.GetProperty("task").GetString());
            Assert.Contains("Never hire", instruction);
            return Task.FromResult(JsonSerializer.SerializeToElement(new {
                observations = new[] { new { kind = "skillEvidence", note = "Checked the response for another client.", evidenceQuote = "HTTP 403" } }
            }));
        }
    }

    private sealed class ForbiddenModel : IInternalInterviewLanguageModel
    {
        public int Calls;
        public Task<JsonElement> GenerateAsync(string prompt, string instruction, CancellationToken ct) { Calls++; throw new InvalidOperationException("Must not call model."); }
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("3")]
    public void Non_object_responses_are_controlled_failures_not_worker_crash_loops(string json)
    {
        using var response = JsonDocument.Parse(json);
        var error = Assert.Throws<InternalInterviewException>(() => InternalInterviewAiService.ValidateReview(response.RootElement, Question, Answer));
        Assert.Equal(502, error.StatusCode);
    }
}
