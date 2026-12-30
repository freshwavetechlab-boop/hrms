using System.Text.Json;
using Payroll.API.Models;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

public sealed partial class InternalInterviewTransport(IConfiguration configuration, IHttpClientFactory clients, TimeProvider time,
    FrevMeetSettingsStore? settings = null)
{
    private InternalInterviewOptions Options => InternalInterviewOptions.Read(configuration);
    private Task<InternalInterviewOptions> OptionsAsync(CancellationToken ct) =>
        settings?.RuntimeAsync(ct) ?? Task.FromResult(Options);

    internal async Task<InternalInterviewOptions> SupportOptionsAsync(CancellationToken ct, bool admin = false)
    {
        var options = await OptionsAsync(ct);
        Require(!options.DrainMode, "Support calls are paused for maintenance.", 503);
        Require(!(admin ? options.Paused.Admin : options.Paused.Ess), "This calling channel is paused in AI Integration.", 503);
        Require(options.SupportRelay != null, "Configure the relay in Security → Integrations → AI Integration → FrevDesk calling.", 503);
        options.SupportRelay!.ValidateEndpoints(configuration);
        Require(options.RelaySecret.Length >= 32, "Configure the relay signing secret for FrevDesk.", 503);
        return options;
    }

    internal Task<RelayGrant> RelayGrantAsync(InternalInterviewOptions options, string room, string participant,
        string origin, CancellationToken ct) =>
        options.SupportRelay!.IssueAsync(clients, options.RelaySecret, room, participant, origin, ct);

    public async Task<object> JoinAsync(InterviewAccess access, CancellationToken ct, string? origin = null)
    {
        RequireOpen(access.Context, access.Session, time.GetUtcNow().UtcDateTime);
        Require(access.Session.Status == "Live" && access.Session.ConsentAtUtc.HasValue, "Wait for the panel to start the consented session.", 409);
        Require(access.Session.MediaState == "Ready", "The media room is not ready. Check the visible media status and retry.", 409);
        Require(time.GetUtcNow().UtcDateTime < ScheduleUtc(access.Context.ScheduledEnd, access.Context.TimeZoneId), "The scheduled interview duration has ended.", 409);
        var identity = access.IsCandidate ? "candidate" : $"panel-{access.User!.Id}";
        var name = access.IsCandidate ? access.Context.CandidateName : access.User!.DisplayName;
        return await MeetGrantAsync(FrevMeet.Required(access.Session.ConfigurationJson), access.Session.RoomId,
            access.Session.ScheduledEndUtc, identity, name, origin, ct, capture: MeetingCapture.For(access.Session));
    }

    public async Task<JsonElement> CreateRoomAsync(InternalInterviewSession session, int panelCount, CancellationToken ct)
    {
        Require(session.Status == "Live" && session.ConsentAtUtc.HasValue, "Only a consented live interview may open a room.", 409);
        Require(session.ScheduledEndUtc > time.GetUtcNow().UtcDateTime, "The media room cannot start after its scheduled end.", 409);
        Require(panelCount <= 14, "FrevMeet supports at most 15 participants.", 409);
        var meet = FrevMeet.Required(session.ConfigurationJson);
        var capture = MeetingCapture.For(session);
        return await meet.ControlAsync(clients, configuration, (await OptionsAsync(ct)).RelaySecret, session.RoomId,
            "open", ct, session.ScheduledEndUtc, 15, capture: capture);
    }
}
