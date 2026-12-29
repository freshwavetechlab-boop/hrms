using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

public sealed partial class InternalInterviewRepository
{
    internal static int AvailableExtension(InternalInterviewSession session)
    {
        var latest = session.ScheduledStartUtc.AddHours(4);
        if (latest > session.LinkExpiresAtUtc) latest = session.LinkExpiresAtUtc;
        return Math.Clamp((int)Math.Floor((latest - session.ScheduledEndUtc).TotalMinutes), 0, 120);
    }

    internal static DateTime ExtendedDeadline(InternalInterviewContext context, InternalInterviewSession session, InterviewExtension request, DateTime now)
    {
        RequireOpen(context, session, now);
        Require(InterviewGuestLobby.Ready(session) && FrevMeet.Pinned(session.ConfigurationJson) != null
            && session.Revision == request.Revision, "This room changed. Check the current end time.", 409);
        Require(request.Minutes >= 1 && request.Minutes <= AvailableExtension(session),
            "Choose extra minutes within the four-hour interview and candidate link limits.", 409);
        var end = session.ScheduledEndUtc.AddMinutes(request.Minutes);
        return end;
    }

    internal async Task ExtendAsync(long id, InterviewExtension request, AuthUser user,
        InternalInterviewTransport transport, CancellationToken ct)
    {
        await using var db = Db(); await db.OpenAsync(ct);
        var scope = await ContextAsync(db, id);
        await AuthorizeAsync(db, scope, user);
        await using var tx = await db.BeginTransactionAsync(ct);
        var session = await LockedAsync(db, tx, id);
        await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_interviews WHERE Id=@id FOR UPDATE", new { id }, tx);
        var context = await ContextAsync(db, id, tx);
        var lobby = await ReadLobbyAsync(db, session, tx);
        Require(scope.ClientId == context.ClientId && scope.JobLocation == context.JobLocation &&
            lobby.IsRoomHost(context, user), "Only a room host may extend the interview.", 403);
        var end = ExtendedDeadline(context, session, request, Now);
        var local = TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(end, DateTimeKind.Utc),
            TimeZoneInfo.FindSystemTimeZoneById(context.TimeZoneId));
        Require(ScheduleUtc(local, context.TimeZoneId) == end, "Choose a different end time across this time-zone change.", 409);
        var overlaps = await db.QueryAsync<(DateTime Start, DateTime End, string Zone)>("""
            SELECT DISTINCT i.ScheduledStart,i.ScheduledEnd,i.TimeZoneId FROM recruitment_interviews i
            JOIN recruitment_interview_panel_members p ON p.InterviewId=i.Id
            JOIN recruitment_interview_panel_members here ON here.PanelUserId=p.PanelUserId AND here.InterviewId=@id
            LEFT JOIN recruitment_internal_interview_sessions s ON s.InterviewId=i.Id
            WHERE i.Id<>@id AND i.Status IN ('Scheduled','Rescheduled')
              AND (s.InterviewId IS NULL OR s.Status NOT IN ('Completed','Cancelled','No Show'))
              AND i.ScheduledStart < @until AND i.ScheduledEnd > @since
            """, new { id, since = session.ScheduledEndUtc.AddDays(-1), until = end.AddDays(1) }, tx);
        Require(!overlaps.Any(row => ScheduleUtc(row.Start, row.Zone) < end && ScheduleUtc(row.End, row.Zone) > session.ScheduledEndUtc),
            "A panel member has another interview during this extension. Try a shorter duration.", 409);

        var old = session.ScheduledEndUtc;
        await db.ExecuteAsync("UPDATE recruitment_interviews SET ScheduledEnd=@local, UpdatedAt=UTC_TIMESTAMP() WHERE Id=@id", new { id, local }, tx);
        await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET ScheduledEndUtc=@end WHERE InterviewId=@id", new { id, end }, tx);
        session.RetainUntilUtc = end.AddDays(RetentionDays);
        await SaveSessionAsync(db, tx, session);
        await AppendAsync(db, tx, id, Guid.NewGuid().ToString(), "time-extended", $"panel:{user.Id}", "server",
            $"Host extended this interview by {request.Minutes} minutes.");
        await transport.ExtendInterviewAsync(FrevMeet.Pinned(session.ConfigurationJson)!, session.RoomId, old, end);
        await tx.CommitAsync(CancellationToken.None);
    }
}
