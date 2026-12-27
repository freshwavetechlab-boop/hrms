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
            try { room.RoomClosed = InternalInterviewPolicy.Terminal(room.Status) ||
                InternalInterviewPolicy.ScheduleUtc(room.ScheduledEnd, room.TimeZoneId) <= now; }
            catch (InternalInterviewException) { /* Keep invalid legacy schedules accessible for correction. */ }
        }
        var ids = rooms.Where(r => !r.RoomClosed).Select(r => r.Id).ToArray();
        if (ids.Length == 0 || !await db.ExecuteScalarAsync<bool>(
            "SELECT EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='recruitment_internal_interview_sessions')")) return;
        var closed = (await db.QueryAsync<long>(@"SELECT InterviewId FROM recruitment_internal_interview_sessions
WHERE InterviewId IN @Ids AND (Status IN ('Completed','Cancelled','No Show') OR MediaState IN ('Closing','Closed','Purged'))", new { Ids = ids })).ToHashSet();
        foreach (var room in rooms) room.RoomClosed |= closed.Contains(room.Id);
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
        var history = (await db.QueryAsync<RecruitmentInterview>(@"SELECT Id,ApplicationId,RoundCode,Status,Mode,LocationOrLink,TimeZoneId,ScheduledEnd
FROM recruitment_interviews WHERE ApplicationId IN @Ids AND IsStandalone=FALSE AND Mode<>'TestMeeting'
AND Status NOT IN ('Cancelled','No Show')", new { Ids = applicationIds })).ToList();
        await MarkClosedRoomsAsync(db, history);
        return history;
    }
}
