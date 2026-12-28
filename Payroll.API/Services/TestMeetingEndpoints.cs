using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Payroll.API.Models;
using Payroll.API.Repositories;
using static Payroll.API.Services.InternalInterviewPolicy;
using static Payroll.API.Services.InternalInterviewEndpoints;

namespace Payroll.API.Services;

internal sealed record MeetingRequest(int ClientId, string EmployeeCode, string ExpectedEmail,
    string Title, DateTimeOffset? Start, int Minutes);
internal sealed record MeetingGuest(string Name, string? ResumeSeat = null);
internal sealed class MeetingRecipient
{
    public int Id { get; set; }
    public string EmployeeCode { get; set; } = "";
    public string FullName { get; set; } = "";
    public string WorkEmail { get; set; } = "";
    public int? WorkLocationId { get; set; }
}
internal sealed record MeetingWindow(DateTime StartUtc, DateTime EndUtc);
internal sealed record MeetingTicket(long Id, string Version, DateTime Expiry);
internal sealed class MeetingRow
{
    public string ConfigurationJson { get; set; } = "{}";
    public string LinkVersion { get; set; } = "";
    public string RoomId { get; set; } = "";
    public string Delivery { get; set; } = "";
    public long Id { get; set; }
    public string Title { get; set; } = "";
    public DateTime StartUtc { get; set; }
    public DateTime EndUtc { get; set; }
}

internal sealed class MeetingLinks(IDataProtectionProvider provider, InternalInterviewLinks links, TimeProvider time)
{
    internal InterviewGuestLinks Guests { get; } = new(provider, links, time);
    // Deliberately separate from candidate credentials, which can access interview evidence.
    private readonly IDataProtector protector = provider.CreateProtector("HRMS.TestMeeting.Guest.v1");

    // A shared invitation identifies a room, not a person. A browser can reclaim only its own
    // random seat, and only after presenting the current invitation and passing the time checks.
    internal (string Identity, string Receipt) Seat(MeetingRow meeting, string? receipt)
    {
        var seat = provider.CreateProtector("HRMS.FrevMeet.Seat.v1", meeting.RoomId, meeting.LinkVersion);
        if (receipt is null)
        {
            var identity = "guest-" + Guid.NewGuid().ToString("N");
            return (identity, seat.Protect(identity));
        }
        const string invalid = "This seat is no longer available. Rejoin the meeting.";
        Require(receipt.Length is > 0 and <= 2048, invalid, 401);
        try
        {
            var identity = seat.Unprotect(receipt);
            Require(InterviewGuestLobby.IsGuest(identity), invalid, 401);
            return (identity, receipt);
        }
        catch (Exception ex) when (ex is CryptographicException or FormatException)
        { throw new InternalInterviewException(401, invalid); }
    }

    internal string BaseUrl(string origin)
    {
        var url = links.PortalOrigin().GetLeftPart(UriPartial.Authority);
        Require(string.Equals(url, origin, StringComparison.OrdinalIgnoreCase),
            "The configured interview portal does not match this browser. Check InternalInterviews:PublicPortalBaseUrl.", 503);
        return url;
    }

    internal string Create(string origin, MeetingRow meeting)
    {
        var ticket = new MeetingTicket(meeting.Id, meeting.LinkVersion, DateTime.SpecifyKind(meeting.EndUtc, DateTimeKind.Utc));
        return $"{origin}/meeting/{meeting.Id}#access={protector.Protect(JsonSerializer.Serialize(ticket))}";
    }

    internal MeetingTicket Read(long id, string? token)
    {
        const string invalid = "This meeting link is invalid or expired.";
        Require(!string.IsNullOrWhiteSpace(token) && token.Length <= 4096, invalid, 401);
        try
        {
            var ticket = JsonSerializer.Deserialize<MeetingTicket>(protector.Unprotect(token!));
            Require(ticket is not null && ticket.Id == id && ticket.Expiry > time.GetUtcNow().UtcDateTime, invalid, 410);
            return ticket!;
        }
        catch (Exception e) when (e is CryptographicException or JsonException or FormatException)
        { throw new InternalInterviewException(401, invalid); }
    }
}

internal static class TestMeetingEndpoints
{
    internal static MeetingWindow Schedule(DateTimeOffset? start, int minutes, DateTime now)
    {
        Require(minutes is 15 or 30 or 45 or 60 or 90 or 120, "Choose a meeting duration.");
        var from = start?.UtcDateTime ?? now;
        Require(from >= now.AddMinutes(-2) && from <= now.AddHours(2), "Choose a time within the next two hours.");
        from = new DateTime(from.Ticks - from.Ticks % TimeSpan.TicksPerSecond, DateTimeKind.Utc);
        return new(from, from.AddMinutes(minutes));
    }

    internal static string Label(string? text, int max)
    {
        var value = text?.Trim() ?? "";
        Require(value.Length > 0 && value.Length <= max && !value.Any(char.IsControl), $"Enter a name of 1–{max} characters on one line.");
        return value;
    }

    internal static object Summary(MeetingRow m) => new { m.Id, m.Title,
        start = DateTime.SpecifyKind(m.StartUtc, DateTimeKind.Utc), end = DateTime.SpecifyKind(m.EndUtc, DateTimeKind.Utc) };

    internal static string EmailBody(MeetingRow m, string link)
    {
        var start = m.StartUtc.AddMinutes(330);
        var end = m.EndUtc.AddMinutes(330);
        return $"""
            <h2>{WebUtility.HtmlEncode(m.Title)}</h2>
            <p>FrevMeet · Test client</p>
            <p>{start:dd MMM yyyy, hh:mm tt} to {end:dd MMM yyyy, hh:mm tt} IST</p>
            <p><a href="{WebUtility.HtmlEncode(link)}">Join meeting</a></p>
            <p>Enter a display name. Your microphone and camera start off. Anyone with this link can join during the scheduled time, so share it only with intended test guests. To reconnect, reopen this link.</p>
            """;
    }

    internal static void Map(RouteGroupBuilder admin, RouteGroupBuilder guest, IConfiguration config)
    {
        admin.MapGet("/meetings/{id:long}/host", async (long id, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(await repository.MeetingRoleAsync(User(context), id)));
        admin.MapPost("/meetings/{id:long}/end", async (long id, InternalInterviewRepository repository,
            InternalInterviewTransport transport, InternalInterviewMediaStore media, HttpContext context, CancellationToken ct) =>
            Results.Ok(new { closed = await repository.EndMeetingAsync(User(context), id, transport, media, ct) }));

        admin.MapGet("/meetings", async (int clientId, string employeeCode, InternalInterviewRepository repository,
            [FromServices] MeetingLinks links, HttpContext context) =>
        {
            var user = User(context);
            var person = await repository.MeetingRecipientAsync(user, clientId, employeeCode);
            var origin = links.BaseUrl(context.Request.Headers.Origin.ToString() is { Length: > 0 } value
                ? value : $"{context.Request.Scheme}://{context.Request.Host}");
            var meetings = await repository.MeetingsAsync(clientId, user, person.WorkEmail);
            return Results.Ok(new { person.EmployeeCode, person.FullName, person.WorkEmail,
                meetings = meetings.Select(m => new { meeting = Summary(m), m.Delivery, link = links.Create(origin, m) }) });
        });

        admin.MapPost("/meetings", async (MeetingRequest request, InternalInterviewRepository repository,
            InternalInterviewTransport transport, [FromServices] MeetingLinks links, [FromServices] NotificationRepository notifications,
            [FromServices] TimeProvider time, HttpContext context, CancellationToken ct) =>
        {
            var user = User(context);
            InternalInterviewRuntimeState.Read(config).RequireAdmission();
            Require(config.GetValue("BackgroundWorkers:Enabled", true), "Enable the room cleanup worker before scheduling meetings.", 503);
            var origin = links.BaseUrl(context.Request.Headers.Origin.ToString());
            var person = await repository.MeetingRecipientAsync(user, request.ClientId, request.EmployeeCode);
            Require(person.WorkEmail == request.ExpectedEmail, "The employee email changed. Check the recipient again.", 409);
            var title = Label(request.Title, 70);
            var window = Schedule(request.Start, request.Minutes, time.GetUtcNow().UtcDateTime);
            var meeting = await repository.ScheduleMeetingAsync(user, request.ClientId, person, title, window, transport, ct);
            var link = links.Create(origin, meeting);
            var (sent, error) = await notifications.SendDirectAsync(person.WorkEmail, $"FrevMeet · {title}",
                EmailBody(meeting, link), new NotificationEvent
                {
                    EventCode = "TEST_MEETING_INVITE", ResourceType = "TestMeeting", ResourceId = meeting.Id.ToString(),
                    ClientId = request.ClientId, ActorUserId = user.Id, ActorName = user.DisplayName, ActorEmail = user.Email
                }, ct);
            return Results.Ok(new { meeting = Summary(meeting), link, delivery = sent ? "Sent" : "Failed", error });
        });

        guest.MapGet("/meetings/{id:long}", async (long id, [FromServices] MeetingLinks links, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(Summary(await repository.MeetingAsync(links.Read(id, context.Request.Headers["X-Interview-Token"]), false))));
        // A short call may end before the next maintenance tick. The browser can request
        // an early check but cannot assert presence, report departures or end the room.
        guest.MapPost("/meetings/{id:long}/connected", async (long id, [FromServices] MeetingLinks links,
            InternalInterviewRepository repository, InternalInterviewTransport transport, InternalInterviewMediaStore media,
            HttpContext context, CancellationToken ct) =>
        {
            await repository.MeetingAsync(links.Read(id, context.Request.Headers["X-Interview-Token"]), false);
            await repository.ReconcileMediaAsync(id, transport, media, ct);
            return Results.NoContent();
        });
        guest.MapPost("/meetings/{id:long}/join", async (long id, MeetingGuest guest, [FromServices] MeetingLinks links,
            InternalInterviewRepository repository, InternalInterviewTransport transport, HttpContext context, CancellationToken ct) =>
        {
            var name = Label(guest.Name, 50);
            var ticket = links.Read(id, context.Request.Headers["X-Interview-Token"]);
            var meeting = await repository.MeetingAsync(ticket, true);
            if (FrevMeet.Pinned(meeting.ConfigurationJson) is { } meet)
            {
                var seat = links.Seat(meeting, guest.ResumeSeat);
                return Results.Ok(await transport.MeetGrantAsync(meet, meeting.RoomId, meeting.EndUtc,
                    seat.Identity, name, context.Request.Headers.Origin, ct, 12, seat.Receipt));
            }
            var options = await transport.EnsureMeetingRoomAsync(meeting.RoomId, meeting.EndUtc, ct);
            return Results.Ok(transport.MeetingGrant(options, meeting.RoomId, meeting.EndUtc, name));
        });
    }
}
