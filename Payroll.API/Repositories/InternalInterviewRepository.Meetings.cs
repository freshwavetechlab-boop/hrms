using System.Net.Mail;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

public sealed partial class InternalInterviewRepository
{
    // A standalone schedule owns its own room. Never attach a candidate, hiring decision or interviewer calendar.
    private const string MeetingFields = "SELECT i.Id,i.RoundCode Title,s.RoomId,s.LinkVersion,s.ConfigurationJson,s.ScheduledStartUtc StartUtc,s.ScheduledEndUtc EndUtc ";
    private const string MeetingScope = """
        FROM recruitment_interviews i JOIN recruitment_internal_interview_sessions s ON s.InterviewId=i.Id
        JOIN clients c ON c.Id=i.DirectClientId AND c.IsActive=1 AND LOWER(TRIM(c.Code))='test'
        WHERE i.ApplicationId=0 AND i.IsStandalone=1 AND i.Mode='TestMeeting' AND i.Status='Scheduled'
          AND s.Control='Meeting' AND s.Status IN ('Scheduled','Live') AND s.MediaState='Ready'
          AND s.LinkExpiresAtUtc>@Now AND s.ScheduledEndUtc>@Now
        """;

    internal static bool CanScheduleMeeting(AuthUser user, int clientId) =>
        CanManage(user) && Has(user, "employees.view", "employees.manage", "settings.manage")
        && SelectedClientAccess.Allows(user, clientId) && (!user.ClientId.HasValue || user.ClientId == clientId);

    internal static bool CanHostMeeting(AuthUser user, int clientId, int owner, InterviewGuestLobby? lobby = null) =>
        user.Id > 0 && !user.MustChangePassword && SelectedClientAccess.Allows(user, clientId)
        && ((owner == user.Id && CanScheduleMeeting(user, clientId)) || lobby?.AssignedAdmin(user, clientId) == true);

    private sealed class MeetingOwner
    {
        public int ClientId { get; set; }
        public int OwnerId { get; set; }
        public string LinkVersion { get; set; } = "";
    }

    private static Task<MeetingOwner?> MeetingOwnerAsync(MySqlConnection db, long id, MySqlTransaction? tx = null) =>
        db.QuerySingleOrDefaultAsync<MeetingOwner>("""
            SELECT i.DirectClientId ClientId,i.CreatedByUserId OwnerId,s.LinkVersion
            FROM recruitment_interviews i JOIN recruitment_internal_interview_sessions s ON s.InterviewId=i.Id
            JOIN clients c ON c.Id=i.DirectClientId AND c.IsActive=1 AND LOWER(TRIM(c.Code))='test'
            WHERE i.Id=@id AND i.ApplicationId=0 AND i.IsStandalone=1 AND i.Mode='TestMeeting'
              AND s.Control='Meeting' AND s.CreatedByUserId=i.CreatedByUserId
            """ + (tx is null ? "" : " FOR UPDATE"), new { id }, tx);

    private static async Task<(bool CanEnd, bool ManageHosts)> MeetingRoleAsync(MySqlConnection db, AuthUser user, long id, MySqlTransaction? tx = null)
    {
        var owner = await MeetingOwnerAsync(db, id, tx);
        if (owner is null || !CanManageTestHosts(user, owner)) return (false, false);
        var lobby = InternalInterviewPolicy.IsSuperAdmin(user) && user.Id != owner.OwnerId
            ? await ReadLobbyAsync(db, new() { InterviewId = id, LinkVersion = owner.LinkVersion }, tx) : null;
        return (CanHostMeeting(user, owner.ClientId, owner.OwnerId, lobby), true);
    }

    private static bool CanManageTestHosts(AuthUser user, MeetingOwner owner) =>
        (CanScheduleMeeting(user, owner.ClientId) || InternalInterviewPolicy.IsSuperAdmin(user))
        && InterviewGuestLobby.CanAssignAdmin(user, owner.ClientId, owner.OwnerId);

    internal async Task<object> MeetingRoleAsync(AuthUser user, long id)
    {
        await using var db = Db();
        var role = await MeetingRoleAsync(db, user, id);
        return new { role.CanEnd, role.ManageHosts };
    }

    internal async Task<bool> EndMeetingAsync(AuthUser user, long id, InternalInterviewTransport transport,
        InternalInterviewMediaStore media, CancellationToken ct)
    {
        await using var db = Db();
        await db.OpenAsync(ct);
        await using (var tx = await db.BeginTransactionAsync(ct))
        {
            Require((await MeetingRoleAsync(db, user, id, tx)).CanEnd, "Only a host can end this test meeting.", 403);
            var session = await LockedAsync(db, tx, id);
            if (!Terminal(session.Status)) await FinishMeetingAsync(db, tx, session, user.Id);
            await tx.CommitAsync(ct);
        }
        // Deny new grants before contacting the relay. The worker retries a failed or interrupted close.
        await ReconcileMediaAsync(id, transport, media, ct);
        return await db.ExecuteScalarAsync<bool>("SELECT MediaState IN ('Closed','Purged') FROM recruitment_internal_interview_sessions WHERE InterviewId=@id", new { id });
    }

    private async Task FinishMeetingAsync(MySqlConnection db, MySqlTransaction tx, InternalInterviewSession session, int? hostId = null)
    {
        session.Status = session.StartedAtUtc.HasValue ? "Completed" : "Cancelled";
        session.EndedAtUtc = Now;
        session.MediaState = "Closing";
        await SaveSessionAsync(db, tx, session);
        await db.ExecuteAsync("UPDATE recruitment_interviews SET Status=@Status WHERE Id=@InterviewId AND Mode='TestMeeting'", session, tx);
        if (hostId.HasValue)
            await AppendAsync(db, tx, session.InterviewId, Guid.NewGuid().ToString(), "meeting-ended", $"user:{hostId}", "server", "Host ended the test meeting for everyone.");
    }

    internal async Task<MeetingRecipient> MeetingRecipientAsync(AuthUser user, int clientId, string code)
    {
        Require(CanScheduleMeeting(user, clientId), "Meeting scheduling and employee access are required.", 403);
        Require(!string.IsNullOrWhiteSpace(code) && code.Length <= 100, "Enter an employee code.");
        await using var db = Db();
        await db.OpenAsync();
        var people = (await db.QueryAsync<MeetingRecipient>("""
            SELECT e.Id,e.EmployeeCode,TRIM(CONCAT_WS(' ',e.FirstName,e.LastName)) FullName,
                TRIM(COALESCE(e.WorkEmail,'')) WorkEmail,e.WorkLocationId
            FROM employees e JOIN clients c ON c.Id=e.ClientId
            WHERE e.ClientId=@clientId AND e.EmployeeCode=@code AND e.IsActive=1 AND c.IsActive=1
                AND LOWER(TRIM(c.Code))='test' LIMIT 2
            """, new { clientId, code = code.Trim() })).ToList();
        Require(people.Count == 1 && await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db, user, clientId, people[0].WorkLocationId),
            "No matching active employee in your Test client scope.", 404);
        var person = people[0];
        Require(MailAddress.TryCreate(person.WorkEmail, out var email) && email.Address == person.WorkEmail
            && person.WorkEmail.Length <= 190, "Check this employee’s work email first.");
        return person;
    }

    internal async Task<IEnumerable<MeetingRow>> MeetingsAsync(int clientId, AuthUser user, string email)
    {
        await using var db = Db();
        const string delivery = """
            , COALESCE((SELECT q.Status FROM notification_queue q WHERE q.ResourceType='TestMeeting'
                AND q.ResourceId=CAST(i.Id AS CHAR) AND q.ClientId=i.DirectClientId ORDER BY q.Id DESC LIMIT 1),'Not sent') Delivery
            """;
        // Only the most recent decision for this user and invitation version counts.
        const string mine = """
             AND i.DirectClientId=@clientId AND i.DirectEmail=@email
             AND (i.CreatedByUserId=@owner OR (@eligible AND
                 (SELECT e.Kind FROM recruitment_internal_interview_events e
                  WHERE e.InterviewId=i.Id AND e.Source=@source AND e.Text=@target
                  AND e.EventKey LIKE CONCAT('guest:',s.LinkVersion,':%')
                  AND e.Kind IN ('room-host-granted','room-host-revoked')
                  ORDER BY e.Id DESC LIMIT 1)='room-host-granted'))
             ORDER BY i.Id DESC LIMIT 20
            """;
        return await db.QueryAsync<MeetingRow>(MeetingFields + delivery + " " + MeetingScope + " " + mine,
            new { Now, clientId, owner = user.Id, email, source = InterviewGuestLobby.Source, target = InterviewGuestLobby.Panel(user.Id),
                eligible = InternalInterviewPolicy.IsSuperAdmin(user) && !user.MustChangePassword && SelectedClientAccess.Allows(user, clientId) });
    }

    internal async Task<MeetingRow> ScheduleMeetingAsync(AuthUser user, int clientId, MeetingRecipient person,
        string title, MeetingWindow window, InternalInterviewTransport transport, CancellationToken ct)
    {
        var room = Guid.NewGuid().ToString("N");
        var version = Guid.NewGuid().ToString("N");
        await using var db = Db();
        await db.OpenAsync(ct);
        var lease = $"meeting:{clientId}:{person.Id}:{user.Id}";
        Require(await db.ExecuteScalarAsync<bool>("SELECT GET_LOCK(@lease,0)", new { lease }), "Another meeting is being scheduled. Refresh and check your rooms.", 409);
        try
        {
            var exists = await db.ExecuteScalarAsync<bool>("""
                SELECT EXISTS(SELECT 1 FROM recruitment_interviews i JOIN recruitment_internal_interview_sessions s ON i.Id=s.InterviewId
                    WHERE i.Mode='TestMeeting' AND i.CreatedByUserId=@Id AND i.DirectClientId=@clientId AND i.DirectEmail=@WorkEmail
                    AND i.RoundCode=@title AND s.Status IN ('Scheduled','Live') AND s.ScheduledEndUtc>@Now)
                """, new { user.Id, clientId, person.WorkEmail, title, Now });
            Require(!exists, "A room with that title is already open. Choose another title or reopen the existing room.", 409);
            var meet = await transport.OpenTestMeetingAsync(room, window.EndUtc, ct);
            var mediaConfig = meet is null ? "{}" : FrevMeet.Pin("{}", meet);
            await using var tx = await db.BeginTransactionAsync(ct);
            var id = await db.ExecuteScalarAsync<long>("""
                INSERT INTO recruitment_interviews (ApplicationId,IsStandalone,DirectClientId,DirectEmail,DirectName,RoundCode,
                    InterviewType,Mode,TimeZoneId,ScheduledStart,ScheduledEnd,Status,CreatedByUserId)
                SELECT 0,1,e.ClientId,TRIM(e.WorkEmail),@name,@title,'Meeting','TestMeeting','Asia/Kolkata',@start,@end,'Scheduled',@owner
                FROM employees e JOIN clients c ON c.Id=e.ClientId WHERE e.Id=@Id AND e.ClientId=@clientId AND e.IsActive=1
                    AND c.IsActive=1 AND LOWER(TRIM(c.Code))='test' AND TRIM(e.WorkEmail)=@WorkEmail
                    AND e.WorkLocationId <=> @WorkLocationId AND e.EmployeeCode=@EmployeeCode;
                SELECT IF(ROW_COUNT()=1,LAST_INSERT_ID(),0);
                """, new { person.Id, person.WorkEmail, person.EmployeeCode, person.WorkLocationId, clientId,
                    name = person.FullName[..Math.Min(180, person.FullName.Length)], title, owner = user.Id,
                    start = window.StartUtc.AddMinutes(330), end = window.EndUtc.AddMinutes(330) }, tx);
            Require(id > 0, "Employee details changed. Check the recipient again.", 409);
            await db.ExecuteAsync("""
                INSERT INTO recruitment_internal_interview_sessions
                (InterviewId,RoomId,LinkVersion,LinkExpiresAtUtc,ConfigurationJson,QuestionsJson,CreatedByUserId,
                 RetainUntilUtc,Control,ScheduledStartUtc,ScheduledEndUtc,MediaState,CreatedAtUtc,UpdatedAtUtc)
                VALUES (@id,@room,@version,@EndUtc,@mediaConfig,'[]',@owner,@retain,'Meeting',@StartUtc,@EndUtc,'Ready',@Now,@Now)
                """, new { id, room, version, mediaConfig, window.EndUtc, window.StartUtc, owner = user.Id, retain = window.EndUtc.AddDays(RetentionDays), Now }, tx);
            await tx.CommitAsync(ct);
            return new() { Id = id, Title = title, LinkVersion = version, RoomId = room, StartUtc = window.StartUtc, EndUtc = window.EndUtc };
        }
        finally { await db.ExecuteAsync("SELECT RELEASE_LOCK(@lease)", new { lease }); }
    }

    internal async Task<MeetingRow> MeetingAsync(MeetingTicket ticket, bool join)
    {
        await using var db = Db();
        await db.OpenAsync();
        var meeting = await db.QuerySingleOrDefaultAsync<MeetingRow>(MeetingFields + MeetingScope + " AND i.Id=@Id AND s.LinkVersion=@Version",
            new { ticket.Id, ticket.Version, Now }) ?? throw new InternalInterviewException(410, "This meeting has ended or is no longer available.");
        if (join)
        {
            Require(meeting.StartUtc <= Now, "This meeting has not started yet.", 409);
            var admitted = await db.ExecuteAsync("""
                UPDATE recruitment_internal_interview_sessions SET Status='Live',StartedAtUtc=COALESCE(StartedAtUtc,@Now),
                    Revision=Revision+1,UpdatedAtUtc=@Now
                WHERE InterviewId=@Id AND Status IN ('Scheduled','Live') AND Control='Meeting' AND MediaState='Ready'
                    AND LinkVersion=@Version AND ScheduledEndUtc>@Now
                """, new { ticket.Id, ticket.Version, Now });
            Require(admitted == 1, "This meeting has ended.", 410);
        }
        return meeting;
    }
}
