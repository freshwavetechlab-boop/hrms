using System.Text.Json;
using Payroll.API.Models;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

public sealed record InterviewSummaryEvidence(long QuestionEventId, long AnswerEventId, DateTime AnsweredAtUtc, string EvidenceQuote);
public sealed record InterviewSummaryObservation(string Kind, string Note, IReadOnlyList<InterviewSummaryEvidence> Evidence);
public sealed record InterviewDraftSummary(int QuestionCount, int AnswerCount, IReadOnlyList<long> UnansweredQuestionEventIds,
    IReadOnlyList<InterviewSummaryObservation> Observations);

public sealed partial class InternalInterviewAiService
{
    // Deliberately one bounded request, not N-squared answer comparisons. Full answers only:
    // an oversized interview fails visibly rather than silently omitting evidence/context.
    public async Task<InterviewDraftSummary> ReviewInterviewAsync(IReadOnlyList<InternalInterviewEvent> questions,
        IReadOnlyList<InternalInterviewEvent> answers, CancellationToken ct)
    {
        ValidateSummaryInput(questions, answers);
        // Closed choices have an approved key and are graded separately. Never treat picking
        // an option as a personal claim, or send the key to a language model.
        var open = questions.Where(q => q.QuestionType != "MCQ").ToArray();
        var replies = answers.Where(a => open.Any(q => q.Id == a.QuestionEventId)).ToArray();
        if (replies.Length == 0) return Summary(questions, answers, []);
        // Unique across replies. A reference binds the excerpt, question, answer and
        // timestamp together, even for repeated answers in the same session.
        var sources = new Dictionary<string, InterviewSummaryEvidence>(StringComparer.Ordinal);
        var inputs = new List<object>();
        foreach (var a in replies)
        {
            var parts = EvidenceParts(a.Text, "A", 160, sources.Count);
            foreach (var (key, text) in parts)
                sources.Add(key, new(a.QuestionEventId!.Value, a.Id, a.CreatedAtUtc, text.Trim()));
            inputs.Add(new { questionId = a.QuestionEventId, parts });
        }
        var prompt = JsonSerializer.Serialize(new {
            task = """
                Read all questions and submitted answers together, including follow-ups. Give up to TWO brief
                observations within 256 tokens. Prefer an interviewSummary explaining a concrete action and its
                stated outcome. Separate proposed actions from actual results. Use needsHumanReview for an
                unresolved claim and suggest how to verify it. Use crossAnswerInconsistency only for conflicting
                claims in the SAME context, citing TWO DISTINCT answers. Different projects, dates or hypothetical
                scenarios may explain differences. In evidence list 1 to 3 keys from answers[].parts (A1, A2, ...).
                Use only keys that support the note. Do not copy text. Preserve negations. No honesty inference,
                score or hiring decision. Return {"observations":[]} if nothing is supported.
                """,
            questions = open.Select(q => new { id = q.Id, text = q.Text }),
            answers = inputs,
            output = new { observations = new[] { new { kind = "interviewSummary", note = "short supported observation", evidence = new[] { "A1" } } } }
        }, InterviewPromptJson);
        // Same budget as the saved local provider, including its system preamble, on both adapters.
        Require(FitsInterviewPrompt(prompt),
            "Combined interview review exceeds the model input limit. No partial transcript was analyzed. Use the complete saved timeline and per-answer drafts for human review.", 422);
        var response = await model.GenerateAsync(prompt, Instruction, ct);
        return Summary(questions, answers, ValidateSummary(response, open, replies, sources).Observations);
    }

    internal static InterviewDraftSummary ValidateSummary(JsonElement response, IReadOnlyList<InternalInterviewEvent> questions,
        IReadOnlyList<InternalInterviewEvent> answers) => ValidateSummary(response, questions, answers, null);

    private static InterviewDraftSummary ValidateSummary(JsonElement response, IReadOnlyList<InternalInterviewEvent> questions,
        IReadOnlyList<InternalInterviewEvent> answers, IReadOnlyDictionary<string, InterviewSummaryEvidence>? sources)
    {
        ValidateSummaryInput(questions, answers);
        Require(response.ValueKind == JsonValueKind.Object && response.TryGetProperty("observations", out var items)
            && items.ValueKind == JsonValueKind.Array && items.GetArrayLength() <= 2, "Combined AI review did not match the evidence-only contract.", 502);
        var observations = new List<InterviewSummaryObservation>();
        foreach (var item in response.GetProperty("observations").EnumerateArray())
        {
            Require(item.ValueKind == JsonValueKind.Object && item.TryGetProperty("kind", out var kind) && kind.ValueKind == JsonValueKind.String
                && item.TryGetProperty("note", out var note) && note.ValueKind == JsonValueKind.String
                && item.TryGetProperty("evidence", out var refs) && refs.ValueKind == JsonValueKind.Array && refs.GetArrayLength() is > 0 and <= 3,
                "Combined AI review has incomplete evidence.", 502);
            var category = item.GetProperty("kind").GetString()!; var text = item.GetProperty("note").GetString()!;
            Require(category is "interviewSummary" or "skillEvidence" or "needsHumanReview" or "crossAnswerInconsistency",
                "Combined AI review used an unsupported observation category.", 502);
            Require(!string.IsNullOrWhiteSpace(text) && text.Length <= 240, "Combined AI observation is empty or too long.", 502);
            CheckDraftText(text);
            var evidence = new List<InterviewSummaryEvidence>();
            foreach (var reference in item.GetProperty("evidence").EnumerateArray())
            {
                if (reference.ValueKind == JsonValueKind.String)
                {
                    var source = sources?.GetValueOrDefault(reference.GetString()!);
                    Require(source != null && source.EvidenceQuote.Length <= 160 && source.EvidenceQuote.Any(char.IsLetterOrDigit)
                        && answers.Any(a => a.Id == source.AnswerEventId && a.QuestionEventId == source.QuestionEventId
                            && a.Text.Contains(source.EvidenceQuote, StringComparison.Ordinal)),
                        "Combined AI review referenced unavailable answer evidence.", 502);
                    evidence.Add(source!);
                    continue;
                }
                Require(reference.ValueKind == JsonValueKind.Object && reference.TryGetProperty("answer", out var index)
                    && index.ValueKind == JsonValueKind.Number && index.TryGetInt32(out var i) && i >= 0 && i < answers.Count
                    && reference.TryGetProperty("quote", out var quote) && quote.ValueKind == JsonValueKind.String,
                    "Combined AI review referenced unavailable answer evidence.", 502);
                var answer = answers[reference.GetProperty("answer").GetInt32()]; var excerpt = reference.GetProperty("quote").GetString()!;
                Require(excerpt.Length <= 160 && excerpt.Any(char.IsLetterOrDigit) && answer.Text.Contains(excerpt, StringComparison.Ordinal),
                    "Combined AI evidence was not found in the referenced answer. Human review is required.", 502);
                evidence.Add(new(answer.QuestionEventId!.Value, answer.Id, answer.CreatedAtUtc, excerpt));
            }
            Require(category != "crossAnswerInconsistency" || evidence.Select(e => e.AnswerEventId).Distinct().Count() >= 2,
                "A cross-answer observation needs evidence from at least two distinct answers.", 502);
            observations.Add(new(category, text, evidence));
        }
        return Summary(questions, answers, observations);
    }

    private static void ValidateSummaryInput(IReadOnlyList<InternalInterviewEvent> questions, IReadOnlyList<InternalInterviewEvent> answers)
    {
        Require(questions.All(q => q.Kind == "question") && questions.Select(q => q.Id).Distinct().Count() == questions.Count
            && questions.Select(q => q.InterviewId).Distinct().Count() <= 1
            && answers.Select(a => a.Id).Distinct().Count() == answers.Count
            && answers.All(a => IsSubmittedAnswer(a) && questions.Any(q => q.Id == a.QuestionEventId && q.InterviewId == a.InterviewId)),
            "Combined review evidence must be submitted answers and questions from one interview.");
    }

    private static InterviewDraftSummary Summary(IReadOnlyList<InternalInterviewEvent> questions, IReadOnlyList<InternalInterviewEvent> answers,
        IReadOnlyList<InterviewSummaryObservation> observations) => new(questions.Count, answers.Count,
            questions.Where(q => !answers.Any(a => a.QuestionEventId == q.Id)).Select(q => q.Id).ToArray(), observations);
}
