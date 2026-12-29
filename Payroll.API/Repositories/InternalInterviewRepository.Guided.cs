using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

public sealed partial class InternalInterviewRepository
{
    internal static void VerifyQuestionAccess(InternalInterviewSession session, QuestionAccess response)
    {
        Require(session.Revision == response.Revision && session.Control == "Requested"
            && InterviewGuestLobby.Ready(session) && session.TranscriptionConsent
            && session.Configuration.Mode is "AI" or "Hybrid" && session.Questions.Count > 0
            && FrevMeet.Pinned(session.ConfigurationJson) != null, "The question request has changed. Try again.", 409);
        Require(!response.Accept || (response.Camera && response.Screen), "Turn on camera and share your screen to start questions.");
    }

    internal async Task AnswerQuestionRequestAsync(InterviewAccess access, QuestionAccess response)
    {
        Require(access.IsCandidate, "Only the invited candidate can respond.", 403);
        await using var db = Db(); await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var id = access.Context.InterviewId;
        var session = await LockedAsync(db, tx, id);
        Require(session.LinkVersion == access.Session.LinkVersion, "The candidate link has been replaced.", 410);
        RequireOpen(await ContextAsync(db, id, tx), session, Now);
        VerifyQuestionAccess(session, response);
        var request = await db.QuerySingleAsync<InternalInterviewEvent>("""
            SELECT Actor,Source,Text FROM recruitment_internal_interview_events
            WHERE InterviewId=@id AND Kind='questions-requested' ORDER BY Id DESC LIMIT 1
            """, new { id }, tx);
        session.Control = response.Accept ? "AI" : "Human";
        await SaveSessionAsync(db, tx, session);
        await AppendAsync(db, tx, id, Guid.NewGuid().ToString(), response.Accept ? "questions-accepted" : "questions-declined",
            "candidate", "candidate-reported", response.Accept ? "Candidate reported camera and screen sharing on." : "Candidate chose to continue talking.");
        if (response.Accept)
            await AppendAsync(db, tx, id, Guid.NewGuid().ToString(), "session-ai", request.Actor, request.Source, request.Text);
        await tx.CommitAsync();
    }

    // Only an actual transition to hidden during guided questions counts. Never score a
    // focus change, resize, permission dialog, duplicate POST or an introduction event.
    internal static bool CountsAsSwitch(InternalInterviewSession session, string? previous) =>
        session.Control == "AI" && InterviewGuestLobby.Ready(session) && session.TranscriptionConsent
        && FrevMeet.Pinned(session.ConfigurationJson) != null && previous != "question-hidden";

    internal static string SwitchAction(int previousWarnings) => previousWarnings < 3 ? "tab-warning" : "tab-limit-reached";

    private async Task<long> CheckTabLimitAsync(MySqlConnection db, MySqlTransaction tx, InternalInterviewSession session, long eventId)
    {
        var id = session.InterviewId;
        var previous = await db.ExecuteScalarAsync<string>("""
            SELECT Kind FROM recruitment_internal_interview_events WHERE InterviewId=@id AND Id<@eventId
            AND (Kind='session-ai' OR (Actor='candidate' AND Kind IN ('visibility-visible','question-hidden','media-connected')))
            ORDER BY Id DESC LIMIT 1
            """, new { id, eventId }, tx);
        if (!CountsAsSwitch(session, previous)) return eventId;
        var count = await db.ExecuteScalarAsync<int>("""
            SELECT COUNT(*) FROM recruitment_internal_interview_events
            WHERE InterviewId=@id AND Kind='tab-warning' AND Source='server'
            """, new { id }, tx);
        var kind = SwitchAction(count);
        if (kind == "tab-limit-reached")
        {
            session.Status = "Completed";
            session.EndedAtUtc = Now;
            session.RetainUntilUtc = Now.AddDays(RetentionDays);
            session.MediaState = "Closing";
            await SaveSessionAsync(db, tx, session);
        }
        return await AppendAsync(db, tx, id, $"switch:{eventId}", kind, "server", "server",
            kind == "tab-warning" ? $"Tab switch warning {count + 1} of 3." : "Fourth reported tab switch ended this room. Hiring outcome unchanged.");
    }
}
