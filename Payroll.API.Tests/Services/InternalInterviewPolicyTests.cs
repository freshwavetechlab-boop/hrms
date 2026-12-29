using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class InternalInterviewPolicyTests
{
    private static readonly DateTime Now = new(2026, 9, 20, 10, 0, 0, DateTimeKind.Utc);
    private static InternalInterviewContext Context() => new()
    {
        InterviewId = 7, ClientId = 20, PanelUserIds = [4], InterviewStatus = "Scheduled", Result = "Pending",
        Mode = "Virtual", LocationOrLink = InternalInterviewPolicy.InternalDestination,
        TimeZoneId = "UTC", ScheduledStart = Now.AddMinutes(-5), ScheduledEnd = Now.AddMinutes(55)
    };
    private static InternalInterviewSession Session(string status = "Waiting", string mode = "Human") => new()
    {
        InterviewId = 7, RoomId = Guid.NewGuid().ToString("N"), LinkVersion = Guid.NewGuid().ToString("N"),
        LinkExpiresAtUtc = Now.AddHours(2), ConsentAtUtc = Now.AddMinutes(-1), Status = status,
        ConfigurationJson = JsonSerializer.Serialize(new InternalInterviewConfiguration { Mode = mode }),
        TranscriptionConsent = true
    };
    private static AuthUser User(int id, int? clientId, params string[] permissions) => new() { Id = id, ClientId = clientId, IsActive = true, Permissions = [.. permissions] };

    private static InternalInterviewSession Guided()
    {
        var session = Session("Live", "AI");
        session.MediaState = "Ready"; session.Control = "Requested"; session.QuestionsJson = "[{}]";
        session.ConfigurationJson = FrevMeet.Pin(session.ConfigurationJson, new("all"));
        session.ScheduledStartUtc = Context().ScheduledStart; session.ScheduledEndUtc = Context().ScheduledEnd;
        return session;
    }

    [Fact]
    public void Question_request_requires_current_candidate_response_and_both_devices()
    {
        var session = Guided();
        InternalInterviewRepository.VerifyQuestionAccess(session, new(0, false, false, false));
        InternalInterviewRepository.VerifyQuestionAccess(session, new(0, true, true, true));
        foreach (var response in new QuestionAccess[] { new(0,true,true,false), new(0,true,false,true), new(1,true,true,true) })
            Assert.Throws<InternalInterviewException>(() => InternalInterviewRepository.VerifyQuestionAccess(session, response));
        session.Control = "Human";
        Assert.Throws<InternalInterviewException>(() => InternalInterviewRepository.VerifyQuestionAccess(session, new(0,true,true,true)));
    }

    [Fact]
    public void Switches_only_count_in_questions_and_fourth_closes()
    {
        var session = Guided();
        Assert.False(InternalInterviewRepository.CountsAsSwitch(session, null));
        session.Control = "AI";
        Assert.True(InternalInterviewRepository.CountsAsSwitch(session, "session-ai"));
        Assert.False(InternalInterviewRepository.CountsAsSwitch(session, "question-hidden"));
        Assert.True(InternalInterviewRepository.CountsAsSwitch(session, "visibility-visible"));
        Assert.Equal(new[] { "tab-warning", "tab-warning", "tab-warning", "tab-limit-reached" },
            Enumerable.Range(0,4).Select(InternalInterviewRepository.SwitchAction));
        session.Control = "Human";
        Assert.False(InternalInterviewRepository.CountsAsSwitch(session, "visibility-visible"));
    }

    [Fact]
    public void Extension_checks_deadline_revision_and_link_validity()
    {
        var session = Guided();
        Assert.Equal(session.ScheduledEndUtc.AddMinutes(10), InternalInterviewRepository.ExtendedDeadline(Context(), session, new(0,10), Now));
        Assert.Equal(65, InternalInterviewRepository.AvailableExtension(session));
        Assert.Equal(session.ScheduledEndUtc.AddMinutes(37), InternalInterviewRepository.ExtendedDeadline(Context(), session, new(0,37), Now));
        foreach (var request in new InterviewExtension[] { new(1,5), new(0,-10), new(0,0), new(0,66), new(0,int.MaxValue) })
            Assert.Throws<InternalInterviewException>(() => InternalInterviewRepository.ExtendedDeadline(Context(), session, request, Now));
        Assert.Throws<InternalInterviewException>(() => InternalInterviewRepository.ExtendedDeadline(Context(), session, new(0,5), session.ScheduledEndUtc));
        session.LinkExpiresAtUtc = session.ScheduledEndUtc;
        Assert.Throws<InternalInterviewException>(() => InternalInterviewRepository.ExtendedDeadline(Context(), session, new(0,5), Now));
    }

    [Theory]
    [InlineData("Virtual", "https://meet.google.com/test-interview")]
    [InlineData("Virtual", "")]
    [InlineData("Face-to-Face", "Internal HRMS interview")]
    public void External_delivery_disables_old_internal_room_actions(string mode, string destination)
    {
        var context = Context(); context.Mode = mode; context.LocationOrLink = destination;
        Assert.False(InternalInterviewPolicy.UsesFrevoVideo(context));
        var error = Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.RequireOpen(context, Session("Live"), Now));
        Assert.Equal(409, error.StatusCode);
        Assert.Contains("Frevo One is off", error.Message);
        foreach (var action in new[] { "start", "ai", "human" })
            Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.Transition(context, Session("Live", "Hybrid"), action, Now));
        Assert.Equal("Cancelled", InternalInterviewPolicy.Transition(context, Session("Live"), "cancel", Now));
    }

    [Fact]
    public void Disabled_user_cannot_reuse_existing_interview_permissions()
    {
        var user = User(4, 20, "recruitment.interview.schedule", "recruitment.interview.panel"); user.IsActive = false;
        Assert.False(InternalInterviewPolicy.CanAccess(user, Context())); Assert.False(InternalInterviewPolicy.CanManage(user));
    }

    [Theory]
    [InlineData(4, 20, "recruitment.interview.panel", true)]
    [InlineData(5, 20, "recruitment.interview.panel", false)]
    [InlineData(4, 21, "recruitment.interview.panel", false)]
    [InlineData(4, 21, "recruitment.manage", false)]
    [InlineData(4, 20, "client.users.manage", false)]
    [InlineData(4, 20, "payroll.run", false)]
    [InlineData(5, 20, "recruitment.interview.schedule", true)]
    public void Access_requires_domain_permission_panel_assignment_and_same_client(int id, int client, string permission, bool expected) =>
        Assert.Equal(expected, InternalInterviewPolicy.CanAccess(User(id, client, permission), Context()));

    [Fact]
    public void Global_scheduler_can_access_without_becoming_a_candidate_or_skipping_scope_for_client_users() =>
        Assert.True(InternalInterviewPolicy.CanAccess(User(9, null, "recruitment.interview.schedule"), Context()));

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Connection_report_requires_a_consented_live_room_and_cannot_claim_identity_or_time(bool candidate)
    {
        var session = Session("Live");
        var access = new InterviewAccess(Context(), session, candidate ? null : User(4, 20, "recruitment.interview.panel"));
        var report = new InterviewEventInput(Guid.NewGuid().ToString(), "media-connected", "");
        void Validate(InterviewEventInput input) => InternalInterviewPolicy.ValidateClientEvent(access, input, Now);
        Assert.Throws<InternalInterviewException>(() => Validate(report));
        session.MediaState = "Ready";
        Validate(report);
        Assert.Throws<InternalInterviewException>(() => Validate(report with { Text = "panel-1" }));
        Assert.Throws<InternalInterviewException>(() => Validate(report with { OffsetMs = 5 }));
        Assert.Throws<InternalInterviewException>(() => Validate(report with { Kind = "media-presence" }));
        session.ConsentAtUtc = null;
        Assert.Throws<InternalInterviewException>(() => Validate(report));
    }

    [Theory]
    [InlineData("candidate", "ACTIVE", "candidate")]
    [InlineData("panel-4", "2", "panel:4")]
    [InlineData("panel-4", "JOINING", null)]
    [InlineData("panel-4", "JOINED", null)]
    [InlineData("panel-4", "DISCONNECTED", null)]
    [InlineData("recorder", "ACTIVE", null)]
    [InlineData("panel-04", "ACTIVE", null)]
    public void Roster_saves_only_active_seats_once_per_connection(string identity, string state, string? actor)
    {
        var row = JsonSerializer.SerializeToElement(new { identity, state, sid = "PA_first", metadata = "private" });
        var seen = Payroll.API.Repositories.InternalInterviewRepository.ActiveParticipant(row, Now);
        Assert.Equal(actor, seen?.Actor);
        if (actor is null) return;
        Assert.Equal(seen!.Value.Key, Payroll.API.Repositories.InternalInterviewRepository.ActiveParticipant(row, Now.AddSeconds(15))!.Value.Key);
        var rejoin = JsonSerializer.SerializeToElement(new { identity, state, sid = "PA_second" });
        Assert.NotEqual(seen.Value.Key, Payroll.API.Repositories.InternalInterviewRepository.ActiveParticipant(rejoin, Now)!.Value.Key);
        Assert.Contains("participant_observed", seen.Value.Text);
        Assert.DoesNotContain("private", seen.Value.Text);
    }

    [Fact]
    public void Start_requires_consent_and_a_waiting_candidate()
    {
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.Transition(Context(), Session("Scheduled"), "start", Now));
        var session = Session(); session.ConsentAtUtc = null;
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.Transition(Context(), session, "start", Now));
        Assert.Equal("Live", InternalInterviewPolicy.Transition(Context(), Session(), "start", Now));
    }

    [Fact]
    public void Session_completion_never_changes_hiring_result_or_scheduled_interview()
    {
        var context = Context();
        Assert.Equal("Completed", InternalInterviewPolicy.Transition(context, Session("Live"), "complete", Now));
        Assert.Equal("Pending", context.Result); Assert.Equal("Scheduled", context.InterviewStatus);
    }

    [Theory]
    [InlineData("Completed")]
    [InlineData("Cancelled")]
    [InlineData("No Show")]
    public void Ended_sessions_cannot_restart_or_take_commands(string status) =>
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.Transition(Context(), Session(status), "start", Now));

    [Fact]
    public void No_show_is_not_rejection_and_requires_elapsed_schedule()
    {
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.Transition(Context(), Session(), "no-show", Now));
        Assert.Equal("No Show", InternalInterviewPolicy.Transition(Context(), Session(), "no-show", Now.AddHours(2)));
        var live = Session(); live.StartedAtUtc = Now;
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.Transition(Context(), live, "no-show", Now.AddHours(2)));
    }

    [Fact]
    public void Hybrid_control_is_explicit_and_does_not_enable_ai_for_human_only()
    {
        Assert.Equal("Live", InternalInterviewPolicy.Transition(Context(), Session("Live", "Hybrid"), "ai", Now));
        Assert.Equal("Live", InternalInterviewPolicy.Transition(Context(), Session("Live", "Hybrid"), "human", Now));
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.Transition(Context(), Session("Live"), "ai", Now));
    }

    [Fact]
    public void Joining_uses_interview_timezone_not_server_local_time()
    {
        var context = Context(); context.TimeZoneId = "Asia/Kolkata";
        context.ScheduledStart = new(2026, 9, 20, 15, 30, 0); context.ScheduledEnd = context.ScheduledStart.AddHours(1);
        Assert.Equal("Live", InternalInterviewPolicy.Transition(context, Session(), "start", Now));
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.Transition(context, Session(), "start", Now.AddHours(-1)));
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ScheduleUtc(Now, "not-a-zone"));
    }

    [Fact]
    public void Recording_and_transcription_have_separate_explicit_versioned_consent()
    {
        var session = Session(); session.ConfigurationJson = "{\"recordingEnabled\":true,\"transcriptionEnabled\":true}";
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateConsent(session, new(false, true, InternalInterviewPolicy.ConsentNoticeVersion)));
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateConsent(session, new(true, false, InternalInterviewPolicy.ConsentNoticeVersion)));
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateConsent(session, new(true, true, "old-notice")));
        InternalInterviewPolicy.ValidateConsent(session, new(true, true, InternalInterviewPolicy.ConsentNoticeVersion));
    }

    [Fact]
    public void Ai_configuration_requires_question_bank_and_transcription()
    {
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateConfiguration(new() { Mode = "AI" }));
        InternalInterviewPolicy.ValidateConfiguration(new() { Mode = "AI", TranscriptionEnabled = true, QuestionIds = [1] });
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateConfiguration(new() { QuestionIds = [1, 1] }));
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateConfiguration(new() { MaxQuestions = 1000 }));
    }

    [Fact]
    public void Candidate_cannot_add_review_notes_questions_or_automated_decisions()
    {
        var access = new InterviewAccess(Context(), Session("Live"), null);
        foreach (var kind in new[] { "note", "question", "analysis", "reject", "score", "honesty", "gaze" })
            Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateClientEvent(access, new(Guid.NewGuid().ToString(), kind, "text", 1), Now));
        InternalInterviewPolicy.ValidateClientEvent(access, new(Guid.NewGuid().ToString(), "answer", "Work evidence", 1), Now);
    }

    [Fact]
    public void Browser_events_are_allowlisted_payload_free_self_reported_evidence()
    {
        var access = new InterviewAccess(Context(), Session("Live"), null);
        foreach (var kind in InternalInterviewPolicy.BrowserEvents)
            InternalInterviewPolicy.ValidateClientEvent(access, new(Guid.NewGuid().ToString(), kind, ""), Now);
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateClientEvent(access, new(Guid.NewGuid().ToString(), "paste", "private clipboard contents"), Now));
        var panel = access with { User = User(4, 20, "recruitment.interview.panel") };
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateClientEvent(panel, new(Guid.NewGuid().ToString(), "blur", ""), Now));
        Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateClientEvent(panel, new(Guid.NewGuid().ToString(), "answer", "impersonated", 1), Now));
    }

    [Fact]
    public void Candidate_projection_excludes_future_questions_rubrics_revocation_state_and_signing_secrets()
    {
        var session = Session(); session.QuestionsJson = "[{\"question\":\"private next question\",\"evaluationCriteria\":\"private rubric\"}]";
        var view = JsonSerializer.Serialize(InternalInterviewEndpoints.View(new(Context(), session, null)));
        Assert.DoesNotContain("private", view); Assert.DoesNotContain(session.LinkVersion, view); Assert.DoesNotContain(session.RoomId, view);
    }

    [Fact]
    public void Candidate_link_is_bound_expiring_tamper_resistant_and_kept_out_of_querystring()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["InternalInterviews:PublicPortalBaseUrl"] = "https://hrms.example.invalid" }).Build();
        var links = new InternalInterviewLinks(new EphemeralDataProtectionProvider(), config, new TestTime(Now));
        var session = Session(); var link = new Uri(links.Create(session).Url);
        Assert.Equal("", link.Query); Assert.Equal("/interview/7", link.AbsolutePath);
        var token = Uri.UnescapeDataString(link.Fragment["#access=".Length..]);
        Assert.Equal(7, links.Read(token).InterviewId);
        Assert.Equal(session.LinkVersion, links.Read(token).LinkVersion);
        Assert.Throws<InternalInterviewException>(() => links.Read(token[..^8] + "changed"));
        session.LinkExpiresAtUtc = Now.AddMinutes(-1);
        var expired = new Uri(links.Create(session).Url);
        Assert.Throws<InternalInterviewException>(() => links.Read(Uri.UnescapeDataString(expired.Fragment["#access=".Length..])));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Livekit_grant_is_room_scoped_short_lived_and_has_no_admin_or_record_permission(bool support)
    {
        var room = Guid.NewGuid().ToString("N");
        var token = InternalInterviewTransport.CreateToken("test-key", "synthetic-test-secret-not-for-deployment", room, support ? "employee" : "candidate", new(Now), TimeSpan.FromMinutes(2), false, supportCall: support);
        var payload = token.Split('.')[1].Replace('-', '+').Replace('_', '/');
        using var json = JsonDocument.Parse(Convert.FromBase64String(payload.PadRight((payload.Length + 3) / 4 * 4, '=')));
        var root = json.RootElement; var grants = root.GetProperty("video");
        Assert.Equal(room, grants.GetProperty("room").GetString());
        Assert.True(grants.GetProperty("roomJoin").GetBoolean());
        Assert.Equal(support ? new[] { "microphone", "screen_share" } : new[] { "camera", "microphone" },
            grants.GetProperty("canPublishSources").EnumerateArray().Select(value => value.GetString()).ToArray());
        Assert.False(grants.TryGetProperty("roomAdmin", out _)); Assert.False(grants.TryGetProperty("roomCreate", out _));
        Assert.False(grants.TryGetProperty("roomRecord", out _)); Assert.False(grants.GetProperty("canPublishData").GetBoolean());
        Assert.Equal(new DateTimeOffset(Now).AddMinutes(2).ToUnixTimeSeconds(), root.GetProperty("exp").GetInt64());
    }

    [Theory]
    [InlineData("candidate")]
    [InlineData("panel-42")]
    public void Consented_interview_tools_allow_presenting_and_in_room_data_only(string identity)
    {
        var room = Guid.NewGuid().ToString("N");
        var token = InternalInterviewTransport.CreateToken("test-key", "synthetic-test-secret-not-for-deployment",
            room, identity, new(Now), TimeSpan.FromMinutes(2), false, participantName: "Test", interviewTools: true);
        var payload = token.Split('.')[1].Replace('-', '+').Replace('_', '/');
        using var json = JsonDocument.Parse(Convert.FromBase64String(payload.PadRight((payload.Length + 3) / 4 * 4, '=')));
        var root = json.RootElement;
        var grants = root.GetProperty("video");
        Assert.Equal("Test", root.GetProperty("name").GetString());
        Assert.Equal(identity, root.GetProperty("sub").GetString());
        Assert.Equal(room, grants.GetProperty("room").GetString());
        Assert.Equal(new[] { "camera", "microphone", "screen_share", "screen_share_audio" },
            grants.GetProperty("canPublishSources").EnumerateArray().Select(value => value.GetString()).ToArray());
        Assert.True(grants.GetProperty("canPublishData").GetBoolean());
        Assert.False(grants.GetProperty("canUpdateOwnMetadata").GetBoolean());
        Assert.False(grants.TryGetProperty("roomRecord", out _));
        Assert.False(grants.TryGetProperty("roomAdmin", out _));
    }

    private sealed class TestTime(DateTime now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => new(now);
    }
}
