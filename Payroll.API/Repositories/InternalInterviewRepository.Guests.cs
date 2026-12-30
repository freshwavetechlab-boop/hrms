using System.Data;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

public sealed partial class InternalInterviewRepository
{
    private static async Task<InterviewGuestLobby> ReadLobbyAsync(MySqlConnection db, InternalInterviewSession session, IDbTransaction? tx = null)
    {
        var events = await db.QueryAsync<InternalInterviewEvent>("""
            SELECT Actor, Kind, Text, CreatedAtUtc FROM recruitment_internal_interview_events
            WHERE InterviewId=@InterviewId AND Source=@Source AND EventKey LIKE @Prefix ORDER BY Id
            """, new { session.InterviewId, InterviewGuestLobby.Source, Prefix = InterviewGuestLobby.Prefix(session) + "%" }, tx);
        return new(events);
    }

    internal async Task<object> GuestLobbyAsync(long id, GuestCommand command, AuthUser? user, InterviewGuestTicket? ticket,
        InterviewGuestLinks links, InternalInterviewTransport transport, CancellationToken ct, string? origin = null)
    {
        Require((user is null) != (ticket is null), "Check the guest invitation.", 401);
        await using var db = Db();
        await db.OpenAsync(ct);
        var scoped = user is null ? null : await ContextAsync(db, id);
        if (user is not null) await AuthorizeAsync(db, scoped!, user);
        // Mutations and grant issuance share the session lock with closing, consent and link changes.
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
        var session = await db.QuerySingleOrDefaultAsync<InternalInterviewSession>(
            "SELECT * FROM recruitment_internal_interview_sessions WHERE InterviewId=@id" +
            (command.Action == "status" ? "" : " FOR UPDATE"), new { id }, tx)
            ?? throw new InternalInterviewException(404, "Interview unavailable.");
        var context = await ContextAsync(db, id, tx);
        if (user is not null)
        {
            Require(CanAccess(user, context) && scoped!.ClientId == context.ClientId && scoped.JobLocation == context.JobLocation,
                "Interview unavailable.", 404);
        }
        var now = Now;
        var invite = InterviewGuestLobby.Validate(context, session, ticket, now);
        if (command.Action is "ask" or "join" && meetingSettings != null)
            Require(!(await meetingSettings.PausesAsync(ct)).Guests, "Guest joining is paused by the administrator.", 409);
        var lobby = await ReadLobbyAsync(db, session, tx);
        var actor = user is null ? ticket!.Seat ?? "" : InterviewGuestLobby.Panel(user.Id);
        if (ticket?.Seat is not null) Require(lobby.Seats.ContainsKey(actor), "This guest request is unavailable.", 410);
        var change = lobby.Decide(command, context, session, user, actor, now);
        if (change is not null)
        {
            var key = InterviewGuestLobby.Prefix(session) + Guid.NewGuid().ToString("N")[..22];
            await AppendAsync(db, tx, id, key, change.Kind, change.Actor, InterviewGuestLobby.Source, change.Text);
            lobby.Apply(change, now);
            if (command.Action == "ask") actor = change.Actor;
        }
        var seat = lobby.Seats.GetValueOrDefault(actor);
        var host = lobby.CanHost(context, user, actor);
        var owner = lobby.IsRoomHost(context, user);
        object? grant = null;
        if (command.Action == "join")
            grant = await transport.MeetGrantAsync(FrevMeet.Required(session.ConfigurationJson), session.RoomId,
                invite.EndUtc, actor, seat!.Name + " (Guest)", origin, ct, capture: MeetingCapture.For(session));
        await tx.CommitAsync(ct);
        return new
        {
            state = seat is { State: "waiting" } && seat.RequestedAtUtc.AddMinutes(15) <= now ? "expired" : seat?.State ?? "new",
            ready = InterviewGuestLobby.Ready(session), end = invite.EndUtc, recording = session.Configuration.RecordingEnabled,
            transcript = session.Configuration.RoomTranscriptEnabled,
            host, owner, grant,
            manageHosts = user is not null && InterviewGuestLobby.CanAssignAdmin(user, context.ClientId, context.ScheduledByUserId),
            requestCode = seat?.Identity[6..12].ToUpperInvariant(),
            receipt = command.Action == "ask" || (seat?.State == "admitted" && ticket != null && ticket.EndUtc < invite.EndUtc)
                ? links.Protect(invite with { Seat = actor }) : null,
            link = command.Action == "link" ? links.Url(invite) : null,
            pending = host ? lobby.Pending(now).Select(s => new { s.Identity, s.Name, s.RequestedAtUtc }) : null,
            guests = owner ? lobby.Seats.Values.Where(s => s.State == "admitted").Select(s => new
                { s.Identity, s.Name, coHost = lobby.CoHosts.Contains(s.Identity) }) : null,
            panel = owner ? context.PanelUserIds.Where(uid => uid != context.ScheduledByUserId && uid != user!.Id)
                .Select(uid => new { id = uid, identity = InterviewGuestLobby.Panel(uid), coHost = lobby.CoHosts.Contains(InterviewGuestLobby.Panel(uid)) }) : null
        };
    }
}
