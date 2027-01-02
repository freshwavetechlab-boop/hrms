using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class InternalInterviewEndpoints
{
    public static void MapInternalInterviews(this WebApplication app)
    {
        var settings = app.Services.GetService<FrevMeetSettingsStore>();
        async Task<bool> SpeechAvailable() => InternalInterviewSpeechService.Configured(app.Configuration)
            && (settings == null || !(await settings.PausesAsync(default)).Speech);
        async Task<object> Describe(InterviewAccess access) => View(access, InternalInterviewRuntimeState.Read(app.Configuration).Draining,
            await SpeechAvailable());
        var admin = app.MapGroup("/api/recruitment/internal-interviews").AddEndpointFilter<InternalInterviewFilter>();
        var candidate = app.MapGroup("/api/public/internal-interviews").AddEndpointFilter<InternalInterviewFilter>();
        TestMeetingEndpoints.Map(admin, candidate, app.Configuration);
        InterviewGuestEndpoints.Map(admin, candidate);
        admin.MapGet("/room-hosts/{id:long}", async (long id, InternalInterviewRepository repository, HttpContext ctx, CancellationToken ct) =>
            Results.Ok(await repository.RoomHostsAsync(id, User(ctx), null, ct)));
        admin.MapPost("/room-hosts/{id:long}", async (long id, RoomHostChange change, InternalInterviewRepository repository, HttpContext ctx, CancellationToken ct) =>
            Results.Ok(await repository.RoomHostsAsync(id, User(ctx), change, ct)));
        candidate.MapPost("/{id:long}/speech/transcribe/{questionId:long}", async (long id, long questionId, InternalInterviewRepository repository,
            InternalInterviewLinks links, InternalInterviewSpeechService speech, HttpContext context, CancellationToken ct) =>
        {
            var access = await CandidateAccess(id, repository, links, context);
            speech.RequireEnabled();
            InternalInterviewPolicy.RequireOpen(access.Context, access.Session, DateTime.UtcNow);
            InternalInterviewPolicy.Require(access.Session.Status == "Live" && access.Session.TranscriptionConsent, "Live session and transcription consent are required.", 403);
            var currentQuestion = await repository.CurrentQuestionAsync(access);
            InternalInterviewPolicy.Require(currentQuestion?.Id == questionId, "Only the current question may receive voice input.", 409);
            InternalInterviewPolicy.Require(context.Request.ContentLength is > 0 and <= InternalInterviewSpeechService.MaxAudioBytes
                && context.Request.ContentType?.Split(';')[0] is "audio/webm" or "audio/ogg" or "audio/wav" or "audio/mp4", "Choose supported audio up to 12 MB.", 413);
            var bytes = await InternalInterviewSpeechService.ReadBoundedAsync(context.Request.Body, InternalInterviewSpeechService.MaxAudioBytes, ct);
            await repository.BeginTranscriptionAsync(access, questionId);
            using var content = new ByteArrayContent(bytes); content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(context.Request.ContentType!.Split(';')[0]);
            var result = await speech.SendAsync(id, "transcribe", content, access.Session.Configuration.Language, ct);
            var fresh = await CandidateAccess(id, repository, links, context);
            InternalInterviewPolicy.RequireOpen(fresh.Context, fresh.Session, DateTime.UtcNow);
            var text = InternalInterviewSpeechService.ParseTranscript(result);
            var audioReceipt = links.VoiceReceipt(fresh, questionId, content.Headers.ContentType.MediaType!, bytes);
            return Results.Ok(new { text, draft = true, audioReceipt, message = "Review/edit this transcript, then submit your answer." });
        });
        candidate.MapPost("/{id:long}/speech/answer/{questionId:long}", async (long id, long questionId, InternalInterviewRepository repository,
            InternalInterviewLinks links, HttpContext context, CancellationToken ct) =>
        {
            var access = await CandidateAccess(id, repository, links, context);
            var (input, clips) = await links.ReadVoiceAnswerAsync(context.Request, access, questionId, ct);
            return Results.Ok(await repository.AddVoiceAnswerAsync(access, input, clips, ct));
        });
        candidate.MapPost("/{id:long}/speech/clarify/{eventId:long}", async (long id, long eventId, InternalInterviewRepository repository,
            InternalInterviewLinks links, InternalInterviewSpeechService speech, InternalInterviewAiService ai, HttpContext context, CancellationToken ct) =>
        {
            var access = await CandidateAccess(id, repository, links, context);
            var turn = await repository.PendingAiQuestionAsync(access, eventId);
            var text = await speech.ClarificationAsync(turn, access.Session.Configuration.Language, ai, ct);
            await repository.PendingAiQuestionAsync(await CandidateAccess(id, repository, links, context), eventId);
            return Results.Ok(new { text });
        });
        candidate.MapGet("/{id:long}/speech/question/{eventId:long}", async (long id, long eventId, InternalInterviewRepository repository,
            InternalInterviewLinks links, InternalInterviewSpeechService speech, HttpContext context, CancellationToken ct) =>
        {
            var access = await CandidateAccess(id, repository, links, context);
            speech.RequireEnabled();
            InternalInterviewPolicy.RequireOpen(access.Context, access.Session, DateTime.UtcNow);
            InternalInterviewPolicy.Require(access.Session.Status == "Live" && access.Session.TranscriptionConsent, "A consented live session is required.", 403);
            var language = access.Session.Configuration.Language;
            var clarify = context.Request.Query["clarified"] == "true";
            var turn = clarify ? await repository.PendingAiQuestionAsync(access, eventId) : await repository.SpokenQuestionAsync(access, eventId);
            var simpler = clarify ? await speech.ClarificationAsync(turn, language, null, ct) : null;
            using var content = InternalInterviewSpeechService.SynthesisPrompt(turn, language, simpler);
            var bytes = await speech.SendAsync(id, "synthesize", content, language, ct);
            return Results.Bytes(bytes, "audio/wav");
        });
        admin.MapGet("/capabilities", async (HttpContext context) =>
        {
            var user = User(context);
            return InternalInterviewPolicy.CanManage(user) || InternalInterviewPolicy.Has(user, "recruitment.interview.panel")
                ? Results.Ok(new { enabled = true, canManage = InternalInterviewPolicy.CanManage(user),
                    speechEnabled = await SpeechAvailable(),
                    acceptingNewSessions = InternalInterviewRuntimeState.Read(app.Configuration).AcceptingNewSessions }) : Results.StatusCode(403);
        });
        admin.MapGet("/{id:long}/context", async (long id, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(await repository.GetContextAsync(id, User(context))));
        admin.MapGet("/{id:long}/capture-check", async (long id, bool recording, bool transcript, string language,
            InternalInterviewRepository repository, InternalInterviewTransport transport, InternalInterviewMediaStore media,
            HttpContext context, CancellationToken ct) =>
        {
            await repository.GetContextAsync(id, User(context), manage: true);
            InternalInterviewRuntimeState.Read(app.Configuration).RequireAdmission();
            InternalInterviewPolicy.Require(recording || transcript, "Select recording or Room transcript.");
            InternalInterviewPolicy.Require(language is "en" or "hi", "Select English or Hindi.");
            if (recording) media.CheckWritable();
            await transport.CheckCaptureAsync(new(1, recording, transcript, language), ct);
            return Results.Ok(new { available = true });
        });
        admin.MapGet("/{id:long}/scorecard", async (long id, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(await repository.ScorecardAsync(id, User(context))));
        admin.MapGet("/dashboard", async (InternalInterviewRepository repository, RecruitmentTalentRepository interviews, HttpContext context) =>
        {
            var user = User(context);
            InternalInterviewPolicy.Require(InternalInterviewPolicy.CanManage(user) || InternalInterviewPolicy.Has(user, "recruitment.interview.panel"), "Interview access is required.", 403);
            var scoped = await interviews.GetInterviewsAsync(user);
            var rows = await repository.ScopedDashboardAsync(scoped.Select(i => i.Id), user);
            return Results.Ok(rows.Select(s => { var i = scoped.First(x => x.Id == s.InterviewId); return new { s.InterviewId, i.CandidateName, i.PositionTitle,
                i.RoundCode, s.ScheduledStartUtc, s.ScheduledEndUtc, s.Status, mode = s.Configuration.Mode, s.MediaState, s.MediaError }; }));
        });
        admin.MapGet("/studio/brief", async (long positionId, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(await repository.StudioBriefAsync(positionId, User(context))));
        admin.MapGet("/studio/plan", async (long positionId, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(await repository.StudioPlanAsync(positionId, User(context))));
        admin.MapPost("/studio/plan", async (long positionId, StudioSave draft, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(await repository.SaveStudioAsync(positionId, draft, User(context))));
        admin.MapPost("/studio/suggest", async (long positionId, StudioPrompt input, InternalInterviewRepository repository,
            InternalInterviewAiService ai, HttpContext context, CancellationToken ct) =>
            Results.Ok(await ai.DraftQuestionAsync(await repository.StudioBriefAsync(positionId, User(context)), input, ct)));
        admin.MapGet("/questions", async (long positionId, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(await repository.QuestionsAsync(positionId, User(context))));
        admin.MapPost("/questions", async (InterviewQuestion question, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(await repository.SaveQuestionAsync(question, User(context))));
        admin.MapPost("/{id:long}/round-question", async (long id, RoundPrompt input, InternalInterviewRepository repository,
            InternalInterviewAiService ai, HttpContext context, CancellationToken ct) =>
            Results.Ok(await ai.DraftRoundQuestionAsync(await repository.RoundBriefAsync(id, User(context)), input, ct)));
        admin.MapPost("/{id:long}/configuration", async (long id, InterviewRoomRequest request, InternalInterviewRepository repository, HttpContext context) =>
        {
            await repository.ConfigureAsync(id, request, User(context));
            return Results.Ok(await Describe(await repository.AccessAsync(id, User(context))));
        });
        admin.MapGet("/{id:long}", async (long id, InternalInterviewRepository repository, HttpContext context) => Results.Ok(await Describe(await repository.AccessAsync(id, User(context)))));
        admin.MapPost("/{id:long}/schedule-reset", async (long id, InterviewScheduleReset request, InternalInterviewRepository repository, HttpContext context) =>
        {
            await repository.ResetUnstartedScheduleAsync(id, request.Revision, User(context));
            return Results.Ok(await Describe(await repository.AccessAsync(id, User(context))));
        });
        admin.MapPost("/{id:long}/candidate-link", async (long id, [Microsoft.AspNetCore.Mvc.FromServices] InternalInterviewInvitationService invitations, HttpContext context) =>
        {
            var user = User(context);
            InternalInterviewPolicy.Require(InternalInterviewPolicy.CanManage(user), "Interview management access is required.", 403);
            // Reuse the scoped mail invitation without rotating the room credential or resetting consent.
            var invitation = await invitations.ResolveAsync(id, user, beforeStartOnly: true)
                ?? throw new InternalInterviewException(409, "Set up a FrevMeet room before copying the candidate link.");
            return Results.Ok(new { url = invitation.CandidateUrl });
        });
        admin.MapPost("/{id:long}/link", async (long id, InternalInterviewRepository repository, InternalInterviewLinks links, HttpContext context) =>
        {
            // Every issuance explicitly invalidates the previous candidate credential.
            _ = links.PortalOrigin(); // Validate configuration before revoking a working link.
            var session = await repository.RotateLinkAsync(id, User(context));
            return Results.Ok(links.Create(session));
        });
        admin.MapPost("/{id:long}/command", async (long id, InterviewCommand request, InternalInterviewRepository repository,
            InternalInterviewTransport transport, InternalInterviewMediaStore media, HttpContext context, CancellationToken ct) =>
        {
            var session = await repository.CommandAsync(id, request, User(context));
            await repository.ReconcileMediaAsync(id, transport, media, ct);
            return Results.Ok(await Describe(await repository.AccessAsync(id, User(context))));
        });
        admin.MapGet("/{id:long}/events", async (long id, long? after, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(await repository.EventsAsync(await repository.AccessAsync(id, User(context)), after ?? 0)));
        admin.MapPost("/{id:long}/events", async (long id, InterviewEventInput request, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok(await repository.AddEventAsync(await repository.AccessAsync(id, User(context)), request)));
        admin.MapPost("/{id:long}/join", async (long id, InternalInterviewRepository repository, InternalInterviewTransport transport, HttpContext context) =>
            Results.Ok(await transport.JoinAsync(await repository.AccessAsync(id, User(context)), context.RequestAborted, context.Request.Headers.Origin)));
        admin.MapPost("/{id:long}/ai-retry", async (long id, bool? recheck, InternalInterviewRepository repository, HttpContext context) =>
        { await repository.RetryAiAsync(id, User(context), recheck == true); return Results.Ok(new { message = "AI retry requested. Saved evidence and hiring result are unchanged." }); });
        admin.MapGet("/{id:long}/recordings", async (long id, InternalInterviewRepository repository, HttpContext context) =>
            Results.Ok((await repository.RecordingsAsync(await repository.AccessAsync(id, User(context)))).Select(r => new { r.Id, r.InterviewId, r.AnswerEventId, r.ClipIndex, r.Status, r.ContentType, r.SizeBytes, r.StartedAtUtc, r.EndedAtUtc })));
        admin.MapPost("/{id:long}/recordings/{recordingId}/playback-ticket", async (long id, string recordingId,
            InternalInterviewRepository repository, InternalInterviewLinks links, HttpContext context) =>
        {
            var user = User(context);
            InternalInterviewPolicy.Require(!user.MustChangePassword, "Change your password before replaying recordings.", 403);
            var access = await repository.AccessAsync(id, user);
            var record = (await repository.RecordingsAsync(access)).SingleOrDefault(record => record.Id == recordingId);
            InternalInterviewPolicy.Require(record is not null && record.Status == "Ready", "The recording is not ready or is unavailable in your permitted scope.", 404);
            var authorization = context.Request.Headers.Authorization.ToString();
            InternalInterviewPolicy.Require(context.Request.Headers.Authorization.Count == 1
                && authorization.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase), "Sign in to access the recording.", 401);
            var ticket = links.CreateRecordingPlaybackTicket(id, recordingId, access.Context.ClientId,
                authorization["Bearer ".Length..].Trim(), context.Request.Headers["X-Session-Owner"].ToString());
            return Results.Ok(new { url = $"/api/public/internal-interviews/{id}/recordings/{Uri.EscapeDataString(recordingId)}/playback?ticket={Uri.EscapeDataString(ticket)}" });
        });
        admin.MapGet("/{id:long}/recordings/{recordingId}", async (long id, string recordingId, InternalInterviewRepository repository, InternalInterviewMediaStore media, HttpContext context, CancellationToken ct) =>
        {
            var record = (await repository.RecordingsAsync(await repository.AccessAsync(id, User(context)))).SingleOrDefault(r => r.Id == recordingId);
            InternalInterviewPolicy.Require(record is not null && record.Status == "Ready", "The recording is not ready or is unavailable in your permitted scope.", 404);
            var handle = await media.OpenAsync(record!.StorageKey, ct);
            context.Response.RegisterForDisposeAsync(handle);
            return Results.Stream(handle.Stream, record.ContentType, enableRangeProcessing: true);
        });

        // This route intentionally does not use CandidateAccess or candidate-link credentials.
        // Re-check both the originating login session and its current client/location/panel scope on every range request.
        candidate.MapGet("/{id:long}/recordings/{recordingId}/playback", async (long id, string recordingId, string? ticket,
            InternalInterviewRepository repository, InternalInterviewLinks links, InternalInterviewMediaStore media,
            AuthRepository authentication, HttpContext context, CancellationToken ct) =>
        {
            var grant = links.ReadRecordingPlaybackTicket(ticket, id, recordingId);
            var user = await authentication.GetUserByTokenAsync(grant.SessionToken, grant.SessionOwnerId);
            InternalInterviewPolicy.Require(user is not null && !user.MustChangePassword, "The signed-in session has ended. Sign in again to replay the recording.", 401);
            InternalInterviewPolicy.Require((user!.ClientAccessMode.Equals("Legacy", StringComparison.OrdinalIgnoreCase)
                || SelectedClientAccess.IsSelected(user)) && SelectedClientAccess.Allows(user, grant.ClientId),
                "Recording was not found in your permitted scope.", 404);
            var access = await repository.AccessAsync(id, SelectedClientAccess.ForRequest(user, grant.ClientId));
            InternalInterviewPolicy.Require(access.Context.ClientId == grant.ClientId, "Recording was not found in your permitted scope.", 404);
            var record = (await repository.RecordingsAsync(access)).SingleOrDefault(record => record.Id == recordingId);
            InternalInterviewPolicy.Require(record is not null && record.Status == "Ready", "The recording is not ready or is unavailable in your permitted scope.", 404);
            var handle = await media.OpenAsync(record!.StorageKey, ct);
            context.Response.RegisterForDisposeAsync(handle);
            return Results.Stream(handle.Stream, record.ContentType, enableRangeProcessing: true);
        });

        candidate.MapGet("/{id:long}", async (long id, InternalInterviewRepository repository, InternalInterviewLinks links, HttpContext context) =>
            Results.Ok(await Describe(await CandidateAccess(id, repository, links, context))));
        candidate.MapPost("/{id:long}/consent", async (long id, InterviewConsent request, InternalInterviewRepository repository, InternalInterviewLinks links, HttpContext context) =>
        {
            await repository.ConsentAsync(await CandidateAccess(id, repository, links, context), request);
            return Results.Ok(await Describe(await CandidateAccess(id, repository, links, context)));
        });
        candidate.MapGet("/{id:long}/events", async (long id, long? after, InternalInterviewRepository repository, InternalInterviewLinks links, HttpContext context) =>
            Results.Ok(await repository.EventsAsync(await CandidateAccess(id, repository, links, context), after ?? 0)));
        candidate.MapPost("/{id:long}/question-access", async (long id, QuestionAccess request, InternalInterviewRepository repository, InternalInterviewLinks links, HttpContext context) =>
        {
            await repository.AnswerQuestionRequestAsync(await CandidateAccess(id, repository, links, context), request);
            return Results.Ok(await Describe(await CandidateAccess(id, repository, links, context)));
        });
        admin.MapPost("/{id:long}/extend", async (long id, InterviewExtension request, InternalInterviewRepository repository,
            InternalInterviewTransport transport, HttpContext context, CancellationToken ct) =>
        {
            await repository.ExtendAsync(id, request, User(context), transport, ct);
            return Results.Ok(await Describe(await repository.AccessAsync(id, User(context))));
        });
        candidate.MapPost("/{id:long}/events", async (long id, InterviewEventInput request, InternalInterviewRepository repository, InternalInterviewLinks links,
            InternalInterviewTransport transport, InternalInterviewMediaStore media, HttpContext context) =>
        {
            var result = await repository.AddEventAsync(await CandidateAccess(id, repository, links, context), request);
            if (result.Kind == "tab-limit-reached")
                await repository.ReconcileMediaAsync(id, transport, media, CancellationToken.None);
            return Results.Ok(result);
        });
        candidate.MapPost("/{id:long}/join", async (long id, InternalInterviewRepository repository, InternalInterviewLinks links, InternalInterviewTransport transport, HttpContext context) =>
            Results.Ok(await transport.JoinAsync(await CandidateAccess(id, repository, links, context), context.RequestAborted, context.Request.Headers.Origin)));
    }

    internal static AuthUser User(HttpContext context) => context.Items["User"] as AuthUser ?? throw new InternalInterviewException(401, "Sign in to access the interview.");
    internal static Task<InterviewAccess> CandidateAccess(long id, InternalInterviewRepository repository, InternalInterviewLinks links, HttpContext context) =>
        repository.AccessAsync(id, null, links.Read(context.Request.Headers["X-Interview-Token"].FirstOrDefault()));
    internal static object View(InterviewAccess access, bool draining = false, bool speechEnabled = false)
    {
        var s = access.Session; var c = access.Context;
        // Never send the entire session model: it includes revocation state, rubric and future questions.
        return new
        {
            interviewId = c.InterviewId, c.ApplicationId, c.CandidateName, c.PositionTitle, c.RoundCode,
            c.ScheduledStart, c.ScheduledEnd, c.TimeZoneId, s.Status, s.Control, s.Revision, s.StartedAtUtc, s.EndedAtUtc,
            s.ConsentAtUtc, s.RecordingConsent, s.TranscriptionConsent,
            s.MediaState, s.MediaError, s.RetainUntilUtc,
            configuration = new { s.Configuration.Mode, s.Configuration.QuestionFormat, s.Configuration.Language, s.Configuration.Difficulty, s.Configuration.MaxQuestions,
                s.Configuration.AnswerSeconds, s.Configuration.FollowUpLimit, s.Configuration.RecordingEnabled, s.Configuration.TranscriptionEnabled, s.Configuration.RoomTranscriptEnabled },
            noticeVersion = InternalInterviewPolicy.ConsentNoticeVersion,
            questions = access.IsCandidate ? null : s.Questions,
            canManage = access.User is not null && InternalInterviewPolicy.CanManage(access.User),
            assignedPanel = access.User is not null && c.PanelUserIds.Contains(access.User.Id),
            joinUntilUtc = InternalInterviewPolicy.JoinDeadline(c, s, DateTime.UtcNow),
            maxExtensionMinutes = !access.IsCandidate && InterviewGuestLobby.Ready(s)
                ? InternalInterviewRepository.AvailableExtension(s) : 0,
            canResetSchedule = access.User is not null && InternalInterviewPolicy.CanManage(access.User)
                && InternalInterviewPolicy.CanResetUnstartedSchedule(c, s, DateTime.UtcNow),
            isCandidate = access.IsCandidate, draining, speechEnabled
        };
    }
}

public sealed class InternalInterviewFilter(IConfiguration configuration) : IEndpointFilter
{
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        context.HttpContext.Response.Headers.CacheControl = "no-store";
        context.HttpContext.Response.Headers.XContentTypeOptions = "nosniff";
        context.HttpContext.Response.Headers["Referrer-Policy"] = "no-referrer";
        if (!configuration.GetValue("InternalInterviews:Enabled", false))
            return Results.Json(new { error = "Internal interviews are not enabled on this API." }, statusCode: 503);
        try { return await next(context); }
        catch (InternalInterviewException error) { return Results.Json(new { error = error.Message }, statusCode: error.StatusCode); }
        catch (MySqlConnector.MySqlException error) when (error.Number == 1146)
        { return Results.Json(new { error = "Internal interview storage is not installed. Ask the administrator to run the additive interview migration." }, statusCode: 503); }
    }
}
