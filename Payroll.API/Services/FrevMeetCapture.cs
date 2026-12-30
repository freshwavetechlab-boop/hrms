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
    internal async Task CheckCaptureAsync(MeetingCapture capture)
    {
        var options = await OptionsAsync(default);
        Require(!capture.Recording || !options.Paused.Recording, "New recordings are paused in AI Integration.", 409);
        Require(!capture.Transcript || !options.Paused.Transcript, "New transcripts are paused in AI Integration.", 409);
        var meet = options.MeetingRelay;
        Require(meet?.Scope == "all", "Enable interviews in Security → Integrations → AI Integration → FrevMeet.", 409);
        // Capability probe only. This identifier never becomes an actual meeting.
        await meet!.ControlAsync(clients, configuration, options.RelaySecret, Guid.NewGuid().ToString("N"),
            "capture-check", default, capture: capture);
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
