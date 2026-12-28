using System.Text.Json;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

public sealed partial class InternalInterviewRepository
{
    // A short JWT only governs joining, not an already connected participant. Recheck current RBAC.
    internal async Task ReconcileParticipantsAsync(long id, InternalInterviewTransport transport, Func<int, Task<AuthUser?>> loadUser, CancellationToken ct)
    {
        await using var db = Db(); await db.OpenAsync(ct);
        var session = await db.QuerySingleOrDefaultAsync<InternalInterviewSession>("SELECT * FROM recruitment_internal_interview_sessions WHERE InterviewId=@Id AND Status='Live' AND MediaState='Ready'", new { Id = id });
        // Guest meeting tickets have no candidate or panel role and are revoked at room closure.
        if (session is null || session.Control == "Meeting") return;
        var lease = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes($"hrms-interview-membership:{db.Database}:{id}")));
        if (!await db.ExecuteScalarAsync<bool>("SELECT GET_LOCK(@Lease,0)", new { Lease = lease })) return;
        try
        {
            var context = await ContextAsync(db, id); RequireOpen(context, session, Now);
            var meet = FrevMeet.Pinned(session.ConfigurationJson);
            var response = meet is null ? await transport.ParticipantsAsync(session.RoomId, ct)
                : await transport.MeetCommandAsync(meet, session.RoomId, "list", ct);
            Require(response.ValueKind == JsonValueKind.Object && response.TryGetProperty("participants", out var rows)
                && rows.ValueKind == JsonValueKind.Array && rows.GetArrayLength() <= 30, "Participant access verification returned an invalid room response.", 502);
            var observations = new List<(string Key, string Actor, string Text)>();
            InterviewGuestLobby? lobby = null;
            var observedAt = Now;
            foreach (var participant in response.GetProperty("participants").EnumerateArray())
            {
                ct.ThrowIfCancellationRequested();
                var identity = participant.GetProperty("identity").GetString() ?? "";
                Require(identity.Length is > 0 and <= 256, "Participant access verification returned an invalid identity.", 502);
                // Server-reported Egress participants are not human panel identities. No client receives this grant.
                var recorder = participant.TryGetProperty("kind", out var kind) && kind.ToString() is "EGRESS" or "2";
                if (recorder && session.RecordingConsent && session.Configuration.RecordingEnabled) continue;
                var allowed = identity == "candidate" && session.ConsentAtUtc.HasValue;
                if (InterviewGuestLobby.IsGuest(identity))
                {
                    lobby ??= await ReadLobbyAsync(db, session);
                    allowed = session.ConsentAtUtc.HasValue && lobby.Admitted(identity);
                }
                if (identity.StartsWith("panel-", StringComparison.Ordinal) && int.TryParse(identity.AsSpan(6), out var userId) && identity == "panel-" + userId)
                {
                    var user = await loadUser(userId);
                    if (user is not null && CanAccess(user, context))
                        allowed = await RecruitmentAccessScope.CanAccessLocationAsync(db, user, context.ClientId, context.JobLocation);
                }
                if (allowed)
                {
                    var seen = ActiveParticipant(participant, observedAt);
                    if (seen.HasValue) observations.Add(seen.Value);
                    continue;
                }
                if (meet != null) await transport.MeetCommandAsync(meet, session.RoomId, "remove", ct, participantId: identity);
                else await transport.RemoveParticipantAsync(session.RoomId, identity, ct);
                await using var tx = await db.BeginTransactionAsync(ct);
                var fresh = await LockedAsync(db, tx, id);
                if (fresh.MediaState != "Purged")
                    await AppendAsync(db, tx, id, Guid.NewGuid().ToString(), "participant-access-removed", "server", "server", "Participant removed after current role/client/location check: " + identity);
                await tx.CommitAsync(ct);
            }
            await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET MediaError='' WHERE InterviewId=@Id AND MediaError LIKE 'Participant access verification%'", new { Id = id });
            // Keep observations independent of permission enforcement and signed callbacks.
            // Only one record per LiveKit participant session, even across worker restarts.
            if (observations.Count == 0) return;
            var saved = (await db.QueryAsync<string>("""
                SELECT EventKey FROM recruitment_internal_interview_events WHERE InterviewId=@Id AND EventKey IN @Keys
                """, new { Id = id, Keys = observations.Select(o => o.Key).ToArray() })).ToHashSet(StringComparer.Ordinal);
            var missing = observations.Where(o => saved.Add(o.Key)).ToList();
            if (missing.Count == 0) return;
            await using var write = await db.BeginTransactionAsync(ct);
            var current = await LockedAsync(db, write, id);
            if (current.RoomId != session.RoomId || current.Status != "Live" || current.MediaState != "Ready"
                || !current.ConsentAtUtc.HasValue || !current.StartedAtUtc.HasValue || !(current.RetainUntilUtc > Now)
                || current.ScheduledEndUtc <= Now) return;
            foreach (var row in missing)
                await AppendAsync(db, write, id, row.Key, "media-presence", row.Actor, meet is null ? "livekit-roster" : "frevmeet-roster", row.Text);
            await write.CommitAsync(ct);
        }
        catch (Exception error) when (error is InternalInterviewException or JsonException or KeyNotFoundException or InvalidOperationException)
        {
            await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET MediaError='Participant access verification is pending. Check media connectivity; the server will retry.' WHERE InterviewId=@Id AND Status='Live'", new { Id = id });
        }
        finally { await db.ExecuteAsync("SELECT RELEASE_LOCK(@Lease)", new { Lease = lease }); }
    }

    // A roster snapshot is proof only of presence at this instant. Never synthesize
    // join/leave times from the schedule or gaps between successful server checks.
    internal static (string Key, string Actor, string Text)? ActiveParticipant(JsonElement row, DateTime observedAtUtc)
    {
        if (row.ValueKind != JsonValueKind.Object || !row.TryGetProperty("state", out var state)
            || state.ToString() is not ("ACTIVE" or "2") || !row.TryGetProperty("identity", out var name)
            || !row.TryGetProperty("sid", out var token) || token.ValueKind != JsonValueKind.String) return null;
        var sid = token.GetString()!;
        if (sid.Length is < 1 or > 58 || !sid.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_')) return null;
        var identity = name.ToString();
        var candidate = identity == "candidate";
        var guest = InterviewGuestLobby.IsGuest(identity);
        if (!candidate && !guest && (!identity.StartsWith("panel-", StringComparison.Ordinal)
            || !int.TryParse(identity.AsSpan(6), out var id) || id <= 0 || identity != "panel-" + id)) return null;
        var text = Json(new { eventType = "participant_observed", identity, participantSessionId = sid,
            role = guest ? "Guest" : candidate ? "Candidate" : "Panel user", occurredAtUtc = observedAtUtc });
        return ("seen:" + sid, guest ? identity : candidate ? "candidate" : "panel:" + identity[6..], text);
    }
}
