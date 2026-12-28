using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Payroll.API.Models;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

// Interviews use LiveKit. Support can instead request per-call voice tickets.
public sealed partial class InternalInterviewTransport(IConfiguration configuration, IHttpClientFactory clients, TimeProvider time,
    LiveKitSettingsStore? settings = null)
{
    private InternalInterviewOptions Options => configuration.GetSection("InternalInterviews").Get<InternalInterviewOptions>() ?? new();
    private Task<InternalInterviewOptions> OptionsAsync(CancellationToken ct) =>
        settings?.RuntimeAsync(ct) ?? Task.FromResult(Options);

    internal async Task<InternalInterviewOptions> SupportOptionsAsync(CancellationToken ct)
    {
        var options = await OptionsAsync(ct);
        Require(!options.DrainMode, "Support calls are paused for maintenance.", 503);
        if (options.SupportRelay is { } relay)
        {
            relay.ValidateEndpoints(configuration);
            Require(options.LiveKitApiSecret?.Length >= 32, "Configure the FrevOne LiveKit secret for DevSetu voice tickets.", 503);
            return options;
        }
        Require(!string.IsNullOrWhiteSpace(options.LiveKitApiUrl), "Support calls require the configured LiveKit media service.", 503);
        ValidateConfiguration(options);
        return options;
    }

    internal Task<RelayGrant> RelayGrantAsync(InternalInterviewOptions options, string room, string participant,
        string origin, CancellationToken ct) =>
        options.SupportRelay!.IssueAsync(clients, options.LiveKitApiSecret, room, participant, origin, ct);

    internal Task<JsonElement> CreateSupportRoomAsync(string room, CancellationToken ct, InternalInterviewOptions? connection = null) =>
        RpcAsync("RoomService/CreateRoom", room, new { name = room, maxParticipants = 2, emptyTimeout = 90, departureTimeout = 10 }, false, ct, connection: connection);

    internal object SupportGrant(string room, bool admin, InternalInterviewOptions options, bool direct = false)
    {
        ValidateConfiguration(options);
        var token = CreateToken(options.LiveKitApiKey, options.LiveKitApiSecret, room, admin ? "support" : "employee",
            time.GetUtcNow(), TimeSpan.FromMinutes(1), false, supportCall: true, direct: direct);
        return new { url = options.LiveKitUrl, token };
    }
    public async Task<object> JoinAsync(InterviewAccess access, CancellationToken ct, string? origin = null)
    {
        RequireOpen(access.Context, access.Session, time.GetUtcNow().UtcDateTime);
        Require(access.Session.Status == "Live" && access.Session.ConsentAtUtc.HasValue, "Wait for the panel to start the consented session.", 409);
        Require(access.Session.MediaState == "Ready", "The media room is not ready. Check the visible media status and retry.", 409);
        Require(time.GetUtcNow().UtcDateTime < ScheduleUtc(access.Context.ScheduledEnd, access.Context.TimeZoneId), "The scheduled interview duration has ended.", 409);
        var identity = access.IsCandidate ? "candidate" : $"panel-{access.User!.Id}";
        var name = access.IsCandidate ? access.Context.CandidateName : access.User!.DisplayName;
        if (FrevMeet.Pinned(access.Session.ConfigurationJson) is { } meet)
            return await MeetGrantAsync(meet, access.Session.RoomId, access.Session.ScheduledEndUtc, identity, name, origin, ct);
        var options = await OptionsAsync(ct);
        ValidateConfiguration(options);
        var token = CreateToken(options.LiveKitApiKey, options.LiveKitApiSecret, access.Session.RoomId, identity,
            time.GetUtcNow(), TimeSpan.FromMinutes(2), false, participantName: name, interviewTools: true);
        return new { url = options.LiveKitUrl, token, identity, expiresInSeconds = 120, interviewTools = true };
    }

    public Task<JsonElement> CreateRoomAsync(InternalInterviewSession session, int panelCount, CancellationToken ct)
    {
        Require(session.Status == "Live" && session.ConsentAtUtc.HasValue, "Only a consented live interview may open a room.", 409);
        Require(session.ScheduledEndUtc > time.GetUtcNow().UtcDateTime, "The media room cannot start after its scheduled end.", 409);
        if (FrevMeet.Pinned(session.ConfigurationJson) is { } meet)
        {
            Require(!session.Configuration.RecordingEnabled, "FrevMeet relay recording is unavailable.", 409);
            return MeetCommandAsync(meet, session.RoomId, "open", ct, session.ScheduledEndUtc, 15);
        }
        // Keep the room through its permitted schedule so a five-minute network outage does not
        // expire it and tempt a second recording overwrite. The lifecycle worker closes it at end.
        var roomLifetime = Math.Clamp((int)Math.Ceiling((session.ScheduledEndUtc - time.GetUtcNow().UtcDateTime).TotalSeconds) + 120, 120, 16_320);
        var body = new Dictionary<string, object> { ["name"] = session.RoomId, ["empty_timeout"] = roomLifetime,
            ["departure_timeout"] = roomLifetime, ["max_participants"] = Math.Clamp(panelCount + 3 + InterviewGuestLobby.MaxGuests, 3, 30) };
        if (session.Configuration.RecordingEnabled)
        {
            Require(session.RecordingConsent, "Candidate recording consent is missing.", 403);
            Require(Path.IsPathFullyQualified(Options.RecordingDirectory), "Configure a private shared recording volume before enabling recording.", 503);
            var folder = Options.EgressRecordingDirectory;
            Require(folder.StartsWith('/') && !folder.Contains("..") && !folder.Contains('{') && !folder.Contains('}'), "Configure an absolute private Egress recording directory.", 503);
            body["egress"] = new { room = new { layout = "grid", preset = "H264_720P_30",
                file_outputs = new[] { new { file_type = "MP4", filepath = folder.TrimEnd('/') + "/" + session.RoomId + ".mp4", disable_manifest = true } } } };
        }
        return RpcAsync("RoomService/CreateRoom", session.RoomId, body, false, ct);
    }

    public Task<JsonElement> CloseRoomAsync(string room, CancellationToken ct, InternalInterviewOptions? connection = null) =>
        RpcAsync("RoomService/DeleteRoom", room, new { room }, false, ct, allowMissing: true, connection: connection);

    public Task<JsonElement> RecordingsAsync(string room, CancellationToken ct) =>
        RpcAsync("Egress/ListEgress", room, new { room_name = room }, true, ct);

    public Task<JsonElement> ParticipantsAsync(string room, CancellationToken ct) =>
        RpcAsync("RoomService/ListParticipants", room, new { room }, false, ct);

    public Task<JsonElement> RemoveParticipantAsync(string room, string identity, CancellationToken ct) =>
        RpcAsync("RoomService/RemoveParticipant", room, new { room, identity }, false, ct, allowMissing: true);

    private async Task<JsonElement> RpcAsync(string method, string room, object body, bool recording, CancellationToken ct,
        bool allowMissing = false, InternalInterviewOptions? connection = null)
    {
        var options = connection ?? await OptionsAsync(ct);
        ValidateConfiguration(options);
        Require(Uri.TryCreate(options.LiveKitApiUrl, UriKind.Absolute, out var endpoint) && endpoint.UserInfo == ""
            && endpoint.Scheme is "https" or "http", "Configure the standard media API endpoint in FrevMeet.", 503);
        // A leading slash in a relative URI would discard the reverse proxy's path prefix.
        var apiBase = endpoint!.GetLeftPart(UriPartial.Path).TrimEnd('/');
        using var request = new HttpRequestMessage(HttpMethod.Post, $"{apiBase}/twirp/livekit.{method}");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", CreateToken(options.LiveKitApiKey, options.LiveKitApiSecret,
            room, "hrms-service", time.GetUtcNow(), TimeSpan.FromMinutes(1), true, recording,
            method is "RoomService/ListParticipants" or "RoomService/RemoveParticipant"));
        request.Content = JsonContent.Create(body);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct); timeout.CancelAfter(TimeSpan.FromSeconds(15));
        try
        {
            using var response = await clients.CreateClient("InternalInterview").SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            var missing = allowMissing && response.StatusCode == System.Net.HttpStatusCode.NotFound;
            Require(response.IsSuccessStatusCode || missing, $"Self-hosted media service returned HTTP {(int)response.StatusCode}. Media work will retry; no successful recording is assumed.", 502);
            await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token);
            using var output = new MemoryStream(); var buffer = new byte[8192]; int read;
            while ((read = await stream.ReadAsync(buffer, timeout.Token)) > 0)
            { Require(output.Length + read <= 262144, "Media response exceeded its bounded size.", 502); output.Write(buffer, 0, read); }
            using var json = JsonDocument.Parse(output.ToArray());
            // A proxy's generic 404 is not evidence that a private room was removed.
            if (missing) Require(json.RootElement.ValueKind == JsonValueKind.Object
                && json.RootElement.TryGetProperty("code", out var code) && code.GetString() == "not_found", "The media service did not confirm that the room is absent; closure will retry.", 502);
            return json.RootElement.Clone();
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { throw new InternalInterviewException(504, "Self-hosted media service timed out; the server will retry pending room work."); }
        catch (HttpRequestException) { throw new InternalInterviewException(502, "Self-hosted media service is unreachable. Pending room work will retry."); }
        catch (JsonException) { throw new InternalInterviewException(502, "Self-hosted media service returned invalid JSON."); }
    }

    private static void ValidateConfiguration(InternalInterviewOptions options)
    {
        Require(Uri.TryCreate(options.LiveKitUrl, UriKind.Absolute, out var url) && url.UserInfo == ""
            && (url.Scheme == "wss" || (url.Scheme == "ws" && url.IsLoopback)), "Configure a secure WebSocket URL for standard media in FrevMeet.", 503);
        Require(!string.IsNullOrWhiteSpace(options.LiveKitApiKey) && options.LiveKitApiSecret.Length >= 32, "Media signing credentials are not configured.", 503);
    }

    internal async Task<InternalInterviewOptions> EnsureMeetingRoomAsync(string room, DateTime end, CancellationToken ct)
    {
        var options = await OptionsAsync(ct);
        var seconds = (int)Math.Ceiling((end - time.GetUtcNow().UtcDateTime).TotalSeconds);
        Require(seconds > 0 && seconds <= 15_000, "This meeting is outside its scheduled window.", 409);
        // CreateRoom is idempotent. Re-establish the same bounded room after a media server restart.
        var response = await RpcAsync("RoomService/CreateRoom", room, new { name = room, max_participants = 12,
            empty_timeout = seconds + 30, departure_timeout = seconds + 30 }, false, ct, connection: options);
        Require(response.ValueKind == JsonValueKind.Object && response.TryGetProperty("name", out var name)
            && name.GetString() == room, "The media server did not confirm the requested FrevMeet room.", 502);
        return options;
    }

    internal object MeetingGrant(InternalInterviewOptions options, string room, DateTime end, string displayName)
        => GuestGrant(options, room, end, displayName, "guest-" + Guid.NewGuid().ToString("N"));

    internal async Task<object> InterviewGuestGrantAsync(string room, DateTime end, string identity, string displayName, CancellationToken ct)
    {
        Require(InterviewGuestLobby.IsGuest(identity), "Invalid guest identity.", 403);
        var options = await OptionsAsync(ct);
        ValidateConfiguration(options);
        return GuestGrant(options, room, end, displayName + " (Guest)", identity);
    }

    private object GuestGrant(InternalInterviewOptions options, string room, DateTime end, string displayName, string identity)
    {
        var now = time.GetUtcNow();
        var ttl = Math.Min(120, (int)Math.Floor((end - now.UtcDateTime).TotalSeconds));
        Require(ttl > 0, "This meeting has ended.", 410);
        // A forwarded meeting link is shared. The LiveKit identity belongs to this connection alone.
        var token = CreateToken(options.LiveKitApiKey, options.LiveKitApiSecret, room, identity,
            now, TimeSpan.FromSeconds(ttl), false, participantName: displayName);
        return new { url = options.LiveKitUrl, token, identity, expiresInSeconds = ttl };
    }

    internal static string CreateToken(string key, string secret, string room, string identity, DateTimeOffset now, TimeSpan lifetime, bool service, bool recording = false, bool manageParticipants = false, bool supportCall = false, bool direct = false, string? participantName = null, bool interviewTools = false)
    {
        Require(Guid.TryParseExact(room, "N", out _), "Invalid interview room.");
        Require(lifetime > TimeSpan.Zero && lifetime <= TimeSpan.FromMinutes(2), "Invalid room token lifetime.");
        // Only the authorized interview join path opts into presentation and in-room messages.
        var interactive = interviewTools && !supportCall && !service;
        var video = service
            ? new Dictionary<string, object> { ["room"] = room, [recording ? "roomRecord" : manageParticipants ? "roomAdmin" : "roomCreate"] = true }
            : new Dictionary<string, object> { ["room"] = room, ["roomJoin"] = true, ["canPublish"] = true,
                ["canSubscribe"] = true, ["canPublishData"] = interactive, ["canUpdateOwnMetadata"] = false,
                ["canPublishSources"] = supportCall
                    ? direct ? new[] { "microphone", "screen_share", "camera" } : new[] { "microphone", "screen_share" }
                    : interactive ? new[] { "camera", "microphone", "screen_share", "screen_share_audio" }
                    : new[] { "camera", "microphone" } };
        var payload = new Dictionary<string, object> { ["iss"] = key, ["sub"] = identity, ["nbf"] = now.AddSeconds(-5).ToUnixTimeSeconds(), ["exp"] = now.Add(lifetime).ToUnixTimeSeconds(), ["video"] = video };
        if (participantName is not null) payload["name"] = participantName;
        static string Encode(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        var unsigned = Encode(Encoding.UTF8.GetBytes("{\"alg\":\"HS256\",\"typ\":\"JWT\"}")) + "." + Encode(JsonSerializer.SerializeToUtf8Bytes(payload));
        return unsigned + "." + Encode(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(unsigned)));
    }
}
