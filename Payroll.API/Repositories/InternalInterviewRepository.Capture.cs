using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

public sealed partial class InternalInterviewRepository
{
    internal async Task<IEnumerable<long>> PendingCaptureAsync()
    {
        await using var db = Db();
        return await db.QueryAsync<long>("""
            SELECT InterviewId FROM recruitment_internal_interview_sessions
            WHERE MediaState IN ('Finalizing','Releasing') ORDER BY UpdatedAtUtc,InterviewId LIMIT 10
            """);
    }

    // Invoked under the same per-room database lease as closure and retention. Remote
    // calls never hold a transaction. Release only after all local commits succeed.
    private async Task FinalizeCaptureAsync(MySqlConnection db, InternalInterviewSession session,
        InternalInterviewTransport transport, InternalInterviewMediaStore media, CancellationToken ct)
    {
        var id = session.InterviewId;
        var room = session.RoomId;
        var meet = FrevMeet.Required(session.ConfigurationJson);
        var request = MeetingCapture.For(session) ?? throw new InternalInterviewException(409, "Missing capture settings.");
        if (session.MediaState == "Finalizing")
        {
            var cursor = await db.ExecuteScalarAsync<long>("""
                SELECT COUNT(*) FROM recruitment_internal_interview_events
                WHERE InterviewId=@id AND Source='frevmeet' AND Kind='room-transcript'
                """, new { id });
            var page = await transport.CapturePageAsync(meet, room, request, cursor, media.MaxBytes, ct);
            if (page.State == "processing")
            {
                await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET MediaError='',UpdatedAtUtc=UTC_TIMESTAMP(6) WHERE InterviewId=@id", new { id });
                return;
            }
            if (page.Recording is { } file && !page.More)
                await transport.FetchRecordingAsync(meet, room, file, media, ct);
            await using var tx = await db.BeginTransactionAsync(ct);
            var fresh = await LockedAsync(db, tx, id);
            if (fresh.RoomId != room || fresh.MediaState != "Finalizing" || !(fresh.RetainUntilUtc > Now)) return;
            foreach (var line in page.Transcript ?? [])
                await AppendAsync(db, tx, id, $"fm:{room}:{line.Seq}", "room-transcript", line.ParticipantId,
                    "frevmeet", line.Text.Trim(), offset: line.OffsetMs);
            if (!page.More)
            {
                if (request.Recording)
                {
                    var updated = await db.ExecuteAsync("""
                        UPDATE recruitment_internal_interview_recordings SET Status=@status,SizeBytes=@size,
                        StartedAtUtc=COALESCE(@start,StartedAtUtc),EndedAtUtc=@end
                        WHERE InterviewId=@id AND Id=@room AND StorageKey=@key
                        """, new { id, room, key = room + ".mp4", status = page.Recording == null ? "Failed" : "Ready",
                            size = page.Recording?.SizeBytes ?? 0, start = page.Recording?.StartedAtUtc.UtcDateTime,
                            end = page.Recording?.EndedAtUtc.UtcDateTime }, tx);
                    Require(updated == 1 || page.Recording == null, "Recording storage metadata is missing.", 409);
                }
                if (request.Transcript)
                    await AppendAsync(db, tx, id, $"fm:{room}:done", "transcript-status", "server", "frevmeet",
                        page.Transcript == null ? "Room transcription failed. Any available text is incomplete."
                            : cursor + page.Transcript.Length == 0 ? "No speech was detected." : "Room transcript ready.");
            }
            await db.ExecuteAsync("""
                UPDATE recruitment_internal_interview_sessions SET MediaState=@state,MediaError='',UpdatedAtUtc=UTC_TIMESTAMP(6)
                WHERE InterviewId=@id
                """, new { id, state = page.More ? "Finalizing" : "Releasing" }, tx);
            await tx.CommitAsync(ct);
            if (page.More) return;
        }
        var result = await transport.MeetCommandAsync(meet, room, "capture-release", ct);
        Require(result.TryGetProperty("released", out var released) && released.ValueKind == System.Text.Json.JsonValueKind.True,
            "FrevMeet capture cleanup is pending.", 502);
        await db.ExecuteAsync("""
            UPDATE recruitment_internal_interview_sessions SET MediaState='Closed',MediaError='',UpdatedAtUtc=UTC_TIMESTAMP(6)
            WHERE InterviewId=@id AND MediaState='Releasing'
            """, new { id });
    }
}
