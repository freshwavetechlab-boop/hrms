using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class IntegrationHealthTests
{
    private const string Secret = "hidden-test-material-hidden-test-material";
    private static IConfiguration Config(string root, string? direct = null) =>
        new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?> {
            ["InternalInterviews:DevSetuTicketOrigin"] = "https://new.example:8443",
            ["InternalInterviews:Enabled"] = "true",
            ["InternalInterviews:FrevDeskRelayEnabled"] = "true",
            ["InternalInterviews:FrevMeetScope"] = "all",
            ["InternalInterviews:RelaySecret"] = Secret,
            ["InternalInterviews:SpeechEnabled"] = "true",
            ["InternalInterviews:SpeechBaseUrl"] = "https://speech.example/FrevSpeech",
            ["InternalInterviews:SpeechApiKey"] = Secret,
            ["InternalInterviews:RecordingDirectory"] = root,
            ["InternalInterviews:RelayHealthUrl"] = direct,
            ["LocalLlmRecovery:ApiKey"] = Secret,
            ["LocalLlmRecovery:ControlEndpointUrl"] = "https://example.invalid/path?token=" + Secret,
            ["Other:Secret"] = Secret
        }).Build();

    private sealed class Relay(bool down = false) : HttpMessageHandler, IHttpClientFactory
    {
        public ConcurrentBag<string> Routes { get; } = [];
        private int checking;
        public HttpClient CreateClient(string name) => new(this, disposeHandler: false);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var uri = request.RequestUri!;
            Routes.Add(uri.AbsolutePath);
            if (uri.Host == "new.example" && down)
                throw new HttpRequestException(HttpRequestError.NameResolutionError, "private failure " + Secret);
            if (request.Method == HttpMethod.Head) return new(HttpStatusCode.NotFound);
            if (request.Method == HttpMethod.Get)
            {
                Assert.Null(request.Headers.Authorization);
                return new(HttpStatusCode.OK) { Content = JsonContent.Create(new { ready = true, voices = new[] {"en"}, ok = true }) };
            }
            Assert.NotNull(request.Headers.Authorization);
            var body = await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
            if (uri.AbsolutePath.EndsWith("/ticket"))
            {
                Assert.Empty(body.EnumerateObject());
                return new(HttpStatusCode.BadRequest) { Content = JsonContent.Create(new { error = "invalid-ticket-request" }) };
            }
            Assert.Contains(body.GetProperty("action").GetString(), new[] { "list", "capture-check" });
            if (body.GetProperty("action").GetString() == "capture-check")
            {
                if (Interlocked.Exchange(ref checking, 1) == 1) return new(HttpStatusCode.TooManyRequests);
                try { await Task.Delay(20, ct); }
                finally { Interlocked.Exchange(ref checking, 0); }
            }
            var roomId = body.GetProperty("roomId").GetString();
            return new(HttpStatusCode.OK) { Content = JsonContent.Create(new {
                ok = true, roomId, participants = Array.Empty<string>(),
                capture = body.TryGetProperty("capture", out var capture) ? (JsonElement?)capture : null
            }) };
        }
    }

    private static Task<IntegrationReport> Check(IConfiguration config, Relay http, InternalInterviewOptions options)
    {
        var desk = options.SupportRelay!;
        var view = new FrevMeetSettingsView("123", false, true, desk.WebSocketUrl, desk.TicketEndpoint,
            options.MeetingRelay!, false, false, true, options.Paused);
        return new IntegrationHealth(config, http, new(config, null!), TimeProvider.System).ProbeAsync(view, options, null, default);
    }

    [Fact]
    public async Task Moving_trusted_gateway_changes_both_defaults_and_probes_without_room_or_ticket()
    {
        using var http = new Relay();
        var root = Directory.CreateTempSubdirectory();
        try
        {
            var config = Config(root.FullName);
            var options = InternalInterviewOptions.Read(config);
            Assert.Equal("wss://new.example:8443/devsetu/v1/frevmeet/ws", options.MeetingRelay!.WebSocketUrl);
            Assert.Equal("https://new.example:8443/devsetu/v1/voice-relay/ticket", options.SupportRelay!.TicketEndpoint);
            var report = await Check(config, http, options);
            foreach (var service in new[] { "gateway", "meet", "desk", "speech", "recording", "transcript" })
                Assert.Equal("active", report.Checks[service].State);
            Assert.Equal("unknown", report.Checks["origin"].State);
            Assert.Equal("unknown", report.Checks["meetWs"].State);
            Assert.DoesNotContain(Secret, JsonSerializer.Serialize(report));
            Assert.Contains("/FrevSpeech/health", http.Routes);
            Assert.Equal(3, http.Routes.Count(p => p.EndsWith("/control")));
            Assert.Empty(root.GetFiles());
        }
        finally { root.Delete(); }
    }

    [Fact]
    public void Pausing_assisted_interviews_preserves_human_and_test_rooms()
    {
        var options = InternalInterviewOptions.Read(Config(""));
        options.Paused = new(Assisted: true);
        Assert.NotNull(FrevMeet.Select(options));
        Assert.NotNull(FrevMeet.Select(options, new()));
        foreach (var mode in new[] { "AI", "Hybrid" })
            Assert.Throws<InternalInterviewException>(() => FrevMeet.Select(options, new() { Mode = mode, TranscriptionEnabled = true }));
    }

    [Fact]
    public async Task Gateway_failure_does_not_report_a_separately_verified_backend_as_down()
    {
        using var http = new Relay(true);
        var config = Config("", "https://direct.example/health");
        var report = await Check(config, http, InternalInterviewOptions.Read(config));
        foreach (var service in new[] { "gateway", "desk", "meet" }) Assert.Equal("error", report.Checks[service].State);
        Assert.Equal("active", report.Checks["origin"].State);
        Assert.Equal("active", report.Checks["speech"].State);
        Assert.DoesNotContain(Secret, JsonSerializer.Serialize(report));
    }

    [Fact]
    public async Task Paused_services_and_untrusted_routes_are_never_probed()
    {
        using var http = new Relay();
        var config = Config("", "https://name:secret@danger.example/health");
        var options = InternalInterviewOptions.Read(config);
        options.Paused = new(Ess: true, Admin: true, Speech: true);
        options.MeetingRelay = new("all", "wss://other.example/devsetu/v1/frevmeet/ws", "https://other.example/devsetu/v1/frevmeet/control");
        var report = await Check(config, http, options);
        Assert.Equal("error", report.Checks["meet"].State);
        Assert.Equal("error", report.Checks["origin"].State);
        Assert.Equal("off", report.Checks["desk"].State);
        Assert.Equal("off", report.Checks["speech"].State);
        Assert.Equal("/", Assert.Single(http.Routes));
        Assert.DoesNotContain("danger.example", JsonSerializer.Serialize(report));
    }
}
