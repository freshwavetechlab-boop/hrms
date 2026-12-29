using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class FrevMeetTests
{
    const string Secret = "local-frevmeet-test-test-test-test-1";
    const string Origin = "https://portal.example.org";
    static readonly string Room = Guid.NewGuid().ToString("N");
    static readonly FrevMeet Meet = new("all");
    static readonly IConfiguration Config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        { ["InternalInterviews:RelaySecret"] = Secret }).Build();

    [Fact]
    public void Rollout_keeps_old_rooms_and_support_independent()
    {
        var options = new InternalInterviewOptions { SupportRelay = new(DevSetuRelay.DefaultSocket, DevSetuRelay.DefaultTicket) };
        Assert.Null(FrevMeet.Select(options));
        options.MeetingRelay = new("test");
        Assert.Null(FrevMeet.Select(options, new()));
        Assert.Null(FrevMeet.Select(options, new() { Mode = "AI", TranscriptionEnabled = true }));
        Assert.NotNull(FrevMeet.Select(options));
        options.MeetingRelay = Meet;
        Assert.Same(Meet, FrevMeet.Select(options, new()));
        Assert.Same(Meet, FrevMeet.Select(options, new() { RecordingEnabled = true }));
        Assert.Same(Meet, FrevMeet.Select(options, new() { TranscriptionEnabled = true }));
        Assert.Null(FrevMeet.Select(options, new() { Mode = "AI" }));
        foreach (var mode in new[] { "AI", "Hybrid" })
        {
            var interview = new InternalInterviewConfiguration { Mode = mode, TranscriptionEnabled = true };
            Assert.Same(Meet, FrevMeet.Select(options, interview));
            interview.RecordingEnabled = true;
            Assert.Same(Meet, FrevMeet.Select(options, interview));
        }
        var json = FrevMeet.Pin("{\"language\":\"en\"}", Meet);
        options.MeetingRelay = new();
        Assert.Equal(Meet, FrevMeet.Pinned(json));
        Assert.Null(FrevMeet.Pinned("{}"));
        Assert.Equal(DevSetuRelay.DefaultSocket, options.SupportRelay.WebSocketUrl);
    }

    [Fact]
    public void Endpoints_cannot_reuse_voice_or_external_paths()
    {
        Meet.Validate(Config, Secret);
        foreach (var address in new[] { DevSetuRelay.DefaultTicket, "https://other.invalid/devsetu/v1/frevmeet/control",
            Meet.ControlUrl + "?x", Meet.ControlUrl + "#x", Meet.ControlUrl + "/../../voice-relay/ticket" })
            Assert.Throws<InternalInterviewException>(() => (Meet with { ControlUrl = address }).Validate(Config, Secret));
        Assert.Throws<InternalInterviewException>(() => Meet.Validate(Config, ""));
    }

    [Fact]
    public async Task Pinned_meeting_uses_authenticated_room_specific_commands_and_private_browser_tickets()
    {
        var fake = new Control();
        var transport = new InternalInterviewTransport(Config, fake, TimeProvider.System);
        var end = DateTime.UtcNow.AddMinutes(30);
        var session = new InternalInterviewSession { RoomId = Room, ScheduledEndUtc = end, Status = "Live",
            ConsentAtUtc = DateTime.UtcNow, ConfigurationJson = FrevMeet.Pin("{}", Meet) };
        await transport.CreateRoomAsync(session, 3, default);
        var grant = await transport.MeetGrantAsync(Meet, Room, end, "candidate", "Sam", Origin, default);
        var json = JsonSerializer.SerializeToElement(grant);
        Assert.Equal("frevmeet", json.GetProperty("transport").GetString());
        Assert.Equal(43, json.GetProperty("ticket").GetString()!.Length);
        Assert.False(json.TryGetProperty("token", out _));
        Assert.DoesNotContain(Secret, json.ToString());
        Assert.Equal("candidate", fake.Request.GetProperty("participantId").GetString());
        Assert.Equal(Origin, fake.Request.GetProperty("origin").GetString());
        Assert.Equal(15, fake.Request.GetProperty("maxParticipants").GetInt32());
        await transport.MeetCommandAsync(Meet, Room, "list", default);
        await transport.MeetCommandAsync(Meet, Room, "remove", default, participantId: "panel-3");
        await transport.MeetCommandAsync(Meet, Room, "close", default);
        Assert.Equal(new[] { "open", "ticket", "list", "remove", "close" }, fake.Actions);
        await Assert.ThrowsAsync<InternalInterviewException>(() => transport.MeetGrantAsync(Meet, Room, end, "candidate", "Sam", "null", default));
        await Assert.ThrowsAsync<InternalInterviewException>(() => transport.MeetGrantAsync(Meet, Room, end.AddHours(-1), "candidate", "Sam", Origin, default));
        Assert.Equal(5, fake.Actions.Count);
        fake.OtherRoom = true;
        await Assert.ThrowsAsync<InternalInterviewException>(() => transport.MeetCommandAsync(Meet, Room, "close", default));
    }

    [Fact]
    public async Task Relay_expiry_is_terminal_on_test_join_but_other_failures_are_retryable()
    {
        var control = new Control { Status = HttpStatusCode.Gone };
        var transport = new InternalInterviewTransport(Config, control, TimeProvider.System);
        var end = DateTime.UtcNow.AddMinutes(15);
        Task<object> Join() => transport.MeetGrantAsync(Meet, Room, end, "guest-" + Room, "Sam", Origin, default, 12);
        var gone = await Assert.ThrowsAsync<InternalInterviewException>(Join);
        Assert.Equal(410, gone.StatusCode);
        control.Status = HttpStatusCode.BadGateway;
        var unavailable = await Assert.ThrowsAsync<InternalInterviewException>(Join);
        Assert.Equal(502, unavailable.StatusCode);
    }

    [Fact]
    public async Task Extend_requires_matching_deadline_and_room_and_never_reopens()
    {
        var control = new Control();
        var transport = new InternalInterviewTransport(Config, control, TimeProvider.System);
        var before = DateTime.UtcNow.AddMinutes(2);
        Task Extend() => transport.ExtendInterviewAsync(Meet, Room, before, before.AddMinutes(5));
        await Extend();
        Assert.Equal(before, control.Request.GetProperty("previousEndUtc").GetDateTime());
        control.OtherRoom = true;
        await Assert.ThrowsAsync<InternalInterviewException>(Extend);
        control.OtherRoom = false; control.WrongDeadline = true;
        await Assert.ThrowsAsync<InternalInterviewException>(Extend);
        control.Status = HttpStatusCode.BadRequest;
        Assert.Equal(409, (await Assert.ThrowsAsync<InternalInterviewException>(Extend)).StatusCode);
        Assert.All(control.Actions, action => Assert.Equal("extend", action));
    }

    sealed class Control : HttpMessageHandler, IHttpClientFactory
    {
        public readonly List<string> Actions = new();
        public JsonElement Request;
        public bool OtherRoom;
        public bool WrongDeadline;
        public HttpStatusCode Status = HttpStatusCode.OK;
        public HttpClient CreateClient(string name) => new(this, false);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.Equal(Meet.ControlUrl, request.RequestUri!.ToString());
            Assert.Equal(HttpMethod.Post, request.Method);
            Assert.Equal("Bearer", request.Headers.Authorization!.Scheme);
            Assert.Equal(WebEncoders.Base64UrlEncode(HMACSHA256.HashData(Encoding.UTF8.GetBytes(Secret), "devsetu-frevone-frevmeet-v1"u8)), request.Headers.Authorization.Parameter);
            Request = JsonSerializer.Deserialize<JsonElement>(await request.Content!.ReadAsStringAsync(ct));
            Assert.Equal(Room, Request.GetProperty("roomId").GetString());
            Actions.Add(Request.GetProperty("action").GetString()!);
            return new HttpResponseMessage(Status) { Content = new StringContent(JsonSerializer.Serialize(new {
                ok = true, roomId = OtherRoom ? "wrong" : Room, ticket = new string('x',43), participants = Array.Empty<object>(),
                endUtc = !WrongDeadline && Request.TryGetProperty("endUtc", out var end) ? end.GetString() : null })) };
        }
    }
}
