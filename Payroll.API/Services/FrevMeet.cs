using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.WebUtilities;
using Payroll.API.Models;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

// Saved independently of the FrevDesk transport. Only the server writes room snapshots.
public sealed record FrevMeet(string Scope = "off",
    string WebSocketUrl = "wss://tserver2.eeslindia.org/devsetu/v1/frevmeet/ws",
    string ControlUrl = "https://tserver2.eeslindia.org/devsetu/v1/frevmeet/control")
{
    internal const string Name = "frevmeet";
    internal static FrevMeet Defaults(IConfiguration config, string scope = "off")
    {
        var paths = DevSetuRelay.Defaults(config, meeting: true);
        return new(scope, paths.WebSocketUrl, paths.TicketEndpoint);
    }
    internal void Validate(IConfiguration config, string secret)
    {
        Require(Scope is "off" or "test" or "all", "Select a FrevMeet rollout.");
        new DevSetuRelay(WebSocketUrl, ControlUrl).ValidateEndpoints(config);
        foreach (var address in new[] { WebSocketUrl, ControlUrl })
        {
            var uri = new Uri(address);
            Require(address.Length <= 2048 && uri.Query == "" && uri.Fragment == "" && !address.Any(char.IsWhiteSpace)
                && uri.AbsolutePath.StartsWith("/devsetu/v1/frevmeet/", StringComparison.Ordinal)
                && uri.AbsolutePath.Length > "/devsetu/v1/frevmeet/".Length && !uri.AbsolutePath.Contains('%')
                && !address.Contains('\\'), "Use a dedicated FrevMeet path under /devsetu/v1/frevmeet/.");
        }
        Require(new Uri(WebSocketUrl).AbsolutePath != new Uri(ControlUrl).AbsolutePath, "Specify separate media and control paths.");
        Require(Scope == "off" || secret is { Length: >= 32 }, "Configure the server signing secret before enabling FrevMeet.", 503);
    }

    internal static FrevMeet? Select(InternalInterviewOptions options, InternalInterviewConfiguration? interview = null)
    {
        var meet = options.MeetingRelay;
        if (meet is null || meet.Scope == "off") return null;
        if (interview is null) return meet;
        if (options.Paused.Assisted && interview.Mode is "AI" or "Hybrid")
            throw new InternalInterviewException(409, "New AI and hybrid interview rooms are paused in AI Integration.");
        return meet.Scope == "all" && interview.Mode is "Human" or "AI" or "Hybrid"
            && (interview.Mode == "Human" || interview.TranscriptionEnabled) ? meet : null;
    }

    internal static string Pin(string json, FrevMeet meet)
    {
        var obj = JsonNode.Parse(json)!.AsObject();
        obj["frevMeet"] = JsonSerializer.SerializeToNode(meet);
        return obj.ToJsonString();
    }

    internal static FrevMeet? Pinned(string json)
    {
        using var doc = JsonDocument.Parse(json);
        return doc.RootElement.TryGetProperty("frevMeet", out var node)
            ? node.Deserialize<FrevMeet>() ?? throw new InternalInterviewException(503, "Invalid FrevMeet room.") : null;
    }

    internal static FrevMeet Required(string json) => Pinned(json)
        ?? throw new InternalInterviewException(409, "This room predates FrevMeet. Schedule a new room.");

    internal HttpRequestMessage Request(string secret, object payload)
    {
        var signature = HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), "devsetu-frevone-frevmeet-v1"u8);
        var request = new HttpRequestMessage(HttpMethod.Post, ControlUrl) { Content = JsonContent.Create(payload) };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", WebEncoders.Base64UrlEncode(signature));
        return request;
    }

    internal async Task<JsonElement> ControlAsync(IHttpClientFactory clients, IConfiguration config, string secret,
        string roomId, string action, CancellationToken ct, DateTime? end = null, int? limit = null,
        string? participantId = null, string? name = null, string? origin = null, DateTime? previousEnd = null,
        MeetingCapture? capture = null, long? after = null)
    {
        Validate(config, secret);
        Require(Scope != "off" && Guid.TryParseExact(roomId, "N", out _), "Invalid FrevMeet room.", 409);
        var payload = new Dictionary<string, object> { ["roomId"] = roomId, ["action"] = action };
        if (end.HasValue) payload["endUtc"] = DateTime.SpecifyKind(end.Value, DateTimeKind.Utc);
        if (previousEnd.HasValue) payload["previousEndUtc"] = DateTime.SpecifyKind(previousEnd.Value, DateTimeKind.Utc);
        if (limit.HasValue) payload["maxParticipants"] = limit.Value;
        if (participantId != null) payload["participantId"] = participantId;
        if (action == "ticket")
        {
            payload["origin"] = DevSetuRelay.BrowserOrigin(origin);
            var label = new string((name ?? "").Where(c => !char.IsControl(c)).ToArray()).Trim();
            payload["name"] = label.Length == 0 ? "Participant" : label[..Math.Min(label.Length, 100)];
        }
        if (capture != null) payload["capture"] = capture;
        if (after != null) payload["after"] = after;
        using var request = Request(secret, payload);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(8));
        try
        {
            using var response = await clients.CreateClient("InternalInterview").SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            if (capture != null && !response.IsSuccessStatusCode)
                throw new InternalInterviewException(503, "FrevMeet could not enable the requested recording or transcript. Check relay capture support.");
            if (action == "extend" && response.StatusCode == System.Net.HttpStatusCode.BadRequest)
                throw new InternalInterviewException(409, "The meeting service could not extend this room. Check that the FrevMeet relay supports time extensions.");
            if (response.StatusCode == System.Net.HttpStatusCode.Gone && action == "ticket" && limit == 12)
                throw new InternalInterviewException(410, "This meeting has ended.");
            Require(response.IsSuccessStatusCode, $"FrevMeet returned HTTP {(int)response.StatusCode}. Check the meeting service.", 502);
            await using var stream = await response.Content.ReadAsStreamAsync(timeout.Token);
            var bytes = await InternalInterviewSpeechService.ReadBoundedAsync(stream, 32768, timeout.Token);
            using var doc = JsonDocument.Parse(bytes);
            var root = doc.RootElement;
            Require(root.ValueKind == JsonValueKind.Object && root.TryGetProperty("ok", out var ok) && ok.ValueKind == JsonValueKind.True
                && root.TryGetProperty("roomId", out var id) && id.ValueKind == JsonValueKind.String && id.GetString() == roomId,
                "FrevMeet did not confirm this room.", 502);
            if (capture != null)
                Require(root.TryGetProperty("capture", out var enabled)
                    && enabled.ValueKind == JsonValueKind.Object && enabled.Deserialize<MeetingCapture>(InternalInterviewSession.Json) == capture,
                    "FrevMeet did not confirm the requested recording and transcription settings.", 503);
            return root.Clone();
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { throw new InternalInterviewException(504, "FrevMeet took too long to respond."); }
        catch (Exception ex) when (ex is IOException or HttpRequestException or JsonException)
        { throw new InternalInterviewException(502, "Could not confirm the FrevMeet request. Check the meeting service."); }
    }
}

public sealed partial class InternalInterviewTransport
{
    internal async Task ExtendInterviewAsync(FrevMeet meet, string room, DateTime previous, DateTime end)
    {
        var secret = (await OptionsAsync(CancellationToken.None)).RelaySecret;
        // Once dispatched, complete the handshake even if the requesting host navigates away.
        // Retrying the same old and new instants cannot add minutes twice.
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                var result = await meet.ControlAsync(clients, configuration, secret, room, "extend",
                    CancellationToken.None, end, previousEnd: previous);
                Require(result.TryGetProperty("endUtc", out var value) && value.ValueKind == JsonValueKind.String
                    && value.TryGetDateTimeOffset(out var confirmed)
                    && confirmed.ToUnixTimeMilliseconds() == new DateTimeOffset(DateTime.SpecifyKind(end, DateTimeKind.Utc)).ToUnixTimeMilliseconds(),
                    "FrevMeet did not confirm the new end time.", 502);
                return;
            }
            catch (InternalInterviewException ex) when (attempt == 0 && ex.StatusCode is 502 or 504) { }
        }
    }

    internal async Task<JsonElement> MeetCommandAsync(FrevMeet meet, string room, string action, CancellationToken ct,
        DateTime? end = null, int? limit = null, string? participantId = null)
        => await meet.ControlAsync(clients, configuration, (await OptionsAsync(ct)).RelaySecret,
            room, action, ct, end, limit, participantId);

    internal async Task<object> MeetGrantAsync(FrevMeet meet, string room, DateTime end, string identity, string name,
        string? origin, CancellationToken ct, int limit = 15, string? resumeSeat = null, MeetingCapture? capture = null)
    {
        Require(end > time.GetUtcNow().UtcDateTime, "This meeting has ended.", 410);
        var result = await meet.ControlAsync(clients, configuration, (await OptionsAsync(ct)).RelaySecret,
            room, "ticket", ct, end, limit, identity, name, origin, capture: capture);
        Require(result.TryGetProperty("ticket", out var field) && field.ValueKind == JsonValueKind.String
            && field.GetString() is { Length: 43 } ticket && ticket.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-'),
            "FrevMeet did not return a valid single-use ticket.", 502);
        return new { transport = FrevMeet.Name, identity, url = meet.WebSocketUrl, ticket = field.GetString(), expiresInSeconds = 30, resumeSeat };
    }

    internal async Task<FrevMeet> OpenTestMeetingAsync(string room, DateTime end, CancellationToken ct)
    {
        Require(end > time.GetUtcNow().UtcDateTime, "This meeting has ended.", 410);
        var meet = FrevMeet.Select(await OptionsAsync(ct))
            ?? throw new InternalInterviewException(409, "Enable test meetings in Security → Integrations → AI Integration → FrevMeet.");
        await MeetCommandAsync(meet, room, "open", ct, end, 12);
        return meet;
    }
}
