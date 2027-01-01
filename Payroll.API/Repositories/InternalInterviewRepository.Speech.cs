using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

public sealed partial class InternalInterviewRepository
{
    internal const int AnswerGraceSeconds = 10;
    internal const int VoiceReviewSeconds = 120;
    // The session lock serializes submissions. The answer and all replay metadata
    // become visible together only once the original bytes are on private storage.
    private async Task SaveAnswerClipsAsync(MySqlConnection db, MySqlTransaction tx, InternalInterviewSession session,
        long answerId, IReadOnlyList<InterviewVoiceClip> clips, CancellationToken ct)
    {
        var media = recordingStore ?? throw new InternalInterviewException(503, "Voice storage is not configured.");
        var used = await db.ExecuteScalarAsync<long>("""
            SELECT COALESCE(SUM(SizeBytes),0) FROM recruitment_internal_interview_recordings
            WHERE InterviewId=@InterviewId AND AnswerEventId IS NOT NULL
            """, new { session.InterviewId }, tx);
        Require(used + clips.Sum(c => c.Audio.LongLength) <= media.MaxBytes,
            "This interview's voice storage limit was reached. Submit text only.", 413);
        await db.ExecuteAsync("""
            INSERT INTO recruitment_internal_interview_recordings
                (Id,InterviewId,AnswerEventId,ClipIndex,Status,StorageKey,ContentType,SizeBytes,StartedAtUtc,EndedAtUtc,CreatedByUserId)
            VALUES (@Id,@InterviewId,@answerId,@part,'Ready',@StorageKey,@ContentType,@size,@TranscribedAtUtc,@saved,@CreatedByUserId)
            """, clips.Select((clip, i) => new { clip.Id, session.InterviewId, answerId, part = i + 1, clip.StorageKey,
                clip.ContentType, size = clip.Audio.Length, clip.TranscribedAtUtc, saved = Now, session.CreatedByUserId }), tx);
        var saved = new List<string>();
        try
        {
            foreach (var clip in clips)
            {
                await media.WriteClipAsync(clip, ct);
                saved.Add(clip.StorageKey);
            }
        }
        catch
        {
            foreach (var key in saved) await media.DeleteAsync(key, CancellationToken.None);
            throw;
        }
    }
    // One bounded reading allowance per FrevMeet AI turn, including synthesis and
    // event polling. Replay/rejoin cannot restart it or move the scheduled end.
    internal const int PromptSeconds = 45;
    private int ReadingAllowance => InternalInterviewSpeechService.Configured(configuration) ? PromptSeconds : 0;
    private int AnswerWindow(InternalInterviewSession session) => session.Configuration.AnswerSeconds
        + (session.Control == "AI" && FrevMeet.Pinned(session.ConfigurationJson) != null ? ReadingAllowance : 0);
    internal static DateTime AnswerDeadline(DateTime questionAt, int seconds, DateTime? voiceAt)
    {
        var answerEnd = questionAt.AddSeconds(seconds + AnswerGraceSeconds);
        return voiceAt.HasValue && voiceAt.Value.AddSeconds(VoiceReviewSeconds) > answerEnd ? voiceAt.Value.AddSeconds(VoiceReviewSeconds) : answerEnd;
    }
    public async Task BeginTranscriptionAsync(InterviewAccess access, long questionId)
    {
        await using var db = Db(); await db.OpenAsync(); await using var tx = await db.BeginTransactionAsync();
        var session = await LockedAsync(db, tx, access.Context.InterviewId);
        Require(session.LinkVersion == access.Session.LinkVersion && session.Status == "Live" && session.TranscriptionConsent, "The live consented candidate session changed.", 409);
        RequireOpen(await ContextAsync(db, session.InterviewId, tx), session, Now);
        var question = await db.QuerySingleOrDefaultAsync<InternalInterviewEvent>("SELECT * FROM recruitment_internal_interview_events WHERE InterviewId=@Id AND Kind='question' ORDER BY Id DESC LIMIT 1", new { Id = session.InterviewId }, tx);
        Require(question?.Id == questionId, "The current question changed.", 409);
        Require(ChoiceQuestion(session.Questions, question!) is null, "Choose one of the displayed options.", 409);
        var key = "voice:" + questionId;
        var started = await db.ExecuteScalarAsync<DateTime?>("SELECT CreatedAtUtc FROM recruitment_internal_interview_events WHERE InterviewId=@Id AND EventKey=@Key", new { Id = session.InterviewId, Key = key }, tx);
        Require(Now <= AnswerDeadline(question!.CreatedAtUtc, AnswerWindow(session), started), "Voice input arrived after the answer window closed.", 409);
        if (started is null) await AppendAsync(db, tx, session.InterviewId, key, "voice-parsing", "candidate", "server", "Voice processing requested. Up to 120 seconds for local parsing and draft review; interview end time still applies.", questionId);
        await tx.CommitAsync();
    }
    public async Task<InternalInterviewEvent?> CurrentQuestionAsync(InterviewAccess access)
    {
        await using var db = Db();
        return await db.QuerySingleOrDefaultAsync<InternalInterviewEvent>("SELECT * FROM recruitment_internal_interview_events WHERE InterviewId=@Id AND Kind='question' ORDER BY Id DESC LIMIT 1", new { Id = access.Context.InterviewId });
    }
    // A clarification is a different reading of the same turn. It never creates an
    // answer, a new timer, an additional voice grace period or a scored event.
    internal async Task<InternalInterviewEvent> PendingAiQuestionAsync(InterviewAccess access, long questionId)
    {
        var session = access.Session;
        Require(access.IsCandidate && session.Status == "Live" && session.Control == "AI" && session.TranscriptionConsent,
            "A live FrevoPilot turn with candidate consent is required.", 403);
        RequireOpen(access.Context, session, Now);
        await using var db = Db();
        var id = access.Context.InterviewId;
        using var result = await db.QueryMultipleAsync("""
            SELECT * FROM recruitment_internal_interview_events WHERE InterviewId=@id AND Kind='question' ORDER BY Id DESC LIMIT 1;
            SELECT MIN(CreatedAtUtc) FROM recruitment_internal_interview_events
                WHERE InterviewId=@id AND QuestionEventId=@questionId AND Kind='voice-parsing';
            SELECT EXISTS(SELECT 1 FROM recruitment_internal_interview_events WHERE InterviewId=@id
                AND ((QuestionEventId=@questionId AND Kind IN ('answer','answer-timeout'))
                    OR (Id>@questionId AND Kind IN ('questions-finished','session-human','session-ai'))));
            """, new { id, questionId });
        var current = await result.ReadSingleOrDefaultAsync<InternalInterviewEvent>();
        var voiceAt = await result.ReadSingleAsync<DateTime?>();
        var closed = await result.ReadSingleAsync<bool>();
        Require(current?.Id == questionId && current.Actor == "ai-assistant" && !closed &&
            Now <= AnswerDeadline(current.CreatedAtUtc, AnswerWindow(session), voiceAt),
            "This question is no longer open.", 409);
        Require(ChoiceQuestion(session.Questions, current!) is null, "Replay the multiple-choice question to hear it again.", 409);
        return current!;
    }
    public async Task<InternalInterviewEvent> SpokenQuestionAsync(InterviewAccess access, long eventId)
    {
        await using var db = Db();
        var question = await db.QuerySingleOrDefaultAsync<InternalInterviewEvent>("SELECT * FROM recruitment_internal_interview_events WHERE InterviewId=@Id AND Id=@Event AND Kind IN ('question','introduction')", new { Id = access.Context.InterviewId, Event = eventId });
        Require(question is not null, "This spoken question is unavailable.", 404);
        if (question!.Kind == "question") Require((await CurrentQuestionAsync(access))?.Id == eventId, "Only the current question may be spoken.", 409);
        return question;
    }
}
