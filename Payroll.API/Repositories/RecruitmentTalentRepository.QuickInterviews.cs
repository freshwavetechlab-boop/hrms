using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    internal static bool MatchesQuickIdentity(RecruitmentCandidate profile, string email, string phone)
    {
        var savedEmail = NormalizeEmail(profile.Email);
        var savedPhone = NormalizePhone(profile.Phone);
        return profile.ProfileStatus == "Active" && (email.Length > 0 || phone.Length > 0)
            && (email.Length == 0 || email == savedEmail)
            && (phone.Length == 0 || phone == savedPhone);
    }

    private static async Task MarkClosedRoomsAsync(MySqlConnection db, List<RecruitmentInterview> rows)
    {
        var rooms = rows.Where(r => r.Mode == "Virtual" && r.LocationOrLink == InternalInterviewPolicy.InternalDestination).ToList();
        if (rooms.Count == 0) return;
        var now = DateTime.UtcNow;
        foreach (var room in rooms)
        {
            room.RoomClosed = InternalInterviewPolicy.Terminal(room.Status);
            try
            {
                room.RoomEndsAtUtc = InternalInterviewPolicy.ScheduleUtc(room.ScheduledEnd, room.TimeZoneId);
                room.RoomClosed |= room.RoomEndsAtUtc <= now;
            }
            catch (InternalInterviewException) { /* Keep invalid legacy schedules accessible for correction. */ }
        }
        var ids = rooms.Where(r => !r.RoomClosed).Select(r => r.Id).ToArray();
        if (ids.Length == 0 || !await db.ExecuteScalarAsync<bool>(
            "SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='recruitment_internal_interview_sessions')")) return;
        var sessions = (await db.QueryAsync<InternalInterviewSession>(@"SELECT InterviewId, Status, MediaState, ScheduledEndUtc
FROM recruitment_internal_interview_sessions WHERE InterviewId IN @Ids", new { Ids = ids })).ToDictionary(s => s.InterviewId);
        foreach (var room in rooms)
            if (sessions.TryGetValue(room.Id, out var session)) ApplyRoomStatus(room, session, now);
    }

    internal static void ApplyRoomStatus(RecruitmentInterview room, InternalInterviewSession session, DateTime now)
    {
        room.RoomClosed |= InternalInterviewPolicy.Terminal(session.Status) || session.MediaState is "Closing" or "Closed" or "Purged";
        // A rescheduled slot may still have an older session awaiting a schedule reset.
        if (room.RoomClosed || session.ScheduledEndUtc != room.RoomEndsAtUtc || room.RoomEndsAtUtc <= now) return;
        room.RoomStatus = session.Status;
    }

    // A panel vote never records a hiring decision. A failed/abandoned room with
    // no feedback can still be retried. Keep a separate decision per application.
    internal static string RoundBlock(RecruitmentInterview? last)
    {
        if (last is null) return "";
        if (last.Result == "Rejected") return "The final decision for this application is Rejected.";
        if (last.Status is "Scheduled" or "Rescheduled" && last.HasPanelFeedback)
            return "Panel feedback received. Ask the decision approver to record the final result before scheduling another round.";
        return "";
    }

    internal static void FillQuickSchedule(RecruitmentInterviewSchedulingContext context, IEnumerable<RecruitmentInterview> history)
    {
        var previous = history.Where(r => !r.IsStandalone && r.Status is not ("Cancelled" or "No Show")).OrderByDescending(r => r.Id).ToList();
        var active = previous.FirstOrDefault(r => r.Status is "Scheduled" or "Rescheduled" && !r.RoomClosed);
        if (active is not null)
        {
            context.ActiveInterviewId = active.Id;
            context.ActiveInternalRoom = active.Mode == "Virtual" && active.LocationOrLink == InternalInterviewPolicy.InternalDestination;
            context.SchedulingMessage = $"{active.RoundCode} is already scheduled. Use the existing interview to join or change the time.";
            return;
        }
        var block = RoundBlock(previous.FirstOrDefault());
        if (block.Length > 0)
        {
            context.SchedulingMessage = block;
            return;
        }
        if (context.RoundPlan is not null)
        {
            if (!context.RoundPlan.Rounds.Any(r => r.CanSchedule))
                context.SchedulingMessage = "No configured round is available. Check the previous round’s feedback and decision.";
            return;
        }
        var number = previous.Count + 1;
        while (previous.Any(r => string.Equals(r.RoundCode, $"Round {number}", StringComparison.OrdinalIgnoreCase))) number++;
        context.RoundCode = $"Round {number}";
    }

    private static async Task<List<RecruitmentInterview>> QuickHistoryAsync(MySqlConnection db, params long[] applicationIds)
    {
        var history = (await db.QueryAsync<RecruitmentInterview>(@"SELECT i.Id,i.ApplicationId,i.RoundCode,i.Status,i.Result,i.Mode,i.LocationOrLink,i.TimeZoneId,i.ScheduledEnd,
EXISTS(SELECT 1 FROM recruitment_interview_feedback feedback WHERE feedback.InterviewId=i.Id) HasPanelFeedback
FROM recruitment_interviews i WHERE i.ApplicationId IN @Ids AND i.IsStandalone=FALSE AND i.Mode<>'TestMeeting'
AND Status NOT IN ('Cancelled','No Show')", new { Ids = applicationIds })).ToList();
        await MarkClosedRoomsAsync(db, history);
        return history;
    }
}
