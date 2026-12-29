using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class InterviewGuestTests
{
    readonly DateTime now = DateTime.UtcNow;
    readonly InternalInterviewContext context;
    readonly InternalInterviewSession session;
    readonly AuthUser host = new() { Id = 4, IsActive = true };
    readonly AuthUser panel = new() { Id = 8, IsActive = true };
    readonly InterviewGuestLobby lobby = new([]);

    public InterviewGuestTests()
    {
        context = new() { InterviewId = 12, ClientId = 20, ScheduledByUserId = 4, PanelUserIds = [8, 9],
            Mode = "Virtual", LocationOrLink = InternalInterviewPolicy.InternalDestination, TimeZoneId = "UTC",
            ScheduledStart = now.AddMinutes(-5), ScheduledEnd = now.AddMinutes(25) };
        session = new() { InterviewId = 12, CreatedByUserId = 8, Status = "Live", ConsentAtUtc = now, MediaState = "Ready",
            RoomId = Guid.NewGuid().ToString("N"), LinkVersion = Guid.NewGuid().ToString("N"),
            LinkExpiresAtUtc = now.AddHours(1), RetainUntilUtc = now.AddDays(1), ScheduledStartUtc = context.ScheduledStart,
            ScheduledEndUtc = context.ScheduledEnd };
    }

    [Fact]
    public void Guests_must_acknowledge_the_room_transcript_before_admission()
    {
        session.ConfigurationJson = """{"roomTranscriptEnabled":true,"transcriptionEnabled":true}""";
        Assert.Throws<InternalInterviewException>(() => Ask());
        Assert.NotNull(lobby.Decide(new("ask", "Guest", Consent: true, RoomTranscript: true), context, session, null, "", now));
    }

    string Ask()
    {
        var change = lobby.Decide(new("ask", "Sam", Consent: true), context, session, null, "", now)!;
        lobby.Apply(change, now);
        return change.Actor;
    }

    void Act(string action, string actor, AuthUser? user, string? target = null)
    {
        var change = lobby.Decide(new(action, Target: target), context, session, user, actor, now);
        if (change is not null) lobby.Apply(change, now);
    }

    [Fact]
    public void Only_scheduler_hosts_by_default_and_explicit_admin_grants_are_revocable()
    {
        Assert.True(InterviewGuestLobby.IsOwner(context, host));
        Assert.False(InterviewGuestLobby.IsOwner(context, panel));
        var admin = new AuthUser { Id = 99, IsActive = true, Roles = ["super_admin"] };
        Assert.False(InterviewGuestLobby.IsOwner(context, admin));
        Assert.False(lobby.IsRoomHost(context, admin));
        Assert.True(InterviewGuestLobby.CanAssignAdmin(host, 20, 4));
        Assert.True(InterviewGuestLobby.CanAssignAdmin(admin, 20, 4));
        Assert.False(InterviewGuestLobby.CanAssignAdmin(panel, 20, 4));
        Assert.Throws<InternalInterviewException>(() => Act("link", "panel-99", admin));
        lobby.Apply(new("room-host-granted", "panel-4", "panel-99"), now);
        Assert.True(lobby.IsRoomHost(context, admin));
        Act("link", "panel-99", admin);
        Assert.False(new InterviewGuestLobby([]).IsRoomHost(context, admin));
        lobby.Apply(new("room-host-revoked", "panel-4", "panel-99"), now);
        Assert.False(lobby.IsRoomHost(context, admin));
        Assert.True(InternalInterviewPolicy.CanAccess(admin, context));
        admin.ClientId = 3;
        Assert.False(InterviewGuestLobby.IsOwner(context, admin));
        Assert.Throws<InternalInterviewException>(() => Act("link", "panel-8", panel));
        Assert.Throws<InternalInterviewException>(() => Act("promote", "panel-4", host, "panel-44"));
    }

    [Fact]
    public void Rejoin_requires_a_live_ready_room_with_current_consent_and_time_remaining()
    {
        Assert.Equal(context.ScheduledEnd, InternalInterviewPolicy.JoinDeadline(context, session, now));
        Assert.Null(InternalInterviewPolicy.JoinDeadline(context, session, context.ScheduledEnd));
        session.MediaState = "Closing";
        Assert.Null(InternalInterviewPolicy.JoinDeadline(context, session, now));
        session.MediaState = "Ready";
        session.Status = "Completed";
        Assert.Null(InternalInterviewPolicy.JoinDeadline(context, session, now));
        session.Status = "Live";
        session.ConsentAtUtc = null;
        Assert.Null(InternalInterviewPolicy.JoinDeadline(context, session, now));
    }

    [Fact]
    public void Two_guests_with_same_name_need_independent_admission_and_only_hosts_decide()
    {
        var a = Ask(); var b = Ask();
        Assert.NotEqual(a, b);
        Assert.Throws<InternalInterviewException>(() => Act("join", a, null));
        Assert.Throws<InternalInterviewException>(() => Act("admit", b, null, a));
        Assert.Throws<InternalInterviewException>(() => Act("admit", "panel-8", panel, a));
        Act("promote", "panel-4", host, "panel-8");
        Assert.False(lobby.IsRoomHost(context, panel));
        Act("admit", "panel-8", panel, a);
        Act("join", a, null);
        Assert.Throws<InternalInterviewException>(() => Act("reject", "panel-4", host, a));
        Act("demote", "panel-4", host, "panel-8");
        Assert.Throws<InternalInterviewException>(() => Act("reject", "panel-8", panel, b));
        Act("promote", "panel-4", host, a);
        Assert.Throws<InternalInterviewException>(() => Act("promote", a, null, "panel-9"));
        Act("reject", a, null, b);
        Assert.Throws<InternalInterviewException>(() => Act("join", b, null));
        Act("leave", a, null);
        Assert.False(lobby.CanHost(context, null, a));
        Assert.False(lobby.Admitted(a));
    }

    [Fact]
    public void Consent_and_live_room_required_and_pending_requests_expire()
    {
        Assert.Throws<InternalInterviewException>(() => lobby.Decide(new("ask", "Guest"), context, session, null, "", now));
        var seat = Ask();
        Assert.Empty(lobby.Pending(now.AddMinutes(16)));
        session.ConsentAtUtc = null;
        Assert.Throws<InternalInterviewException>(() => Act("admit","panel-4",host,seat));
        session.Status = "Completed";
        Assert.Throws<InternalInterviewException>(() => InterviewGuestLobby.Validate(context,session,null,now));
    }

    [Fact]
    public void Guest_link_and_private_receipt_cannot_be_reused_as_candidate_or_other_room()
    {
        var provider = new EphemeralDataProtectionProvider();
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>
            { ["InternalInterviews:PublicPortalBaseUrl"] = "https://portal.example.org" }).Build();
        var interviews = new InternalInterviewLinks(provider, config, TimeProvider.System);
        var guests = new MeetingLinks(provider, interviews, TimeProvider.System).Guests;
        var ticket = InterviewGuestLobby.Validate(context,session,null,now);
        var receipt = ticket with { Seat = Ask() };
        var invite = guests.Url(receipt).Split("#access=")[1];
        Assert.Null(guests.Read(12, invite).Seat);
        Assert.Equal(receipt, guests.Read(12, guests.Protect(receipt)));
        Assert.Throws<InternalInterviewException>(() => interviews.Read(invite));
        Assert.Throws<InternalInterviewException>(() => guests.Read(12, interviews.Create(session).Url.Split("#access=")[1]));
        Assert.Throws<InternalInterviewException>(() => guests.Read(13, invite));
        session.LinkVersion = Guid.NewGuid().ToString("N");
        Assert.Throws<InternalInterviewException>(() => InterviewGuestLobby.Validate(context,session,ticket,now));
    }

    [Fact]
    public void Earlier_guest_receipt_is_recognized_only_inside_the_same_extended_live_room()
    {
        var invite = InterviewGuestLobby.Validate(context,session,null,now);
        session.LinkExpiresAtUtc = now.AddHours(2);
        session.ConfigurationJson = FrevMeet.Pin("{}", new("all"));
        context.ScheduledEnd = context.ScheduledEnd.AddMinutes(37);
        session.ScheduledEndUtc = context.ScheduledEnd;
        Assert.Equal(invite.EndUtc.AddMinutes(37), InterviewGuestLobby.Validate(context,session,invite,now).EndUtc);
        Assert.Throws<InternalInterviewException>(() => InterviewGuestLobby.Validate(context,session,invite with { RoomId="wrong" },now));
        Assert.Throws<InternalInterviewException>(() => InterviewGuestLobby.Validate(context,session,invite with { Version="old" },now));
        Assert.Throws<InternalInterviewException>(() => InterviewGuestLobby.Validate(context,session,invite,invite.EndUtc));
    }

    [Fact]
    public void Admitted_guests_survive_roster_checks_and_are_never_panel_users()
    {
        var seat = Ask();
        Act("admit", "panel-4", host, seat);
        var observed = InternalInterviewRepository.ActiveParticipant(JsonSerializer.SerializeToElement(new {
            identity = seat, sid = "PA_Guest", state = "ACTIVE" }), now);
        Assert.Equal(seat, observed!.Value.Actor);
        Assert.Contains("Guest", observed.Value.Text);
        Assert.False(InterviewGuestLobby.IsGuest("guest-unknown"));
    }
}
