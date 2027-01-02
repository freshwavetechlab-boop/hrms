using System.Text.Json;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal sealed record InterviewMark(long QuestionEventId, string Skill, int Weight, string Result, int? Points,
    string? Reason = null, bool CanRecheck = false);
internal sealed record InterviewMarks(int Planned, List<InterviewMark> Items, decimal? Total);
internal sealed record PanelAgreement(int Pairs, decimal? MeanAbsoluteGap, decimal? MeanSignedGap);

// Review-only. Neither ATS, recruitment_interviews.OverallScore nor a hiring recommendation
// is written here. Preserve the v1 anchors when introducing future scoring versions.
internal static class InterviewScoring
{
    internal static int? Level(string? band) => band switch
    {
        "contradicted" or "offTopic" => 0, "limited" => 1, "partial" => 2, "substantial" => 3, "complete" => 4, _ => null
    };

    internal static InterviewMarks Calculate(InternalInterviewSession session, IEnumerable<InternalInterviewEvent> events)
    {
        var config = session.Configuration;
        if (session.Status != "Completed" || !session.TranscriptionConsent || session.MediaState == "Purged"
            || config.Mode is not ("AI" or "Hybrid")) return new(0, [], null);
        var bank = session.Questions;
        var planned = Math.Min(config.MaxQuestions, bank.Count);
        var room = events.Where(e => e.InterviewId == session.InterviewId).OrderBy(e => e.Id).ToList();
        var answers = room.Where(e => e.Kind == "answer" && e.Actor == "candidate").ToLookup(e => e.QuestionEventId);
        var reviews = room.Where(e => e.Kind == "ai-review" && e.Actor == "ai-assistant" && e.Source == "frevopilot")
            .ToLookup(e => e.EventKey);
        var items = new List<InterviewMark>();
        var used = new HashSet<long>();
        foreach (var turn in room.Where(e => e.Kind == "question" && e.Actor == "ai-assistant" && e.QuestionEventId is null))
        {
            var q = bank.FirstOrDefault(q => turn.Source == "bank:" + q.Id && turn.Text == q.Question);
            if (q is null || !used.Add(q.Id) || q.QuestionWeight is < 1 or > 100)
                return new(planned, items, null);
            var submissions = answers[turn.Id].ToList();
            var answer = submissions.Count == 1 ? submissions[0] : null;
            InterviewMark Mark(string status, int? points = null, string? reason = null, bool recheck = false)
                => new(turn.Id, q.Skill, q.QuestionWeight, status, points, reason, recheck);
            if (answer is null || string.IsNullOrWhiteSpace(answer.Text) || answer.Id <= turn.Id)
                items.Add(Mark(submissions.Count == 0 ? "unanswered" : "manual"));
            else if (q.QuestionType == "MCQ")
            {
                if (q.Options is not { Length: 4 } || q.CorrectOptionIndex is not (>= 0 and < 4)
                    || q.Options.Distinct(StringComparer.Ordinal).Count() != 4 || !q.Options.Contains(answer.Text))
                    items.Add(Mark("manual"));
                else items.Add(q.Options[q.CorrectOptionIndex.Value] == answer.Text ? Mark("correct", 4) : Mark("incorrect", 0));
            }
            else
            {
                var key = "review:" + answer.Id;
                var review = reviews[key].FirstOrDefault();
                if (!InternalInterviewAiService.HasUsableCriteria(q.EvaluationCriteria))
                {
                    items.Add(Mark("manual", reason: "missingCriteria"));
                    continue;
                }
                var band = GroundedBand(q, turn, answer, review);
                // A recheck may fill a missing grade, never overwrite an existing mark.
                var retry = reviews[key + ":grade"].FirstOrDefault();
                var linked = q.QuestionType == "Open" && review?.QuestionEventId == turn.Id && review.Id > answer.Id;
                if (Level(band) is null && linked && retry != null && retry.Id > review!.Id)
                    band = GroundedBand(q, turn, answer, retry);
                items.Add(Level(band) is int points ? Mark(band!, points)
                    : review == null ? Mark("pending")
                    : Mark("manual", reason: band == null ? "unverified" : "missingGrade",
                        recheck: retry == null && linked));
            }
        }
        // No prorating incomplete rounds. Follow-ups and human discussion remain in the evidence view.
        decimal? total = planned > 0 && items.Count == planned && items.All(q => q.Points.HasValue)
            ? Math.Round(25m * items.Sum(q => q.Weight * q.Points!.Value) / items.Sum(q => q.Weight), 2, MidpointRounding.AwayFromZero)
            : null;
        return new(planned, items, total);
    }

    private static string? GroundedBand(InterviewQuestion q, InternalInterviewEvent turn, InternalInterviewEvent answer, InternalInterviewEvent? review)
    {
        if (review == null || review.QuestionEventId != turn.Id || review.Id <= answer.Id || q.QuestionType != "Open") return null;
        try
        {
            var first = JsonSerializer.Deserialize<InterviewDraftObservation[]>(review.Text, InternalInterviewSession.Json)?.FirstOrDefault();
            return first != null && first.QuestionEventId == turn.Id && first.AnswerEventId == answer.Id
                && !string.IsNullOrWhiteSpace(first.EvidenceQuote) && answer.Text.Contains(first.EvidenceQuote, StringComparison.Ordinal)
                && !string.IsNullOrWhiteSpace(first.CriterionQuote) && q.EvaluationCriteria.Contains(first.CriterionQuote, StringComparison.Ordinal)
                ? first.RubricBand ?? "" : null;
        }
        catch (JsonException) { return null; }
    }

    internal static PanelAgreement Agreement(IEnumerable<decimal> gaps)
    {
        var values = gaps.ToArray();
        return values.Length == 0 ? new(0, null, null)
            : new(values.Length, Math.Round(values.Average(x => Math.Abs(x)), 2), Math.Round(values.Average(), 2));
    }
}
