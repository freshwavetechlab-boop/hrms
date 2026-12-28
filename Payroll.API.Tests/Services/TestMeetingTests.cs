using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class TestMeetingTests
{
    private sealed class WithBody : IHttpRequestBodyDetectionFeature
    {
        public bool CanHaveBody => true;
    }

    [Fact]
    public async Task Public_meeting_routes_reject_missing_tickets_and_admin_lookup_needs_sign_in_before_database_access()
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Configuration.AddInMemoryCollection(Config().AsEnumerable());
        builder.Configuration["InternalInterviews:Enabled"] = "true";
        builder.Services.AddSingleton<IDataProtectionProvider>(new EphemeralDataProtectionProvider());
        builder.Services.AddSingleton(TimeProvider.System);
        builder.Services.AddSingleton<InternalInterviewLinks>();
        builder.Services.AddSingleton<MeetingLinks>();
        builder.Services.AddSingleton<InternalInterviewRepository>();
        builder.Services.AddSingleton(new InternalInterviewMediaStore(builder.Configuration, null!));
        builder.Services.AddSingleton(new InternalInterviewTransport(builder.Configuration, new Media(), TimeProvider.System));
        await using var app = builder.Build();
        var admin = app.MapGroup("/admin").AddEndpointFilter<InternalInterviewFilter>();
        var guest = app.MapGroup("/guest").AddEndpointFilter<InternalInterviewFilter>();
        TestMeetingEndpoints.Map(admin, guest, builder.Configuration);
        InterviewGuestEndpoints.Map(admin, guest);
        var endpoints = ((IEndpointRouteBuilder)app).DataSources.SelectMany(s => s.Endpoints).OfType<RouteEndpoint>().ToList();
        Assert.Equal(9, endpoints.Count);
        Assert.DoesNotContain(endpoints, e => e.RoutePattern.RawText!.StartsWith("/guest/") && e.RoutePattern.RawText.EndsWith("/end"));
        foreach (var suffix in new[] { "/end", "/connected" })
        {
            var endpoint = endpoints.Single(e => e.RoutePattern.RawText!.EndsWith(suffix, StringComparison.Ordinal));
            var context = new DefaultHttpContext { RequestServices = app.Services };
            context.Request.Method = "POST";
            context.Request.RouteValues["id"] = "12";
            if (suffix == "/end") context.Request.Headers["X-Interview-Token"] = "guest-only";
            await endpoint.RequestDelegate!(context);
            Assert.Equal(401, context.Response.StatusCode);
        }
        foreach (var suffix in new[] { "/guests", "/guest-lobby" })
        {
            var endpoint = endpoints.Single(e => e.RoutePattern.RawText!.EndsWith(suffix, StringComparison.Ordinal));
            var context = new DefaultHttpContext { RequestServices = app.Services };
            context.Request.Method = "POST";
            context.Request.RouteValues["id"] = "12";
            context.Features.Set<IHttpRequestBodyDetectionFeature>(new WithBody());
            context.Request.ContentType = "application/json";
            context.Request.Body = new MemoryStream(JsonSerializer.SerializeToUtf8Bytes(new { action = "status" }));
            await endpoint.RequestDelegate!(context);
            Assert.Equal(401, context.Response.StatusCode);
            Assert.Equal("no-store", context.Response.Headers.CacheControl.ToString());
        }
        foreach (var endpoint in endpoints.Where(e => e.Metadata.GetMetadata<IHttpMethodMetadata>()!.HttpMethods.Contains("GET")))
        {
            var context = new DefaultHttpContext { RequestServices = app.Services };
            context.Request.Method = "GET";
            context.Request.QueryString = new QueryString("?clientId=11&employeeCode=TEST");
            context.Request.RouteValues["id"] = "12";
            await endpoint.RequestDelegate!(context);
            Assert.Equal(401, context.Response.StatusCode);
            Assert.Equal("no-store", context.Response.Headers.CacheControl.ToString());
        }
    }

    private static IConfiguration Config() => new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>
    {
        ["InternalInterviews:PublicPortalBaseUrl"] = "https://portal.example.org",
        ["InternalInterviews:LiveKitUrl"] = "wss://media.example.org/LiveKit",
        ["InternalInterviews:LiveKitApiUrl"] = "https://media.example.org/LiveKit/",
        ["InternalInterviews:LiveKitApiKey"] = "test",
        ["InternalInterviews:LiveKitApiSecret"] = "synthetic-example-secret-not-for-deployment"
    }).Build();

    [Fact]
    public void FrevMeet_reconnect_keeps_one_seat_per_browser_and_never_crosses_rooms_or_invites()
    {
        var provider = new EphemeralDataProtectionProvider();
        var links = new MeetingLinks(provider, new InternalInterviewLinks(provider, Config(), TimeProvider.System), TimeProvider.System);
        var room = new MeetingRow { RoomId = "first-room", LinkVersion = "v1" };
        var first = links.Seat(room, null);
        Assert.NotEqual(first.Identity, links.Seat(room, null).Identity);
        Assert.Equal(first, links.Seat(room, first.Receipt));
        Assert.Throws<InternalInterviewException>(() => links.Seat(room, first.Identity));
        room.RoomId = "second-room";
        Assert.Throws<InternalInterviewException>(() => links.Seat(room, first.Receipt));
        room.RoomId = "first-room";
        room.LinkVersion = "v2";
        Assert.Throws<InternalInterviewException>(() => links.Seat(room, first.Receipt));
    }

    [Fact]
    public void Parallel_meetings_have_unique_links_with_no_candidate_or_cross_room_access()
    {
        var provider = new EphemeralDataProtectionProvider();
        var interviews = new InternalInterviewLinks(provider, Config(), TimeProvider.System);
        var links = new MeetingLinks(provider, interviews, TimeProvider.System);
        var origin = links.BaseUrl("https://portal.example.org");
        Assert.Throws<InternalInterviewException>(() => links.BaseUrl("https://other.example.org"));
        var end = DateTime.UtcNow.AddMinutes(60);
        var a = new MeetingRow { Id = 1, Title = "A <test>", EndUtc = end, LinkVersion = Guid.NewGuid().ToString("N") };
        var b = new MeetingRow { Id = 2, Title = "B", EndUtc = end, LinkVersion = Guid.NewGuid().ToString("N") };
        var first = links.Create(origin, a);
        var second = links.Create(origin, b);
        Assert.NotEqual(first, second);
        Assert.StartsWith("https://portal.example.org/meeting/1#access=", first);
        var token = first.Split('=')[1];
        Assert.Equal(a.LinkVersion, links.Read(1, token).Version);
        Assert.Equal(b.LinkVersion, links.Read(2, second.Split('=')[1]).Version);
        Assert.Throws<InternalInterviewException>(() => links.Read(2, token));
        Assert.Throws<InternalInterviewException>(() => links.Read(1, "broken"));
        Assert.Throws<InternalInterviewException>(() => interviews.Read(token));
        Assert.Throws<InternalInterviewException>(() => links.Read(1, interviews.Create(new InternalInterviewSession
            { InterviewId = 1, LinkVersion = a.LinkVersion, LinkExpiresAtUtc = end }).Url.Split('=')[1]));
        Assert.Contains("A &lt;test&gt;", TestMeetingEndpoints.EmailBody(a, first));
        a.EndUtc = DateTime.UtcNow.AddSeconds(-3);
        Assert.Throws<InternalInterviewException>(() => links.Read(1, links.Create(origin, a).Split('=')[1]));
    }

    [Fact]
    public void Meeting_requires_both_permissions_and_the_assigned_client()
    {
        var user = new AuthUser { Id = 3, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [11],
            Permissions = ["recruitment.interview.schedule"] };
        Assert.False(InternalInterviewRepository.CanScheduleMeeting(user,11));
        user.Permissions.Add("employees.view");
        Assert.True(InternalInterviewRepository.CanScheduleMeeting(user,11));
        Assert.True(InternalInterviewRepository.CanHostMeeting(user,11,3));
        Assert.False(InternalInterviewRepository.CanHostMeeting(user,11,4));
        Assert.False(InternalInterviewRepository.CanHostMeeting(user,12,3));
        user.Roles.Add("super_admin");
        Assert.False(InternalInterviewRepository.CanHostMeeting(user,11,4));
        var lobby = new InterviewGuestLobby([]);
        lobby.Apply(new("room-host-granted", "panel-4", "panel-3"), DateTime.UtcNow);
        Assert.True(InternalInterviewRepository.CanHostMeeting(user,11,4,lobby));
        Assert.False(InternalInterviewRepository.CanHostMeeting(user,12,4,lobby));
        lobby.Apply(new("room-host-revoked", "panel-4", "panel-3"), DateTime.UtcNow);
        Assert.False(InternalInterviewRepository.CanHostMeeting(user,11,4,lobby));
        Assert.False(InternalInterviewRepository.CanHostMeeting(user,12,4));
        Assert.False(InternalInterviewRepository.CanScheduleMeeting(user,12));
        user.ClientId = 12;
        Assert.False(InternalInterviewRepository.CanScheduleMeeting(user,11));
        user.ClientId = null;
        user.IsActive = false;
        Assert.False(InternalInterviewRepository.CanScheduleMeeting(user,11));
        Assert.False(InternalInterviewRepository.CanHostMeeting(user,11,3));
    }

    [Fact]
    public void Only_two_continuously_empty_minutes_after_real_attendance_end_a_test_meeting()
    {
        const string original = """{"frevMeet":{"Scope":"test"}}""";
        var empty = JsonSerializer.SerializeToElement(new { participants = Array.Empty<object>() });
        var present = JsonSerializer.SerializeToElement(new { participants = new[] { new { identity = "guest" } } });
        var start = DateTime.UtcNow;
        TestMeetingPresence Check(string config, JsonElement roster, int elapsed, bool interrupted = false) =>
            TestMeetingPresence.Observe(config, roster, start.AddSeconds(elapsed), interrupted);
        Assert.Equal(new TestMeetingPresence(false, original), Check(original, empty, 600));
        var occupied = Check(original, present, 0);
        var waiting = Check(occupied.Configuration, empty, 15);
        Assert.False(waiting.Close);
        Assert.False(Check(waiting.Configuration, empty, 134).Close);
        Assert.True(Check(waiting.Configuration, empty, 135).Close);
        var returned = Check(waiting.Configuration, present, 134);
        Assert.False(returned.Close);
        Assert.False(Check(returned.Configuration, empty, 200).Close);
        Assert.Equal(occupied, returned);
        Assert.Contains("frevMeet", returned.Configuration);
        Assert.False(Check(waiting.Configuration, empty, 150, true).Close);
        Assert.Throws<InternalInterviewException>(() => Check(waiting.Configuration, JsonSerializer.SerializeToElement(new { }), 150));
        var autonomous = JsonSerializer.SerializeToElement(new { participants = Array.Empty<object>(), idleTimeoutSeconds = 120 });
        Assert.False(Check(waiting.Configuration, autonomous, 150).Close);
        var closed = JsonSerializer.SerializeToElement(new { participants = Array.Empty<object>(), closed = true, idleTimeoutSeconds = 120 });
        Assert.True(Check(original, closed, 2).Close);
    }

    [Fact]
    public void Meeting_windows_are_bounded_and_titles_cannot_inject_email_headers()
    {
        var now = new DateTime(2026,12,26,10,0,0,DateTimeKind.Utc);
        var first = TestMeetingEndpoints.Schedule(now, 60, now);
        Assert.Equal(first, TestMeetingEndpoints.Schedule(null, 60, now));
        Assert.Equal(now.AddHours(1), first.EndUtc);
        Assert.Throws<InternalInterviewException>(() => TestMeetingEndpoints.Schedule(now.AddHours(3), 60, now));
        Assert.Throws<InternalInterviewException>(() => TestMeetingEndpoints.Schedule(now.AddMinutes(-30), 60, now));
        Assert.Throws<InternalInterviewException>(() => TestMeetingEndpoints.Schedule(now, 0, now));
        Assert.Throws<InternalInterviewException>(() => TestMeetingEndpoints.Label("Hi\r\nCc: other", 70));
    }

    [Fact]
    public async Task Interview_guest_keeps_only_the_admitted_seat_and_no_media_management_grants()
    {
        var transport = new InternalInterviewTransport(Config(), new Media(), TimeProvider.System);
        var room = Guid.NewGuid().ToString("N");
        var seat = "guest-" + Guid.NewGuid().ToString("N");
        var end = DateTime.UtcNow.AddMinutes(10);
        await Assert.ThrowsAsync<InternalInterviewException>(() => transport.InterviewGuestGrantAsync(room, end, "candidate", "Sam", default));
        var grant = JsonSerializer.SerializeToElement(await transport.InterviewGuestGrantAsync(room, end, seat, "Sam", default));
        Assert.InRange(grant.GetProperty("expiresInSeconds").GetInt32(), 1, 120);
        using var claims = JsonDocument.Parse(WebEncoders.Base64UrlDecode(grant.GetProperty("token").GetString()!.Split('.')[1]));
        Assert.Equal(seat, claims.RootElement.GetProperty("sub").GetString());
        Assert.Equal("Sam (Guest)", claims.RootElement.GetProperty("name").GetString());
        var video = claims.RootElement.GetProperty("video");
        Assert.Equal(room, video.GetProperty("room").GetString());
        Assert.True(video.GetProperty("roomJoin").GetBoolean());
        Assert.False(video.GetProperty("canPublishData").GetBoolean());
        Assert.False(video.TryGetProperty("roomAdmin", out _));
        Assert.False(video.TryGetProperty("roomRecord", out _));
    }

    [Fact]
    public async Task Parallel_guests_and_rejoins_use_independent_room_only_grants()
    {
        var transport = new InternalInterviewTransport(Config(), new Media(), TimeProvider.System);
        var end = DateTime.UtcNow.AddSeconds(55);
        var rooms = new[] { Guid.NewGuid().ToString("N"), Guid.NewGuid().ToString("N") };
        var ids = await Task.WhenAll(rooms.Select(async room =>
        {
            var settings = await transport.EnsureMeetingRoomAsync(room, end, default);
            return Enumerable.Range(0, 3).Select(attempt =>
            {
                var grant = JsonSerializer.SerializeToElement(transport.MeetingGrant(settings, room, end, "Sam"));
                var jwt = grant.GetProperty("token").GetString()!;
                using var doc = JsonDocument.Parse(WebEncoders.Base64UrlDecode(jwt.Split('.')[1]));
                var body = doc.RootElement;
                Assert.Equal("Sam", body.GetProperty("name").GetString());
                var video = body.GetProperty("video");
                Assert.Equal(room, video.GetProperty("room").GetString());
                Assert.True(video.GetProperty("roomJoin").GetBoolean());
                Assert.False(video.TryGetProperty("roomAdmin", out _));
                Assert.False(video.TryGetProperty("roomRecord", out _));
                Assert.InRange(grant.GetProperty("expiresInSeconds").GetInt32(), 1, 55);
                return body.GetProperty("sub").GetString();
            }).ToArray();
        }));
        Assert.Equal(6, ids.SelectMany(x => x).Distinct().Count());
        await Assert.ThrowsAsync<InternalInterviewException>(() => transport.EnsureMeetingRoomAsync(rooms[0], DateTime.UtcNow.AddSeconds(-1), default));
        var wrong = new InternalInterviewTransport(Config(), new Media(true), TimeProvider.System);
        await Assert.ThrowsAsync<InternalInterviewException>(() => wrong.EnsureMeetingRoomAsync(rooms[0], end, default));
    }

    private sealed class Media(bool wrong = false) : HttpMessageHandler, IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => new(this, false);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.Equal("https://media.example.org/LiveKit/twirp/livekit.RoomService/CreateRoom", request.RequestUri?.AbsoluteUri);
            using var doc = JsonDocument.Parse(await request.Content!.ReadAsStringAsync(ct));
            var body = doc.RootElement;
            Assert.Equal(12, body.GetProperty("max_participants").GetInt32());
            Assert.False(body.TryGetProperty("egress", out _));
            Assert.Equal(body.GetProperty("empty_timeout").GetInt32(), body.GetProperty("departure_timeout").GetInt32());
            var name = wrong ? "wrong" : body.GetProperty("name").GetString();
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(JsonSerializer.Serialize(new { name })) };
        }
    }
}
