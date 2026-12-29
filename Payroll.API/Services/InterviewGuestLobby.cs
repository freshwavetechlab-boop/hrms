using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Payroll.API.Models;
using Payroll.API.Repositories;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

internal sealed record GuestCommand(string Action, string? Name = null, string? Target = null, bool Consent = false, bool RoomTranscript = false);
internal sealed record InterviewGuestTicket(long InterviewId, string Version, string RoomId, DateTime EndUtc, string? Seat = null);
internal sealed record GuestSeat(string Identity, string Name, string State, DateTime RequestedAtUtc);
internal sealed record GuestChange(string Kind, string Actor, string Text);

internal sealed class InterviewGuestLinks(IDataProtectionProvider provider, InternalInterviewLinks portal, TimeProvider time)
{
    // A public invite can only knock. Each browser receives its own protected receipt.
    private readonly IDataProtector protection = provider.CreateProtector("HRMS.Interview.GuestLobby.v1");
    internal string Protect(InterviewGuestTicket invite) => protection.Protect(JsonSerializer.Serialize(invite));
    internal string Url(InterviewGuestTicket invite)
        => $"{portal.PortalOrigin().GetLeftPart(UriPartial.Authority)}/interview-guest/{invite.InterviewId}#access={Protect(invite with { Seat = null })}";

    internal InterviewGuestTicket Read(long id, string? credential)
    {
        const string invalid = "This guest invitation is invalid or has expired.";
        Require(credential is { Length: > 0 and <= 4096 }, invalid, 401);
        try
        {
            var ticket = JsonSerializer.Deserialize<InterviewGuestTicket>(protection.Unprotect(credential!));
            Require(ticket is not null && ticket.InterviewId == id && ticket.EndUtc > time.GetUtcNow().UtcDateTime
                && (ticket.Seat is null || InterviewGuestLobby.IsGuest(ticket.Seat)), invalid, 410);
            return ticket!;
        }
        catch (Exception e) when (e is CryptographicException or JsonException or FormatException)
        { throw new InternalInterviewException(401, invalid); }
    }
}

// Project only server-authored lobby events for this invitation version. No candidate claims
// or relay management grants are issued to participants, including delegated moderators.
internal sealed class InterviewGuestLobby
{
    internal const int MaxGuests = 8;
    internal const string Source = "guest-lobby";
    internal readonly Dictionary<string, GuestSeat> Seats = new();
    internal readonly HashSet<string> CoHosts = new();
    // Explicit full-host grants are separate from guest moderation, even for panel users.
    internal readonly HashSet<string> AdminHosts = new();
    internal static bool IsGuest(string id) => id.StartsWith("guest-", StringComparison.Ordinal)
        && id.Length == 38 && Guid.TryParseExact(id[6..], "N", out _);
    internal static string Panel(int id) => $"panel-{id}";
    internal static string Prefix(InternalInterviewSession s) => $"guest:{s.LinkVersion}:";
    internal static bool IsOwner(InternalInterviewContext context, AuthUser? user) =>
        user is { IsActive: true, Id: > 0, MustChangePassword: false } && user.Id == context.ScheduledByUserId;

    internal static bool CanAssignAdmin(AuthUser user, int clientId, int creator) =>
        user is { IsActive: true, Id: > 0, MustChangePassword: false } && SelectedClientAccess.Allows(user, clientId)
        && (user.Id == creator || InternalInterviewPolicy.IsSuperAdmin(user) || Has(user, "security.manage", "settings.manage"));

    internal bool AssignedAdmin(AuthUser user, int clientId) =>
        !user.MustChangePassword && InternalInterviewPolicy.IsSuperAdmin(user) && SelectedClientAccess.Allows(user, clientId)
        && AdminHosts.Contains(Panel(user.Id));

    internal bool IsRoomHost(InternalInterviewContext context, AuthUser? user) =>
        IsOwner(context, user) || (user is not null && AssignedAdmin(user, context.ClientId));

    internal InterviewGuestLobby(IEnumerable<InternalInterviewEvent> events)
    {
        foreach (var row in events)
            Apply(new(row.Kind, row.Actor, row.Text), DateTime.SpecifyKind(row.CreatedAtUtc, DateTimeKind.Utc));
    }

    internal void Apply(GuestChange change, DateTime now)
    {
        var (kind, actor, target) = change;
        switch (kind)
        {
            case "guest-request": Seats[actor] = new(actor, target, "waiting", now); break;
            case "guest-promote": CoHosts.Add(target); break;
            case "guest-demote": CoHosts.Remove(target); break;
            case "room-host-granted": AdminHosts.Add(target); break;
            case "room-host-revoked": AdminHosts.Remove(target); break;
            case "guest-admit" or "guest-reject" or "guest-leave" when Seats.TryGetValue(target, out var seat):
                Seats[target] = seat with { State = kind == "guest-admit" ? "admitted" : kind == "guest-reject" ? "rejected" : "left" };
                if (kind == "guest-leave") CoHosts.Remove(target);
                break;
        }
    }

    internal bool Admitted(string actor) => Seats.GetValueOrDefault(actor)?.State == "admitted";
    internal bool CanHost(InternalInterviewContext context, AuthUser? user, string actor) =>
        IsRoomHost(context, user) || (CoHosts.Contains(actor) && (user is null
            ? Admitted(actor) : actor == Panel(user.Id) && context.PanelUserIds.Contains(user.Id)));

    internal static InterviewGuestTicket Validate(InternalInterviewContext context, InternalInterviewSession session,
        InterviewGuestTicket? ticket, DateTime now)
    {
        RequireOpen(context, session, now);
        var end = ScheduleUtc(context.ScheduledEnd, context.TimeZoneId);
        Require(session.Control != "Meeting" && session.Status is "Scheduled" or "Waiting" or "Live"
            && session.MediaState is not ("Closing" or "Closed" or "Purged") && session.RetainUntilUtc > now,
            "This interview is no longer available.", 410);
        Require(ticket is null || (ticket.InterviewId == session.InterviewId && ticket.Version == session.LinkVersion
            && ticket.RoomId == session.RoomId && (ticket.EndUtc == end ||
                (ticket.EndUtc > now && ticket.EndUtc < end && Ready(session) && FrevMeet.Pinned(session.ConfigurationJson) != null))),
            "The host changed this interview. Ask for a new link.", 410);
        return new(session.InterviewId, session.LinkVersion, session.RoomId, end);
    }

    internal static bool Ready(InternalInterviewSession session) =>
        session.Status == "Live" && session.ConsentAtUtc.HasValue && session.MediaState == "Ready";
    internal IEnumerable<GuestSeat> Pending(DateTime now) =>
        Seats.Values.Where(s => s.State == "waiting" && s.RequestedAtUtc.AddMinutes(15) > now);

    internal GuestChange? Decide(GuestCommand command, InternalInterviewContext context, InternalInterviewSession session,
        AuthUser? user, string actor, DateTime now)
    {
        var target = command.Target ?? "";
        switch (command.Action)
        {
            case "status": return null;
            case "ask":
                Require(user is null && actor == "" && command.Consent, "Agree to the guest notice before joining.", 403);
                Require(now >= ScheduleUtc(context.ScheduledStart, context.TimeZoneId).AddMinutes(-30), "The lobby opens 30 minutes before the interview.", 409);
                Require(!session.Configuration.RoomTranscriptEnabled || command.RoomTranscript, "Review the room transcription notice before joining.", 403);
                Require(Seats.Count < 100 && Pending(now).Count() < 20, "The guest lobby is full. Contact the host.", 429);
                return new("guest-request", "guest-" + Guid.NewGuid().ToString("N"), TestMeetingEndpoints.Label(command.Name, 50));
            case "join":
                Require(user is null && Admitted(actor) && Ready(session), "Wait for the host to admit you.", 403);
                return null;
            case "leave":
                Require(user is null && Seats.ContainsKey(actor), "Unknown guest.", 403);
                return Seats[actor].State is "waiting" or "admitted" ? new("guest-leave", actor, actor) : null;
            case "link":
                Require(CanHost(context, user, actor), "Only hosts can share the guest link.", 403);
                return null;
            case "admit" or "reject":
                Require(CanHost(context, user, actor), "Only hosts can decide guest requests.", 403);
                Require(Pending(now).Any(s => s.Identity == target), "This request has expired or already been handled.", 409);
                if (command.Action == "admit")
                {
                    Require(Ready(session), "Admit the candidate and start the interview first.", 409);
                    var available = 13 - context.PanelUserIds.Count;
                    Require(Seats.Values.Count(s => s.State == "admitted") < Math.Min(MaxGuests, available),
                        "All guest seats are in use.", 409);
                }
                return new("guest-" + command.Action, actor, target);
            case "promote" or "demote":
                Require(IsRoomHost(context, user), "Only a room host can change co-hosts.", 403);
                Require(Admitted(target) || context.PanelUserIds.Any(id => id != context.ScheduledByUserId && Panel(id) == target),
                    "Choose an assigned panel member or an admitted guest.", 400);
                Require(CoHosts.Contains(target) != (command.Action == "promote"), "That role has already changed.", 409);
                return new("guest-" + command.Action, actor, target);
            default: throw new InternalInterviewException(400, "Unknown guest action.");
        }
    }
}

internal static class InterviewGuestEndpoints
{
    internal static void Map(RouteGroupBuilder admin, RouteGroupBuilder guests)
    {
        admin.MapPost("/{id:long}/guests", async (long id, GuestCommand command, InternalInterviewRepository repo,
            [FromServices] MeetingLinks links, InternalInterviewTransport transport, HttpContext ctx) =>
            Results.Ok(await repo.GuestLobbyAsync(id, command, InternalInterviewEndpoints.User(ctx), null, links.Guests, transport, ctx.RequestAborted)));
        guests.MapPost("/{id:long}/guest-lobby", async (long id, GuestCommand command, InternalInterviewRepository repo,
            [FromServices] MeetingLinks links, InternalInterviewTransport transport, HttpContext ctx) =>
            Results.Ok(await repo.GuestLobbyAsync(id, command, null, links.Guests.Read(id, ctx.Request.Headers["X-Interview-Token"]),
                links.Guests, transport, ctx.RequestAborted, ctx.Request.Headers.Origin)));
    }
}
