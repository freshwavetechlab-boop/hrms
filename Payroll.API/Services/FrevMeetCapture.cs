using System.Text.Json;
using Payroll.API.Models;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

// Answer clips use the existing consented FrevSpeech flow. Capturing the whole
// room is a separate opt-in, including for AI interviews with answer clips.
internal sealed record MeetingCapture(int Version, bool Recording, bool Transcript, string Language)
{
    internal static MeetingCapture? Requested(InternalInterviewConfiguration config) =>
        config.RecordingEnabled || config.RoomTranscriptEnabled
            ? new(1, config.RecordingEnabled, config.RoomTranscriptEnabled, config.Language) : null;

    internal static MeetingCapture? For(InternalInterviewSession session)
    {
        var capture = Requested(session.Configuration);
        if (capture == null) return null;
        Require(session.ConsentAtUtc.HasValue && (!capture.Recording || session.RecordingConsent)
            && (!capture.Transcript || (session.Configuration.TranscriptionEnabled && session.TranscriptionConsent)),
            "The candidate must consent to the requested recording and transcript.", 403);
        return capture;
    }

    // The relay returns the same opaque body for every failure. Only use its
    // status and the requested policy, never forward gateway text or secrets.
    internal InternalInterviewException RelayFailure(int status) => status switch
    {
        400 or 404 => new(502, $"FrevMeet rejected the capture request (HTTP {status}). Ask your administrator to check the relay version and endpoint."),
        401 or 403 => new(502, $"FrevMeet denied access (HTTP {status}). Ask your administrator to check the meeting integration."),
        409 => new(409, "The FrevMeet room or its recording settings changed. Refresh the interview and try again."),
        410 => new(410, "This meeting has ended."),
        429 => new(429, "FrevMeet is busy. Wait for any recording or readiness check to finish, then try again."),
        507 => new(507, "FrevMeet has insufficient storage. Ask your administrator to check recording storage."),
        503 when Recording && Transcript => new(503, "FrevMeet could not enable recording with Room transcript. Check recording and FrevSpeech availability."),
        503 when Transcript => new(503, "Room transcript is unavailable. Ask your administrator to check the FrevMeet connection to FrevSpeech."),
        503 => new(503, "FrevMeet recording is unavailable. Try again or ask your administrator to check the recording service."),
        _ => new(502, $"FrevMeet returned HTTP {status}. Check the meeting service and try again.")
    };
}

internal sealed record MeetingRecording(long SizeBytes, string Sha256, DateTimeOffset StartedAtUtc, DateTimeOffset EndedAtUtc);
internal sealed record MeetingSegment(long Seq, string ParticipantId, long OffsetMs, string Text);
internal sealed record MeetingCapturePage(string State, MeetingRecording? Recording, MeetingSegment[]? Transcript, bool More)
{
    internal static MeetingCapturePage Parse(JsonElement json, MeetingCapture request, long after, long maxBytes)
    {
        const string error = "Invalid FrevMeet capture response.";
        var page = json.Deserialize<MeetingCapturePage>(InternalInterviewSession.Json)!;
        Require(page.State is "processing" or "ready" or "failed", error, 502);
        if (page.State != "ready") return new(page.State, null, null, false);
        Require(json.TryGetProperty("more", out _) && (!page.More || page.Transcript is { Length: > 0 })
            && (!request.Recording || json.TryGetProperty("recording", out _))
            && (!request.Transcript || json.TryGetProperty("transcript", out _)), error, 502);
        if (page.Recording is { } file)
        {
            Require(request.Recording && file.SizeBytes > 0 && file.SizeBytes <= maxBytes
                && file.Sha256 is { Length: 64 } && file.Sha256.All(char.IsAsciiHexDigit)
                && file.StartedAtUtc != default && file.EndedAtUtc > file.StartedAtUtc, error, 502);
        }
        if (page.Transcript is { } rows)
        {
            Require(request.Transcript && rows.Length <= 100, error, 502);
            foreach (var row in rows)
            {
                Require(row != null && row.Seq == ++after && row.Seq <= 100000 && row.OffsetMs is >= 0 and <= 86400000
                    && row.Text is { Length: <= 4000 } && !string.IsNullOrWhiteSpace(row.Text)
                    && row.ParticipantId is { Length: <= 48 } && ValidSpeaker(row.ParticipantId), error, 502);
            }
        }
        return page;
    }

    private static bool ValidSpeaker(string id) => id == "candidate" || InterviewGuestLobby.IsGuest(id)
        || (id.StartsWith("panel-", StringComparison.Ordinal) && int.TryParse(id.AsSpan(6), out var userId)
            && userId > 0 && id == $"panel-{userId}");
}

public sealed partial class InternalInterviewTransport
{
    internal async Task CheckCaptureAsync(MeetingCapture capture, CancellationToken ct = default)
    {
        var options = await OptionsAsync(ct);
        Require(!capture.Recording || !options.Paused.Recording, "New recordings are paused in AI Integration.", 409);
        Require(!capture.Transcript || !options.Paused.Transcript, "New transcripts are paused in AI Integration.", 409);
        var meet = options.MeetingRelay;
        Require(meet?.Scope == "all", "Enable interviews in Security → Integrations → AI Integration → FrevMeet.", 409);
        // These probes cannot create a room, change its policy or grant a ticket.
        Task Probe(MeetingCapture policy) => meet!.ControlAsync(clients, configuration, options.RelaySecret,
            Guid.NewGuid().ToString("N"), "capture-check", ct, capture: policy);
        for (var attempt = 0; ; attempt++)
        {
            try { await Probe(capture); return; }
            catch (InternalInterviewException ex) when (ex.StatusCode == 429 && attempt == 0)
            {
                // FrevMeet also returns busy while another short capability check runs.
                await Task.Delay(TimeSpan.FromMilliseconds(400), ct);
            }
            catch (InternalInterviewException ex) when (ex.StatusCode == 503 && capture.Recording && capture.Transcript)
            {
                // A recording-only relay may reject the combined policy. A successful
                // diagnostic never authorizes us to silently drop the room transcript.
                try { await Probe(capture with { Transcript = false }); }
                catch (InternalInterviewException) { throw capture.RelayFailure(503); }
                throw new InternalInterviewException(503, "Recording is available, but FrevMeet could not enable Room transcript with it. Turn off Room transcript and save again for recording only, or ask your administrator to check FrevSpeech.");
            }
        }
    }

    internal async Task<MeetingCapturePage> CapturePageAsync(FrevMeet meet, string room, MeetingCapture capture,
        long after, long maxBytes, CancellationToken ct)
    {
        var json = await meet.ControlAsync(clients, configuration, (await OptionsAsync(ct)).RelaySecret,
            room, "capture-status", ct, after: after);
        return MeetingCapturePage.Parse(json, capture, after, maxBytes);
    }

    internal async Task FetchRecordingAsync(FrevMeet meet, string room, MeetingRecording file,
        InternalInterviewMediaStore store, CancellationToken ct)
    {
        var secret = (await OptionsAsync(ct)).RelaySecret;
        meet.Validate(configuration, secret);
        Require(meet.Scope == "all" && Guid.TryParseExact(room, "N", out _), "Invalid recording room.", 409);
        using var request = meet.Request(secret, new { action = "capture-download", roomId = room });
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromMinutes(10));
        try
        {
            using var response = await clients.CreateClient("InternalInterview").SendAsync(request,
                HttpCompletionOption.ResponseHeadersRead, deadline.Token);
            var headers = response.Content.Headers;
            Require(response.StatusCode == System.Net.HttpStatusCode.OK && headers.ContentType?.MediaType == "video/mp4"
                && headers.ContentLength == file.SizeBytes && headers.ContentEncoding.Count == 0,
                "FrevMeet did not return the expected recording.", 502);
            await using var stream = await response.Content.ReadAsStreamAsync(deadline.Token);
            await store.ImportAsync(room + ".mp4", stream, file, deadline.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        { throw new InternalInterviewException(504, "FrevMeet recording transfer timed out and will retry."); }
        catch (HttpRequestException)
        { throw new InternalInterviewException(502, "FrevMeet recording transfer failed and will retry."); }
    }
}
