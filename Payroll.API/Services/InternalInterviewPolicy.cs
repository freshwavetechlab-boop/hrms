using Payroll.API.Models;

namespace Payroll.API.Services;

public static class InternalInterviewPolicy
{
    public const string ConsentNoticeVersion = "internal-interview-v1";
    public const string InternalDestination = "Internal HRMS interview";
    public static bool UsesFrevoVideo(InternalInterviewContext context) => context.Mode == "Virtual" && context.LocationOrLink == InternalDestination;
    public static readonly string[] BrowserEvents = ["focus", "blur", "visibility-hidden", "visibility-visible", "fullscreen-exit", "camera-off", "camera-on", "microphone-off", "microphone-on", "device-disconnected", "connection-lost", "reconnected", "copy", "paste", "page-exit", "page-reload",
        "question-hidden", "question-window", "screen-on", "screen-off", "screen-window", "screen-tab", "screen-monitor", "window-resized",
        "screen-blocked-tab", "screen-blocked-window", "screen-blocked-unverified",
        "frame-empty", "frame-multiple", "frame-single", "frame-offset", "frame-centered",
        "frame-check-on", "frame-check-off", "frame-unavailable"];
    public static bool Has(AuthUser user, params string[] permissions) => user.IsActive && permissions.Any(p => user.Permissions.Contains(p, StringComparer.OrdinalIgnoreCase));
    public static bool CanManage(AuthUser user) => Has(user, "recruitment.interview.schedule", "recruitment.manage", "settings.manage");
    public static bool CanAccess(AuthUser user, InternalInterviewContext context) =>
        (!user.ClientId.HasValue || user.ClientId == context.ClientId)
        && (IsSuperAdmin(user) || CanManage(user) || (Has(user, "recruitment.interview.panel") && context.PanelUserIds.Contains(user.Id)));
    internal static bool IsSuperAdmin(AuthUser user) => user.IsActive && user.ClientId is null
        && user.Roles.Contains("super_admin", StringComparer.OrdinalIgnoreCase);
    public static bool Terminal(string status) => status is "Completed" or "Cancelled" or "No Show";

    public static bool CanResetUnstartedSchedule(InternalInterviewContext context, InternalInterviewSession session, DateTime now) =>
        session.StartedAtUtc is null && session.MediaState == "None" && session.Status != "Completed" && session.RetainUntilUtc > now
        && !Terminal(context.InterviewStatus) && ScheduleUtc(context.ScheduledEnd, context.TimeZoneId) > now
        && (session.ScheduledStartUtc != ScheduleUtc(context.ScheduledStart, context.TimeZoneId) || session.ScheduledEndUtc != ScheduleUtc(context.ScheduledEnd, context.TimeZoneId));

    public static void ValidateConfiguration(InternalInterviewConfiguration value, int privateCount = 0)
    {
        Require(value.Mode is "Human" or "AI" or "Hybrid", "Select Human, AI or Hybrid interview mode.");
        Require(value.QuestionFormat is "Open" or "MCQ" or "Mixed", "Choose open-ended, MCQ only or mixed questions.");
        Require(value.QuestionFormat != "Mixed" || value.MaxQuestions >= 2, "A mixed interview needs at least two questions.");
        Require(SupportedDifficulty(value.Difficulty), "Select a supported difficulty.");
        Require(value.Language is "en" or "hi", "Select English or Hindi.");
        Require(value.MaxQuestions is >= 1 and <= 40, "Maximum questions must be between 1 and 40.");
        Require(value.AnswerSeconds is >= 15 and <= 900, "Answer duration must be between 15 and 900 seconds.");
        Require(value.FollowUpLimit is >= 0 and <= 3, "Follow-up limit must be between 0 and 3.");
        Require(value.QuestionIds is not null && value.QuestionIds.Count <= 40 && value.QuestionIds.All(id => id > 0)
            && value.QuestionIds.Distinct().Count() == value.QuestionIds.Count, "Choose at most 40 distinct questions.");
        Require(!value.RoomTranscriptEnabled || value.TranscriptionEnabled, "A room transcript requires transcription consent.");
        Require(privateCount == 0 || (privateCount > 0 && value.Mode != "Human"
            && privateCount + value.QuestionIds!.Count <= value.MaxQuestions), "Include all round questions within the AI interview limit.");
        Require(value.Mode == "Human" || ((value.QuestionIds!.Count > 0 || privateCount > 0) && value.TranscriptionEnabled), "AI/hybrid interviews require a question set and consent to saving answers for review.");
    }

    internal static void ValidateQuestionFormat(InternalInterviewConfiguration config, IReadOnlyList<InterviewQuestion> questions)
    {
        if (config.Mode == "Human") return;
        foreach (var q in questions)
        {
            ValidateChoiceSet(q);
            ValidateWeight(q);
        }
        var included = questions.Take(config.MaxQuestions).ToArray();
        var mcqs = included.Count(q => q.QuestionType == "MCQ");
        Require(config.QuestionFormat switch
        {
            "Open" => questions.All(q => q.QuestionType == "Open"),
            "MCQ" => questions.Count > 0 && questions.All(q => q.QuestionType == "MCQ"),
            "Mixed" => mcqs > 0 && mcqs < included.Length,
            _ => false
        }, "Match the selected question format. Mixed interviews need both question types within the question limit.");
        if (config.QuestionFormat == "MCQ") config.FollowUpLimit = 0;
    }

    internal static string[] NormalizeChoices(string[]? options, int? correct, int errorCode = 400)
    {
        if (options is not { Length: 4 } || correct is not (>= 0 and <= 3) ||
            options.Any(x => string.IsNullOrWhiteSpace(x) || x.Trim().Length > 300 || x.Trim().Any(char.IsControl)))
            throw new InternalInterviewException(errorCode, "Provide four choices of up to 300 characters and select one correct answer.");
        var clean = options.Select(x => x.Trim()).ToArray();
        Require(clean.DistinctBy(Repositories.InternalInterviewRepository.QuestionIdentity).Count() == 4,
            "Each choice must be different.", errorCode);
        return clean;
    }

    private static void ValidateChoiceSet(InterviewQuestion question)
    {
        question.Options ??= [];
        if (question.QuestionType == "MCQ")
        {
            question.Options = NormalizeChoices(question.Options, question.CorrectOptionIndex);
            Require(string.IsNullOrWhiteSpace(question.FollowUpInstructions), "Multiple-choice questions cannot have follow-ups.");
        }
        else Require(question.QuestionType == "Open" && question.Options.Length == 0 && question.CorrectOptionIndex is null,
            "Only multiple-choice questions can include choices or an answer key.");
    }

    private static void ValidateWeight(InterviewQuestion question) =>
        Require(question.QuestionWeight is >= 1 and <= 100, "Use a whole question weight between 1 and 100.");

    public static void ValidateQuestion(InterviewQuestion question, bool roomOnly = false)
    {
        ValidateWeight(question);
        ValidateChoiceSet(question);
        Require(roomOnly || (question.Id >= 0 && question.RoundVersion is null && question.Approach is null && question.EvidenceSource is null),
            "Private interview questions cannot be saved to the shared job bank.");
        Require(question.ClientId > 0 && question.PositionId > 0, "A client and position are required.");
        Require(!string.IsNullOrWhiteSpace(question.Skill) && question.Skill.Length <= 120, "Enter a skill of at most 120 characters.");
        Require(!string.IsNullOrWhiteSpace(question.Question) && question.Question.Length <= 2000, "Enter a question of at most 2000 characters.");
        Require(!string.IsNullOrWhiteSpace(question.EvaluationCriteria) && question.EvaluationCriteria.Length <= 3000, "Enter evaluation criteria of at most 3000 characters.");
        Require(question.FollowUpInstructions is not null && question.FollowUpInstructions.Length <= 1500, "Follow-up instructions are too long.");
        Require(question.FollowUpInstructions!.Split('\n', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).Length <= 3, "Enter at most three approved follow-up questions, one per line.");
        Require(SupportedDifficulty(question.Difficulty), "Select a supported difficulty.");
        Require(question.Language is "en" or "hi", "Select English or Hindi.");
    }

    public static bool SupportedDifficulty(string difficulty) => difficulty is "Beginner" or "Intermediate" or "Advanced" or "Expert";

    public static DateTime ScheduleUtc(DateTime value, string timeZoneId)
    {
        try { return TimeZoneInfo.ConvertTimeToUtc(DateTime.SpecifyKind(value, DateTimeKind.Unspecified), TimeZoneInfo.FindSystemTimeZoneById(timeZoneId)); }
        catch (Exception error) when (error is TimeZoneNotFoundException or InvalidTimeZoneException or ArgumentException)
        { throw new InternalInterviewException(422, "The interview schedule time zone/time is invalid. Update the existing schedule first."); }
    }

    public static void RequireOpen(InternalInterviewContext context, InternalInterviewSession session, DateTime now)
    {
        Require(UsesFrevoVideo(context), "Interview with Frevo One is off for this schedule. Use the meeting details supplied by HR.", 409);
        Require(!Terminal(context.InterviewStatus) && !Terminal(session.Status), "This interview session is closed.", 409);
        Require(session.LinkExpiresAtUtc > now, "This interview access has expired. Ask HR for a new link.", 410);
        Require(now < ScheduleUtc(context.ScheduledEnd, context.TimeZoneId), "The scheduled interview duration has ended.", 409);
        // Any change to the original schedule invalidates the old consented room.
        Require(session.ScheduledEndUtc == default || (session.ScheduledStartUtc == ScheduleUtc(context.ScheduledStart, context.TimeZoneId)
            && session.ScheduledEndUtc == ScheduleUtc(context.ScheduledEnd, context.TimeZoneId)), "The schedule changed. HR must configure a new internal session/link.", 409);
    }

    internal static DateTime? JoinDeadline(InternalInterviewContext context, InternalInterviewSession session, DateTime now)
    {
        if (!InterviewGuestLobby.Ready(session)) return null;
        try
        {
            RequireOpen(context, session, now);
            var end = ScheduleUtc(context.ScheduledEnd, context.TimeZoneId);
            return DateTime.SpecifyKind(end < session.LinkExpiresAtUtc ? end : session.LinkExpiresAtUtc, DateTimeKind.Utc);
        }
        catch (InternalInterviewException) { return null; }
    }

    public static void ValidateConsent(InternalInterviewSession session, InterviewConsent consent)
    {
        Require(consent.NoticeVersion == ConsentNoticeVersion, "Review the current consent notice before joining.");
        Require(!session.Configuration.RecordingEnabled || consent.Recording, "Recording consent is required for this configured session; contact HR for an alternative.");
        Require(!session.Configuration.RoomTranscriptEnabled || (consent.RoomTranscript && consent.Transcription),
            "Review the room transcription notice before joining.", 403);
        Require(!session.Configuration.TranscriptionEnabled || consent.Transcription, "Transcription consent is required for this configured session; contact HR for an alternative.");
    }

    public static string Transition(InternalInterviewContext context, InternalInterviewSession session, string action, DateTime now)
    {
        Require(!Terminal(session.Status), "This session has already ended.", 409);
        Require(!Terminal(context.InterviewStatus), "The original interview is already closed.", 409);
        if (action is "start" or "ai" or "human") RequireOpen(context, session, now);
        switch (action)
        {
            case "start":
                Require(session.Status == "Waiting" && session.ConsentAtUtc.HasValue, "The candidate must consent and enter the waiting room first.", 409);
                Require(now >= ScheduleUtc(context.ScheduledStart, context.TimeZoneId).AddMinutes(-30)
                    && now <= ScheduleUtc(context.ScheduledEnd, context.TimeZoneId), "The interview is outside its scheduled joining window.", 409);
                Require(session.LinkExpiresAtUtc > now, "Issue a new candidate link before starting.", 410);
                return "Live";
            case "complete": Require(session.Status == "Live", "Only a live session can be completed.", 409); return "Completed";
            case "cancel": return "Cancelled";
            case "no-show":
                Require(session.StartedAtUtc is null && now > ScheduleUtc(context.ScheduledEnd, context.TimeZoneId), "No Show is available only after the scheduled end, when no session started.", 409);
                return "No Show";
            case "ai":
                Require(session.Status == "Live" && session.Configuration.Mode is "AI" or "Hybrid", "AI control is unavailable for this session.", 409); return "Live";
            case "human": Require(session.Status == "Live", "Start the interview before changing control.", 409); return "Live";
            default: throw new InternalInterviewException(400, "Unknown session action.");
        }
    }

    public static void ValidateClientEvent(InterviewAccess access, InterviewEventInput input, DateTime now)
    {
        Require(Guid.TryParse(input.EventKey, out _), "A valid event idempotency key is required.");
        Require(input.Text is not null && input.Text.Length <= 8000, "Event text exceeds the 8000-character limit.");
        Require(input.OffsetMs is null or >= 0 and <= 86_400_000, "Invalid event timestamp.");
        RequireOpen(access.Context, access.Session, now);
        if (input.Kind == "media-connected")
        {
            Require(access.Session.Status == "Live" && access.Session.MediaState == "Ready"
                && access.Session.ConsentAtUtc.HasValue, "The media room is not live.", 409);
            Require(input.Text!.Length == 0 && input.QuestionEventId is null && input.OffsetMs is null,
                "Connection reports cannot contain participant or timing data.");
            return;
        }
        if (BrowserEvents.Contains(input.Kind, StringComparer.Ordinal))
        {
            Require(access.IsCandidate && access.Session.ConsentAtUtc.HasValue, "Only a consented candidate may submit browser events.", 403);
            if (input.Kind.StartsWith("frame-", StringComparison.Ordinal))
                Require(access.Session.Status == "Live" && access.Session.TranscriptionConsent
                    && access.Session.Configuration.Mode is "AI" or "Hybrid" && access.Session.Control == "AI",
                    "Framing reports are limited to guided questions.", 403);
            Require(input.Text!.Length == 0 && input.QuestionEventId is null, "Browser evidence must not contain clipboard contents or arbitrary payloads.");
            return;
        }
        Require(access.Session.Status == "Live", "The interview is not live.", 409);
        Require(input.Kind is "answer" or "question" or "note", "Unsupported event type.");
        Require(!string.IsNullOrWhiteSpace(input.Text), "Enter event text.");
        if (access.IsCandidate)
            Require(input.Kind == "answer" && input.QuestionEventId is > 0, "Candidates may answer only an existing interview question.", 403);
        else
            Require(input.Kind is "question" or "note", "Panel members cannot impersonate a candidate answer.", 403);
    }

    public static void Require(bool condition, string message, int status = 400)
    {
        if (!condition) throw new InternalInterviewException(status, message);
    }
}
