using System.Data;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

internal sealed record RoomHostChange(int UserId, bool Assign, long Revision);

public sealed partial class InternalInterviewRepository
{
    // Full host rights are scoped to the current invite version. A grant never changes
    // portal permissions, panel assignments or candidate/guest credentials.
    internal async Task<object> RoomHostsAsync(long id, AuthUser user, RoomHostChange? change, CancellationToken ct)
    {
        await using var db = Db();
        await db.OpenAsync(ct);
        var test = await MeetingOwnerAsync(db, id);
        InternalInterviewContext? context = null;
        if (test is null)
        {
            context = await ContextAsync(db, id);
            await AuthorizeAsync(db, context, user);
        }
        var creator = test?.OwnerId ?? context!.ScheduledByUserId;
        var client = test?.ClientId ?? context!.ClientId;
        Require(test is null ? InterviewGuestLobby.CanAssignAdmin(user, client, creator) : CanManageTestHosts(user, test),
            "Only the creator or an authorized administrator can manage hosts.", 403);

        await using var tx = await db.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
        var session = await db.QuerySingleOrDefaultAsync<InternalInterviewSession>(
            "SELECT * FROM recruitment_internal_interview_sessions WHERE InterviewId=@id" + (change is null ? "" : " FOR UPDATE"),
            new { id }, tx) ?? throw new InternalInterviewException(404, "Room unavailable.");
        if (test is not null)
        {
            var current = await MeetingOwnerAsync(db, id, tx);
            Require(current?.OwnerId == creator && current.ClientId == client && session.ScheduledEndUtc > Now
                && session.LinkExpiresAtUtc > Now && session.Status is "Scheduled" or "Live" && session.MediaState == "Ready",
                "This meeting is no longer open.", 410);
        }
        else
        {
            var current = await ContextAsync(db, id, tx);
            Require(current.ScheduledByUserId == creator && current.ClientId == client && current.JobLocation == context!.JobLocation,
                "The interview changed. Open the room again.", 409);
            InterviewGuestLobby.Validate(current, session, null, Now);
        }
        var admins = (await db.QueryAsync<(int Id, string DisplayName)>("""
            SELECT u.Id,u.DisplayName FROM authusers u
            WHERE u.IsActive=1 AND u.ClientId IS NULL AND u.Id<>@creator AND u.MustChangePassword=0
            AND EXISTS (SELECT 1 FROM authuserroles ur JOIN authroles r ON r.Id=ur.RoleId
                        WHERE ur.UserId=u.Id AND r.Code='super_admin')
            AND (COALESCE(u.ClientAccessMode,'')<>'Selected' OR EXISTS
                 (SELECT 1 FROM authuser_clients uc WHERE uc.UserId=u.Id AND uc.ClientId=@client))
            ORDER BY u.DisplayName,u.Id
            """, new { creator, client }, tx)).ToList();
        var lobby = await ReadLobbyAsync(db, session, tx);
        if (change is not null)
        {
            Require(change.Revision == session.Revision, "The room changed. Reopen Manage hosts and try again.", 409);
            Require(admins.Any(a => a.Id == change.UserId), "Choose an active System Administrator for this client.", 400);
            var target = InterviewGuestLobby.Panel(change.UserId);
            if (lobby.AdminHosts.Contains(target) != change.Assign)
            {
                var role = new GuestChange(change.Assign ? "room-host-granted" : "room-host-revoked", InterviewGuestLobby.Panel(user.Id), target);
                await AppendAsync(db, tx, id, InterviewGuestLobby.Prefix(session) + Guid.NewGuid().ToString("N")[..22],
                    role.Kind, role.Actor, InterviewGuestLobby.Source, role.Text);
                lobby.Apply(role, Now);
            }
        }
        await tx.CommitAsync(ct);
        return new { session.Revision, admins = admins.Select(a => new { a.Id, a.DisplayName,
            assigned = lobby.AdminHosts.Contains(InterviewGuestLobby.Panel(a.Id)), self = a.Id == user.Id }) };
    }
}
