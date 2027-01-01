using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http.Features;
using Payroll.API.Models;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

internal sealed record InterviewVoiceClip(string Id, string ContentType, byte[] Audio, DateTime TranscribedAtUtc)
{
    public string StorageKey => Id + (ContentType switch
    {
        "audio/webm" => ".webm", "audio/ogg" => ".ogg", "audio/wav" => ".wav", "audio/mp4" => ".m4a",
        _ => throw new InternalInterviewException(400, "Unsupported voice recording format.")
    });
}

public sealed partial class InternalInterviewLinks
{
    internal const int MaxAnswerClips = 10;
    private const string BadClip = "This clip could not be matched to the question. Record it again or submit text only.";
    private sealed record ClipReceipt(string Id, long InterviewId, string LinkVersion, long QuestionId, string ContentType,
        string Digest, DateTime TranscribedAtUtc);

    internal static bool CanSaveVoice(InterviewAccess access)
    {
        var session = access.Session;
        var config = session.Configuration;
        return access.IsCandidate && session.Status == "Live" && session.Control == "AI"
            && config.Mode is "AI" or "Hybrid" && config.RecordingEnabled && config.TranscriptionEnabled
            && session.ConsentAtUtc.HasValue && session.RecordingConsent && session.TranscriptionConsent;
    }

    // The browser keeps drafts. A receipt ties the exact bytes accepted by FrevSpeech to
    // this invitation and question without saving the audio or the unedited transcript.
    internal string? VoiceReceipt(InterviewAccess access, long questionId, string type, byte[] audio)
    {
        if (!CanSaveVoice(access)) return null;
        var supported = type switch
        {
            "audio/webm" => audio is [0x1a, 0x45, 0xdf, 0xa3, ..],
            "audio/ogg" => audio.AsSpan().StartsWith("OggS"u8),
            "audio/wav" => audio.Length >= 12 && audio.AsSpan().StartsWith("RIFF"u8) && audio.AsSpan(8).StartsWith("WAVE"u8),
            "audio/mp4" => audio.Length >= 12 && audio.AsSpan(4).StartsWith("ftyp"u8),
            _ => false
        };
        if (!supported) return null;
        return voiceProtector.Protect(JsonSerializer.Serialize(new ClipReceipt(Guid.NewGuid().ToString("N"),
            access.Session.InterviewId, access.Session.LinkVersion, questionId, type,
            Convert.ToHexString(SHA256.HashData(audio)), time.GetUtcNow().UtcDateTime)));
    }

    private InterviewVoiceClip VerifyVoice(InterviewAccess access, long questionId, string receipt, string type, byte[] audio)
    {
        Require(receipt.Length is > 0 and <= 2048, BadClip);
        try
        {
            var clip = JsonSerializer.Deserialize<ClipReceipt>(voiceProtector.Unprotect(receipt));
            Require(clip != null && clip.InterviewId == access.Session.InterviewId && clip.LinkVersion == access.Session.LinkVersion
                && clip.QuestionId == questionId && clip.ContentType == type && clip.TranscribedAtUtc.AddMinutes(30) > time.GetUtcNow().UtcDateTime
                && clip.Digest == Convert.ToHexString(SHA256.HashData(audio)), BadClip);
            return new(clip!.Id, type, audio, clip.TranscribedAtUtc);
        }
        catch (Exception error) when (error is CryptographicException or JsonException or FormatException)
        { throw new InternalInterviewException(400, BadClip); }
    }

    internal async Task<(InterviewEventInput Input, List<InterviewVoiceClip> Clips)> ReadVoiceAnswerAsync(
        HttpRequest request, InterviewAccess access, long questionId, CancellationToken ct)
    {
        Require(CanSaveVoice(access), "Voice replay requires recording and transcription consent in a live AI turn.", 403);
        const int max = InternalInterviewSpeechService.MaxAudioBytes;
        Require(request.ContentLength is > 0 and <= max + 65536, "Submit up to 12 MB of voice clips.", 413);
        Require(request.HasFormContentType && request.ContentType!.StartsWith("multipart/form-data", StringComparison.OrdinalIgnoreCase), BadClip);
        IFormCollection form;
        try
        {
            form = await request.ReadFormAsync(new FormOptions
            {
                ValueCountLimit = 2 + MaxAnswerClips * 2, KeyLengthLimit = 32, ValueLengthLimit = 32768,
                MultipartBodyLengthLimit = max, MemoryBufferThreshold = max
            }, ct);
        }
        catch (InvalidDataException) { throw new InternalInterviewException(400, BadClip); }
        Require(form.Files.Count is > 0 and <= MaxAnswerClips && form.Count == 2 + form.Files.Count
            && form["eventKey"].Count == 1 && form["text"].Count == 1, BadClip);
        var input = new InterviewEventInput(form["eventKey"].ToString(), "answer", form["text"].ToString().ReplaceLineEndings("\n"), questionId);
        ValidateClientEvent(access, input, time.GetUtcNow().UtcDateTime);
        Require(form.Files.Sum(f => f.Length) <= max, "Submit up to 12 MB of voice clips.", 413);
        var clips = new List<InterviewVoiceClip>();
        foreach (var file in form.Files)
        {
            var receipt = form["receipt" + clips.Count];
            Require(file.Name == "clip" && file.Length > 0 && receipt.Count == 1, BadClip);
            await using var stream = file.OpenReadStream();
            var audio = new byte[checked((int)file.Length)];
            await stream.ReadExactlyAsync(audio, ct);
            var clip = VerifyVoice(access, questionId, receipt.ToString(), file.ContentType.Split(';')[0].Trim().ToLowerInvariant(), audio);
            Require(clips.All(c => c.Id != clip.Id), "The same voice clip cannot be attached twice.");
            clips.Add(clip);
        }
        return (input, clips);
    }
}
