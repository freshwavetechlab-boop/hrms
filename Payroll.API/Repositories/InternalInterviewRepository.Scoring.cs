using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

internal sealed record PanelReference(decimal? Total, int Submitted, int Required, string Method, bool AwaitingOwn);

public sealed partial class RecruitmentTalentRepository
{
    // Follow the same application, location, stage and feedback visibility rules as the panel editor.
    internal static async Task<Dictionary<long, PanelReference>> ScoringReferencesAsync(MySqlConnection db, AuthUser user, long[] ids)
    {
        if (ids.Length == 0) return [];
        var all = CanRecordOtherPanelFeedback(user);
        var interviews = (await InterviewRowsAsync(db, user, null, null, interviewIds: ids))
            .Where(i => i.Status is not ("Cancelled" or "No Show") && (!IsPanelScoped(user) || i.PanelUserIds.Contains(user.Id)))
            .ToList();
        if (interviews.Count == 0) return [];
        var feedback = (await db.QueryAsync<PanelAggregateScore>("""
            SELECT f.InterviewId, f.PanelUserId, f.OverallScore, pm.PanelRole FROM recruitment_interview_feedback f
            JOIN recruitment_interview_panel_members pm ON pm.InterviewId=f.InterviewId AND pm.PanelUserId=f.PanelUserId
            WHERE f.InterviewId IN @allowed AND (@all OR f.PanelUserId=@userId) ORDER BY f.OverallScore
            """, new { allowed = interviews.Select(i => i.Id).ToArray(), all, userId = user.Id })).ToLookup(f => f.InterviewId);
        return interviews.ToDictionary(i => i.Id, i => ScoringReference(user, i, feedback[i.Id]));
    }

    internal static PanelReference ScoringReference(AuthUser user, RecruitmentInterview interview, IEnumerable<PanelAggregateScore> rows)
    {
        var all = CanRecordOtherPanelFeedback(user);
        var required = interview.PanelUserIds.Where(id => all || id == user.Id).ToHashSet();
        var scores = rows.Where(s => s.InterviewId == interview.Id && required.Contains(s.PanelUserId)).ToList();
        var awaiting = required.Contains(user.Id) && scores.All(s => s.PanelUserId != user.Id);
        var method = all ? interview.PanelAggregationMethod : "Own";
        var ready = required.Count > 0 && scores.Count == required.Count && required.SetEquals(scores.Select(s => s.PanelUserId))
            && scores.All(s => s.OverallScore is >= 0 and <= 100);
        return new PanelReference(ready ? AggregatePanelScore(scores, method) : null, scores.Count, required.Count, method, awaiting);
    }
}

public sealed partial class InternalInterviewRepository
{
    internal async Task<object> ScorecardAsync(long id, AuthUser user)
    {
        var access = await AccessAsync(id, user);
        var session = access.Session;
        var c = access.Context;
        var config = session.Configuration;
        Require(user.IsActive && session.Status == "Completed" && config.Mode is "AI" or "Hybrid"
            && session.TranscriptionConsent && c.ApplicationId > 0, "Scoring is available after a consented AI interview.", 409);
        Require(session.Questions.All(q => q.PositionId == c.PositionId && q.ClientId == c.ClientId),
            "The saved questions do not match this job.", 409);
        var manager = RecruitmentTalentRepository.CanRecordOtherPanelFeedback(user);
        await using var db = Db();
        await db.OpenAsync();
        // Only the authorised aggregate reviewer can compare across interviews. Bound the cohort
        // and match the full snapshot, including wording, criteria, answer keys, order and weights.
        var ids = new List<long> { id };
        if (manager)
        {
            ids.AddRange(await db.QueryAsync<long>("""
                SELECT s.InterviewId FROM recruitment_internal_interview_sessions s
                JOIN recruitment_interviews i ON i.Id=s.InterviewId
                JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId
                JOIN recruitment_internal_interview_sessions origin ON origin.InterviewId=@id
                WHERE a.ClientId=@ClientId AND a.PositionId=@PositionId AND s.InterviewId<>@id
                  AND s.Status='Completed' AND s.TranscriptionConsent=1 AND s.RetainUntilUtc>@now AND s.MediaState<>'Purged'
                  AND s.QuestionsJson=origin.QuestionsJson
                  AND JSON_EXTRACT(s.ConfigurationJson,'$.mode','$.maxQuestions','$.answerSeconds','$.followUpLimit')
                    = JSON_EXTRACT(origin.ConfigurationJson,'$.mode','$.maxQuestions','$.answerSeconds','$.followUpLimit')
                ORDER BY s.EndedAtUtc DESC, s.InterviewId DESC LIMIT 49
                """, new { c.ClientId, c.PositionId, id, now = Now }));
        }
        var references = await RecruitmentTalentRepository.ScoringReferencesAsync(db, user, ids.ToArray());
        if (!references.TryGetValue(id, out var panel)) throw new InternalInterviewException(404, "Interview unavailable.");
        if (panel.AwaitingOwn) return new { interviewId = id, panel };
        var allowed = references.Where(r => r.Key == id || r.Value.Total.HasValue && !r.Value.AwaitingOwn
            && r.Value.Method == panel.Method).Select(r => r.Key).ToArray();
        var sessions = (await db.QueryAsync<InternalInterviewSession>("""
            SELECT InterviewId, Status, TranscriptionConsent, MediaState, ConfigurationJson, QuestionsJson
            FROM recruitment_internal_interview_sessions
            WHERE InterviewId IN @allowed AND Status='Completed' AND TranscriptionConsent=1
              AND RetainUntilUtc>@now AND MediaState<>'Purged'
            """, new { allowed, now = Now })).ToDictionary(s => s.InterviewId);
        if (!sessions.ContainsKey(id)) throw new InternalInterviewException(410, "Interview evidence expired.");
        var events = (await db.QueryAsync<InternalInterviewEvent>("""
            SELECT e.* FROM recruitment_internal_interview_events e
            JOIN recruitment_internal_interview_sessions s ON s.InterviewId=e.InterviewId
            WHERE e.InterviewId IN @allowed AND s.Status='Completed' AND s.TranscriptionConsent=1
              AND s.RetainUntilUtc>@now AND s.MediaState<>'Purged'
              AND ((e.Kind='question' AND e.QuestionEventId IS NULL AND e.Actor='ai-assistant')
                OR (e.Kind='answer' AND e.Actor='candidate') OR (e.Kind='ai-review' AND e.Actor='ai-assistant'))
            """, new { allowed, now = Now })).ToLookup(e => e.InterviewId);
        var marks = InterviewScoring.Calculate(sessions[id], events[id]);
        var gaps = new List<decimal>();
        var sources = Asked(events[id]);
        foreach (var other in allowed)
        {
            if (references[other].Total is not decimal human || !sessions.TryGetValue(other, out var room)
                || !sources.SequenceEqual(Asked(events[other]))) continue;
            var score = other == id ? marks : InterviewScoring.Calculate(room, events[other]);
            if (score.Total is decimal ai) gaps.Add(ai - human);
        }
        return new { interviewId = id, marks, panel, gap = marks.Total - panel.Total,
            agreement = manager ? InterviewScoring.Agreement(gaps) : null };

        static IEnumerable<string> Asked(IEnumerable<InternalInterviewEvent> room) =>
            room.Where(e => e.Kind == "question").OrderBy(e => e.Id).Select(e => e.Source);
    }
}
