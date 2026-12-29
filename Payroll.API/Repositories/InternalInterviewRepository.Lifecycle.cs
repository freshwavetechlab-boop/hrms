using System.Text.Json;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

public sealed partial class InternalInterviewRepository
{
    internal async Task<List<long>> PendingLifecycleAsync()
    {
        await using var db = Db();
        return (await db.QueryAsync<long>("""
            SELECT s.InterviewId FROM recruitment_internal_interview_sessions s
            WHERE s.MediaState<>'Purged' AND (s.Status IN ('Scheduled','Waiting','Live')
                OR s.MediaState IN ('Starting','Closing') OR s.RetainUntilUtc<@Now)
            ORDER BY (s.MediaState='Closing' OR (s.Status IN ('Scheduled','Waiting','Live') AND s.ScheduledEndUtc<=@Now)) DESC,
                s.UpdatedAtUtc,s.InterviewId LIMIT 100
            """, new { Now })).ToList();
    }

    // A DB-specific advisory lock spans network work, not a SQL transaction. Restarts resume from persisted state.
    public async Task ReconcileMediaAsync(long id, InternalInterviewTransport transport, InternalInterviewMediaStore media, CancellationToken ct)
    {
        if (!InternalInterviewRuntimeState.Read(configuration).Maintenance) return;
        await using var db = Db(); await db.OpenAsync(ct);
        var lease = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes($"hrms-interview:{db.Database}:{id}")));
        if (!await db.ExecuteScalarAsync<bool>("SELECT GET_LOCK(@Lease,0)", new { Lease = lease })) return;
        try
        {
            var session = await db.QuerySingleOrDefaultAsync<InternalInterviewSession>("SELECT * FROM recruitment_internal_interview_sessions WHERE InterviewId=@Id", new { Id = id });
            if (session is null || session.MediaState == "Purged") return;
            if (session.Control == "Meeting" && !Terminal(session.Status))
            {
                // Guest meetings have no job context. Keep the ordinary close/retry and retention path below.
                var active = InternalInterviewRuntimeState.Read(configuration).Enabled &&
                    await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 " + MeetingScope + " AND i.Id=@id)", new { id, Now });
                var idle = false;
                if (active && session.Status == "Live")
                {
                    var roster = await transport.MeetCommandAsync(FrevMeet.Required(session.ConfigurationJson), session.RoomId, "list", ct);
                    var presence = TestMeetingPresence.Observe(session.ConfigurationJson, roster, Now,
                        session.MediaError.Length > 0 || Now - session.UpdatedAtUtc > TimeSpan.FromSeconds(45));
                    if (!presence.Close)
                    {
                        await db.ExecuteAsync("""
                            UPDATE recruitment_internal_interview_sessions
                            SET ConfigurationJson=@Configuration,UpdatedAtUtc=@Now,MediaError=''
                            WHERE InterviewId=@id AND Revision=@Revision AND Status='Live' AND Control='Meeting'
                            """, new { presence.Configuration, id, Now, session.Revision });
                        return;
                    }
                    idle = true;
                }
                if (active && !idle)
                {
                    await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET UpdatedAtUtc=@Now WHERE InterviewId=@id", new { id, Now });
                    return;
                }
                await using var transaction = await db.BeginTransactionAsync(ct);
                var sampledRevision = session.Revision;
                session = await LockedAsync(db, transaction, id);
                if (session.Control != "Meeting" || Terminal(session.Status) || (idle && session.Revision != sampledRevision)) return;
                await FinishMeetingAsync(db, transaction, session);
                if (idle) await AppendAsync(db, transaction, id, Guid.NewGuid().ToString(), "meeting-ended", "server", "server",
                    "Empty test meeting closed automatically.");
                await transaction.CommitAsync(ct);
            }
            InternalInterviewContext? context = null;
            try { context = await ContextAsync(db, id); } catch (InternalInterviewException error) when (error.StatusCode == 404) { }
            var runtime = InternalInterviewRuntimeState.Read(configuration);
            var disabled = !runtime.Enabled;
            var externalDelivery = context is not null && !UsesFrevoVideo(context);
            var invalid = disabled || externalDelivery || context is null || Terminal(context.InterviewStatus)
                || session.ScheduledEndUtc == default || session.ScheduledEndUtc <= Now
                || session.ScheduledStartUtc != ScheduleUtc(context.ScheduledStart, context.TimeZoneId)
                || session.ScheduledEndUtc != ScheduleUtc(context.ScheduledEnd, context.TimeZoneId);
            if (invalid && !Terminal(session.Status))
            {
                await using var tx = await db.BeginTransactionAsync(ct);
                var sampledEnd = session.ScheduledEndUtc;
                session = await LockedAsync(db, tx, id);
                // A concurrent extension may have committed between the two schedule reads.
                if (sampledEnd != session.ScheduledEndUtc) return;
                if (!Terminal(session.Status))
                {
                    var admissionExpired = runtime.Draining && !session.StartedAtUtc.HasValue && session.ScheduledEndUtc <= Now;
                    session.Status = disabled || externalDelivery || admissionExpired ? "Cancelled" : session.StartedAtUtc.HasValue ? "Completed" : (context is null || Terminal(context.InterviewStatus) || session.ScheduledEndUtc > Now ? "Cancelled" : "No Show");
                    session.EndedAtUtc = Now; session.RetainUntilUtc = Now.AddDays(RetentionDays);
                    if (session.MediaState != "None") session.MediaState = "Closing";
                    await SaveSessionAsync(db, tx, session);
                    await AppendAsync(db, tx, id, Guid.NewGuid().ToString(), "session-closed-by-server", "server", "server", disabled
                        ? "Internal interview service disabled by deployment settings; maintenance requested room closure. Hiring result unchanged."
                        : externalDelivery ? "Interview with Frevo One switched off for this schedule; internal room closure requested. External meeting details and hiring result unchanged."
                        : admissionExpired ? "Scheduled window ended during an admission pause. Session cancelled, not marked candidate No Show; hiring result unchanged."
                        : "Scheduled window ended or original schedule closed/changed; hiring result unchanged.");
                }
                await tx.CommitAsync(ct);
            }
            if (session.Status == "Live" && session.MediaState == "Starting" && !invalid)
            {
                if (session.Configuration.RecordingEnabled)
                {
                    media.CheckWritable();
                    Require(session.RecordingConsent, "Recording consent is missing.", 403);
                    await db.ExecuteAsync("""
                        INSERT IGNORE INTO recruitment_internal_interview_recordings (Id,InterviewId,Status,StorageKey,ContentType,StartedAtUtc,CreatedByUserId)
                        VALUES (@RoomId,@InterviewId,'Pending',@Key,'video/mp4',@StartedAtUtc,@CreatedByUserId)
                        """, new { session.RoomId, session.InterviewId, Key = session.RoomId + ".mp4", session.StartedAtUtc, session.CreatedByUserId });
                }
                await transport.CreateRoomAsync(session, context!.PanelUserIds.Count, ct);
                if (session.Configuration.RecordingEnabled)
                    await db.ExecuteAsync("UPDATE recruitment_internal_interview_recordings SET Status='Recording' WHERE Id=@RoomId AND Status='Pending'", new { session.RoomId });
                // Completion may race a slow CreateRoom. Never reopen grants after a terminal action.
                await db.ExecuteAsync("""
                    UPDATE recruitment_internal_interview_sessions SET MediaState=IF(Status='Live','Ready','Closing'),MediaError='',UpdatedAtUtc=UTC_TIMESTAMP(6)
                    WHERE InterviewId=@Id AND MediaState='Starting'
                    """, new { Id = id });
                session = await db.QuerySingleAsync<InternalInterviewSession>("SELECT * FROM recruitment_internal_interview_sessions WHERE InterviewId=@Id", new { Id = id });
            }
            if (session.MediaState == "Closing")
            {
                var meet = FrevMeet.Pinned(session.ConfigurationJson);
                if (meet != null) await transport.MeetCommandAsync(meet, session.RoomId, "close", ct);
                else Require(session.ScheduledEndUtc <= Now, "This older room cannot be closed by FrevMeet. Verify closure on the original server.", 409);
                // Never create a replacement room to clean up an old session.
                session.MediaState = meet != null && MeetingCapture.Requested(session.Configuration) != null ? "Finalizing" : "Closed";
                await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET MediaState=@MediaState,MediaError='',UpdatedAtUtc=UTC_TIMESTAMP(6) WHERE InterviewId=@id AND MediaState='Closing'", new { id, session.MediaState });
                if (session.MediaState == "Finalizing")
                {
                    await db.ExecuteAsync("UPDATE recruitment_internal_interview_recordings SET Status='Finalizing' WHERE InterviewId=@id AND Status IN ('Pending','Recording')", new { id });
                    return;
                }
            }
            if (session.MediaState is "Finalizing" or "Releasing")
            {
                if (session.RetainUntilUtc > Now)
                {
                    await FinalizeCaptureAsync(db, session, transport, media, ct);
                    return;
                }
                // Retention wins over failed or incomplete transfers. Relay also purges its own spool.
                session.MediaState = "Closed";
            }
            // Deleting an original interview cannot make its retained media publicly accessible.
            // Purge only this interview's known opaque file after the room is confirmed closed.
            if (session.RetainUntilUtc <= Now && session.MediaState is "None" or "Closed")
            {
                var record = await db.QuerySingleOrDefaultAsync<InternalInterviewRecording>("SELECT * FROM recruitment_internal_interview_recordings WHERE InterviewId=@Id", new { Id = id });
                if (record is not null) await media.DeleteAsync(record.StorageKey, ct);
                await using var tx = await db.BeginTransactionAsync(ct);
                await db.ExecuteAsync("DELETE FROM recruitment_internal_interview_events WHERE InterviewId=@Id; DELETE FROM recruitment_internal_interview_recordings WHERE InterviewId=@Id", new { Id = id }, tx);
                await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET QuestionsJson='[]',MediaState='Purged',MediaError='',UpdatedAtUtc=UTC_TIMESTAMP(6) WHERE InterviewId=@Id", new { Id = id }, tx);
                await AppendAsync(db, tx, id, Guid.NewGuid().ToString(), "retention-purged", "server", "server", "Configured retention elapsed; recording, transcript, notes and AI review deleted.");
                await tx.CommitAsync(ct);
            }
            // Advance the maintenance cursor even for healthy/idle sessions. Otherwise the oldest
            // 100 scheduled sessions can permanently starve later rooms and retention work.
            await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET UpdatedAtUtc=UTC_TIMESTAMP(6) WHERE InterviewId=@Id", new { Id = id });
        }
        catch (InternalInterviewException error)
        {
            await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET MediaError=@Error,UpdatedAtUtc=UTC_TIMESTAMP(6) WHERE InterviewId=@Id", new { Id = id, Error = error.Message[..Math.Min(error.Message.Length, 600)] });
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or FormatException or InvalidOperationException or IOException or UnauthorizedAccessException)
        {
            await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET MediaError='Media processing could not be verified. Check the private media service and shared recording mount; pending work will retry.',UpdatedAtUtc=UTC_TIMESTAMP(6) WHERE InterviewId=@Id", new { Id = id });
        }
        finally { await db.ExecuteAsync("SELECT RELEASE_LOCK(@Lease)", new { Lease = lease }); }
    }

    public async Task<List<InternalInterviewRecording>> RecordingsAsync(InterviewAccess access)
    {
        Require(!access.IsCandidate, "Recording replay requires an authorized HR/panel login.", 403);
        Require(access.Session.RetainUntilUtc > Now && access.Session.MediaState != "Purged", "Session evidence retention has expired.", 410);
        await using var db = Db();
        return (await db.QueryAsync<InternalInterviewRecording>("SELECT * FROM recruitment_internal_interview_recordings WHERE InterviewId=@Id", new { Id = access.Context.InterviewId })).ToList();
    }
}
