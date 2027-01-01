using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class InternalInterviewTransportTests
{
    private static readonly FrevMeet Meet = new("all");
    private static readonly string Room = Guid.NewGuid().ToString("N");
    private static readonly string Key = Room + ".mp4";
    private static readonly MeetingCapture Both = new(1, true, true, "hi");
    private static readonly byte[] Clip = "mock MP4 bytes"u8.ToArray();
    private static readonly MeetingRecording FileInfo = new(Clip.Length, Convert.ToHexString(SHA256.HashData(Clip)),
        DateTimeOffset.UtcNow.AddMinutes(-1), DateTimeOffset.UtcNow);

    private static IConfiguration Config(string? folder = null) => new ConfigurationBuilder().AddInMemoryCollection(
        new Dictionary<string, string?> { ["InternalInterviews:RelaySecret"] = new string('x', 48),
            ["InternalInterviews:FrevMeetScope"] = "all", ["InternalInterviews:RecordingDirectory"] = folder }).Build();

    private static InternalInterviewSession Session() => new()
    {
        Status = "Live", RoomId = Room, ScheduledEndUtc = DateTime.UtcNow.AddMinutes(12),
        ConsentAtUtc = DateTime.UtcNow, RecordingConsent = true, TranscriptionConsent = true,
        ConfigurationJson = FrevMeet.Pin("""{"recordingEnabled":true,"roomTranscriptEnabled":true,"transcriptionEnabled":true,"language":"hi"}""", Meet)
    };

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task No_capture_or_room_without_required_consent(bool recording, bool transcript)
    {
        var session = Session();
        session.RecordingConsent = recording;
        session.TranscriptionConsent = transcript;
        using var http = new Relay();
        var transport = new InternalInterviewTransport(Config(), http, TimeProvider.System);
        Assert.Equal(403, (await Assert.ThrowsAsync<InternalInterviewException>(() => transport.CreateRoomAsync(session, 1, default))).StatusCode);
        Assert.Empty(http.Actions);
    }

    [Fact]
    public async Task Preflight_open_and_rejoin_require_exact_capture_confirmation()
    {
        using var http = new Relay();
        var config = Config();
        var transport = new InternalInterviewTransport(config, http, TimeProvider.System);
        var session = Session();
        await transport.CheckCaptureAsync(Both);
        await transport.CreateRoomAsync(session, 2, default);
        Task<object> Join() => transport.MeetGrantAsync(Meet, Room, session.ScheduledEndUtc, "candidate", "Alex",
            "https://portal.invalid", default, capture: Both);
        var grant = JsonSerializer.SerializeToElement(await Join());
        Assert.False(grant.TryGetProperty("capture", out _));
        Assert.Equal(new[] { "capture-check", "open", "ticket" }, http.Actions);
        Assert.Equal(Both, Assert.Single(http.Checks));
        http.OmitCapture = true;
        await Assert.ThrowsAsync<InternalInterviewException>(() => transport.CheckCaptureAsync(Both));
        Assert.Equal(2, http.Checks.Count);
        await Assert.ThrowsAsync<InternalInterviewException>(() => transport.CreateRoomAsync(session, 1, default));
        await Assert.ThrowsAsync<InternalInterviewException>(Join);
        http.OmitCapture = false;
        http.WrongRoom = true;
        await Assert.ThrowsAsync<InternalInterviewException>(() => transport.CapturePageAsync(Meet, Room, Both, 0, 1024, default));
        http.WrongRoom = false;
        http.Status = HttpStatusCode.NotFound;
        await Assert.ThrowsAsync<InternalInterviewException>(() => transport.MeetCommandAsync(Meet, Room, "close", default));
    }

    [Fact]
    public async Task Recording_only_relay_reports_an_explicit_choice_and_does_not_silently_downgrade()
    {
        using var http = new Relay();
        var transport = new InternalInterviewTransport(Config(), http, TimeProvider.System);
        http.CheckReplies.Enqueue(HttpStatusCode.ServiceUnavailable);
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() => transport.CheckCaptureAsync(Both));
        Assert.Equal(503, error.StatusCode);
        Assert.Contains("Turn off Room transcript", error.Message);
        var video = Both with { Transcript = false };
        Assert.Equal(new[] { Both, video }, http.Checks);
        await transport.CheckCaptureAsync(video);
        Assert.Equal(new[] { Both, video, video }, http.Checks);
        Assert.All(http.Actions, action => Assert.Equal("capture-check", action));
    }

    [Fact]
    public async Task Busy_preflight_retries_once_with_the_same_policy_but_open_is_never_retried()
    {
        using var http = new Relay();
        var transport = new InternalInterviewTransport(Config(), http, TimeProvider.System);
        http.CheckReplies.Enqueue(HttpStatusCode.TooManyRequests);
        await transport.CheckCaptureAsync(Both);
        Assert.Equal(new[] { Both, Both }, http.Checks);
        http.Status = HttpStatusCode.TooManyRequests;
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() => transport.CreateRoomAsync(Session(), 1, default));
        Assert.Equal(429, error.StatusCode);
        Assert.Equal(new[] { "capture-check", "capture-check", "open" }, http.Actions);
    }

    [Theory]
    [InlineData(400, "relay version", 1)]
    [InlineData(401, "denied access", 1)]
    [InlineData(429, "busy", 2)]
    [InlineData(503, "Check recording and FrevSpeech", 2)]
    [InlineData(507, "insufficient storage", 1)]
    public async Task Relay_errors_report_only_verified_features(int code, string detail, int count)
    {
        using var http = new Relay { Status = (HttpStatusCode)code };
        var transport = new InternalInterviewTransport(Config(), http, TimeProvider.System);
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() => transport.CheckCaptureAsync(Both));
        Assert.Contains(detail, error.Message);
        Assert.DoesNotContain("Recording is available", error.Message);
        Assert.Equal(count, http.Checks.Count);
        Assert.All(http.Actions, action => Assert.Equal("capture-check", action));
    }

    [Theory]
    [InlineData(true, "recording is unavailable")]
    [InlineData(false, "Room transcript is unavailable")]
    public async Task Single_feature_unavailable_is_identified_without_activating_the_other(bool recording, string detail)
    {
        using var http = new Relay { Status = HttpStatusCode.ServiceUnavailable };
        var transport = new InternalInterviewTransport(Config(), http, TimeProvider.System);
        var policy = new MeetingCapture(1, recording, !recording, "en");
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() => transport.CheckCaptureAsync(policy));
        Assert.Contains(detail, error.Message);
        Assert.Equal(policy, Assert.Single(http.Checks));
    }

    [Fact]
    public void Transcript_pages_are_bounded_contiguous_and_cannot_enable_another_feature()
    {
        var segment = new MeetingSegment(2, "panel-5", 3500, "Synthetic transcript");
        var onlyText = Both with { Recording = false };
        MeetingCapturePage Page(MeetingSegment row, MeetingRecording? video = null) =>
            MeetingCapturePage.Parse(JsonSerializer.SerializeToElement(new { state = "ready", transcript = new[] { row },
                more = false, recording = video }), onlyText, 1, 1024);
        Assert.Equal(segment, Assert.Single(Page(segment).Transcript!));
        Assert.Throws<InternalInterviewException>(() => MeetingCapturePage.Parse(
            JsonSerializer.SerializeToElement(new { state = "ready", more = false }), Both, 0, 1024));
        Assert.Throws<InternalInterviewException>(() => Page(segment with { Seq = 1 }));
        Assert.Throws<InternalInterviewException>(() => Page(segment with { Seq = 3 }));
        Assert.Throws<InternalInterviewException>(() => Page(segment with { ParticipantId = "server" }));
        Assert.Throws<InternalInterviewException>(() => Page(segment with { Text = new string('a', 4001) }));
        Assert.Throws<InternalInterviewException>(() => Page(segment, FileInfo));
        Assert.Throws<InternalInterviewException>(() => Page(segment with { OffsetMs = -1 }));
    }

    [Fact]
    public async Task Private_download_checks_length_hash_type_and_never_replaces_a_finalized_file()
    {
        var dir = Directory.CreateTempSubdirectory("frevmeet-capture-");
        try
        {
            var config = Config(dir.FullName);
            var store = new InternalInterviewMediaStore(config, null!);
            store.CheckWritable();
            using var http = new Relay();
            var transport = new InternalInterviewTransport(config, http, TimeProvider.System);
            Task Fetch() => transport.FetchRecordingAsync(Meet, Room, FileInfo, store, default);
            http.Mime = "text/html";
            await Assert.ThrowsAsync<InternalInterviewException>(Fetch);
            http.Mime = "video/mp4";
            await Assert.ThrowsAsync<InternalInterviewException>(() => store.ImportAsync(Key, new MemoryStream(Clip[..^1]), FileInfo, default));
            await Assert.ThrowsAsync<InternalInterviewException>(() => store.ImportAsync(Key, new MemoryStream(Clip), FileInfo with { SizeBytes = 1 }, default));
            await Assert.ThrowsAsync<InternalInterviewException>(() => store.ImportAsync("../" + Key, new MemoryStream(Clip), FileInfo, default));
            Assert.Empty(dir.GetFiles());
            await Fetch();
            await Fetch();
            await Assert.ThrowsAsync<InternalInterviewException>(() => store.ImportAsync(Key, new MemoryStream(Clip),
                FileInfo with { Sha256 = new string('0', 64) }, default));
            Assert.Equal(Clip, await File.ReadAllBytesAsync(Assert.Single(dir.GetFiles()).FullName));
        }
        finally { dir.Delete(true); }
    }

    [Fact]
    public void Existing_signing_secret_remains_usable_during_rename()
    {
        var config = Config();
        config["InternalInterviews:LiveKitApiSecret"] = new string('a', 48);
        Assert.Equal(new string('x', 48), InternalInterviewOptions.Read(config).RelaySecret);
        config["InternalInterviews:RelaySecret"] = "";
        Assert.Equal(new string('a', 48), InternalInterviewOptions.Read(config).RelaySecret);
    }

    private sealed class Relay : HttpMessageHandler, IHttpClientFactory
    {
        internal string Mime = "video/mp4";
        internal bool OmitCapture, WrongRoom;
        internal HttpStatusCode Status = HttpStatusCode.OK;
        internal Queue<HttpStatusCode> CheckReplies = new();
        internal List<MeetingCapture> Checks = [];
        internal List<string> Actions = [];
        public HttpClient CreateClient(string name) => new(this, false);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Assert.Equal(Meet.ControlUrl, request.RequestUri!.AbsoluteUri);
            Assert.Equal("Bearer", request.Headers.Authorization!.Scheme);
            var body = await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
            var action = body.GetProperty("action").GetString()!;
            Actions.Add(action);
            var roomId = body.GetProperty("roomId").GetString();
            if (action != "capture-check") Assert.Equal(Room, roomId);
            if (action == "capture-download")
            {
                var content = new ByteArrayContent(Clip);
                content.Headers.ContentType = new(Mime);
                return new HttpResponseMessage(Status) { Content = content };
            }
            var requested = Both;
            var status = Status;
            if (action == "capture-check")
            {
                Assert.True(Guid.TryParseExact(roomId, "N", out _));
                Assert.NotEqual(Room, roomId);
                requested = body.GetProperty("capture").Deserialize<MeetingCapture>(InternalInterviewSession.Json)!;
                Checks.Add(requested);
                if (CheckReplies.TryDequeue(out var reply)) status = reply;
            }
            if (action is "open" or "ticket")
                Assert.Equal(Both, body.GetProperty("capture").Deserialize<MeetingCapture>(InternalInterviewSession.Json));
            return new HttpResponseMessage(status) { Content = JsonContent.Create(new {
                ok = true, roomId = WrongRoom ? "wrong" : roomId, capture = OmitCapture ? null : requested,
                ticket = new string('q', 43), state = "processing"
            }) };
        }
    }
}
