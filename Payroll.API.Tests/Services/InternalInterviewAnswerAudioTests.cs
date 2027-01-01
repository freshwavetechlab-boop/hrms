using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class InternalInterviewAnswerAudioTests
{
    private readonly InternalInterviewLinks links = new(new EphemeralDataProtectionProvider(), new ConfigurationBuilder().Build(), TimeProvider.System);
    private static readonly byte[] WebM = [0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3];
    private static readonly byte[] Wave = "RIFF1234WAVEtest"u8.ToArray();
    private static InterviewAccess Candidate() => new(new()
    {
        InterviewId = 7, ClientId = 20, InterviewStatus = "Scheduled", Mode = "Virtual",
        LocationOrLink = InternalInterviewPolicy.InternalDestination, TimeZoneId = "UTC",
        ScheduledStart = DateTime.UtcNow.AddMinutes(-2), ScheduledEnd = DateTime.UtcNow.AddMinutes(15)
    }, new()
    {
        InterviewId = 7, LinkVersion = Guid.NewGuid().ToString("N"), LinkExpiresAtUtc = DateTime.UtcNow.AddHours(1),
        Status = "Live", Control = "AI", MediaState = "Ready", ConsentAtUtc = DateTime.UtcNow.AddMinutes(-1),
        ConfigurationJson = """{"mode":"Hybrid","recordingEnabled":true,"transcriptionEnabled":true}""",
        RecordingConsent = true, TranscriptionConsent = true
    }, null);

    private async Task<(InterviewEventInput Input, List<InterviewVoiceClip> Clips)> Submit(InterviewAccess access,
        long question, params (string Receipt, byte[] Data, string Type)[] parts)
    {
        using var form = new MultipartFormDataContent();
        form.Add(new StringContent(Guid.NewGuid().ToString()), "eventKey");
        form.Add(new StringContent("Edited\r\nanswer"), "text");
        for (var i = 0; i < parts.Length; i++)
        {
            var content = new ByteArrayContent(parts[i].Data);
            content.Headers.ContentType = System.Net.Http.Headers.MediaTypeHeaderValue.Parse(parts[i].Type);
            form.Add(content, "clip", "voice");
            form.Add(new StringContent(parts[i].Receipt), "receipt" + i);
        }
        var request = new DefaultHttpContext().Request;
        request.ContentType = form.Headers.ContentType!.ToString();
        var bytes = await form.ReadAsByteArrayAsync();
        request.ContentLength = bytes.Length;
        request.Body = new MemoryStream(bytes);
        return await links.ReadVoiceAnswerAsync(request, access, question, default);
    }

    [Fact]
    public async Task Original_parts_keep_order_and_bytes_when_answer_text_is_edited()
    {
        var access = Candidate();
        var first = links.VoiceReceipt(access, 9, "audio/webm", WebM)!;
        var next = links.VoiceReceipt(access, 9, "audio/wav", Wave)!;
        var (answer, clips) = await Submit(access, 9, (first, WebM, "audio/webm;codecs=opus"), (next, Wave, "audio/wav"));
        Assert.Equal("answer", answer.Kind);
        Assert.Equal("Edited\nanswer", answer.Text);
        Assert.Equal(9, answer.QuestionEventId);
        Assert.Equal(2, clips.Count);
        Assert.Equal(WebM, clips[0].Audio);
        Assert.Equal(Wave, clips[1].Audio);
        var folder = Directory.CreateTempSubdirectory("frevmeet-audio-");
        try
        {
            var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
                { ["InternalInterviews:RecordingDirectory"] = folder.FullName }).Build();
            var store = new InternalInterviewMediaStore(config, new AttachmentStorageService(null!, null!, config, null!));
            foreach (var clip in clips)
            {
                await store.WriteClipAsync(clip, default);
                await store.WriteClipAsync(clip, default);
                Assert.Equal(clip.Audio, await File.ReadAllBytesAsync(Path.Combine(folder.FullName, clip.StorageKey)));
                await store.DeleteAsync(clip.StorageKey, default);
                await store.DeleteAsync(clip.StorageKey, default);
            }
            Assert.Empty(folder.GetFiles());
            Assert.Throws<InternalInterviewException>(() => store.GetSize("../" + clips[0].StorageKey));
        }
        finally { folder.Delete(true); }
    }

    [Fact]
    public async Task No_voice_replay_without_both_settings_consent_and_candidate_AI_turn()
    {
        var access = Candidate();
        var receipt = links.VoiceReceipt(access, 9, "audio/webm", WebM)!;
        foreach (var disable in new Action<InternalInterviewSession>[] {
            s => s.RecordingConsent = false, s => s.TranscriptionConsent = false, s => s.ConsentAtUtc = null,
            s => s.Status = "Completed", s => s.Control = "Human",
            s => s.ConfigurationJson = """{"mode":"AI","transcriptionEnabled":true}""",
            s => s.ConfigurationJson = """{"mode":"AI","recordingEnabled":true}""" })
        {
            var denied = Candidate();
            disable(denied.Session);
            Assert.Null(links.VoiceReceipt(denied, 9, "audio/webm", WebM));
            var error = await Assert.ThrowsAsync<InternalInterviewException>(() => Submit(denied, 9, (receipt, WebM, "audio/webm")));
            Assert.Equal(403, error.StatusCode);
        }
        Assert.Null(links.VoiceReceipt(access with { User = new AuthUser() }, 9, "audio/webm", WebM));
        Assert.Null(links.VoiceReceipt(access, 9, "audio/webm", Wave));
    }

    [Fact]
    public async Task Reject_wrong_question_changed_payload_duplicate_or_revoked_invitation()
    {
        var access = Candidate();
        var first = links.VoiceReceipt(access, 9, "audio/webm", WebM)!;
        var part = (first, WebM, "audio/webm");
        await Assert.ThrowsAsync<InternalInterviewException>(() => Submit(access, 10, part));
        await Assert.ThrowsAsync<InternalInterviewException>(() => Submit(access, 9, part, part));
        await Assert.ThrowsAsync<InternalInterviewException>(() => Submit(access, 9, (first, Wave, "audio/webm")));
        await Assert.ThrowsAsync<InternalInterviewException>(() => Submit(access, 9, (first, WebM, "audio/wav")));
        await Assert.ThrowsAsync<InternalInterviewException>(() => Submit(access, 9, ("invalid", WebM, "audio/webm")));
        await Assert.ThrowsAsync<InternalInterviewException>(() => Submit(Candidate(), 9, part));
        access.Session.InterviewId++;
        await Assert.ThrowsAsync<InternalInterviewException>(() => Submit(access, 9, part));
    }
}
