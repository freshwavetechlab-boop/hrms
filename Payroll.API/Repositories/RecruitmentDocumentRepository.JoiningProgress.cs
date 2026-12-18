using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    // Enrich only the rows returned by the authorized, location-filtered joining queries.
    internal async Task ApplyJoiningProgressAsync(int clientId, RecruitmentJoiningCandidate[] rows)
    {
        if (rows.Length == 0) return;
        await using var db = Db();
        await db.OpenAsync();
        var completed = (await db.QueryAsync<(long CandidateId, long? RosterId, long? OfferId, long? ApplicationId, DateTime CompletedAtUtc)>("""
            SELECT CandidateId,RosterId,OfferId,ApplicationId,CompletedAtUtc FROM recruitment_document_collection_requests
            WHERE ClientId=@ClientId AND Status='Completed' AND CompletedAtUtc IS NOT NULL
            """, new { ClientId = clientId })).ToDictionary(d => d.CandidateId);
        var acceptedIds = rows.Where(r => r.SourceType == "Offer" && r.AcceptanceRecorded).Select(r => r.OfferId).ToArray();
        var times = acceptedIds.Length == 0 ? new Dictionary<long,DateTime>()
            : (await db.QueryAsync<(long OfferId,DateTime AcceptedAt)>("""
                SELECT o.Id, COALESCE(
                    (SELECT MAX(d.DecidedAtUtc) FROM recruitment_candidate_action_decisions d
                     WHERE d.OfferId=o.Id AND d.ApplicationId=o.ApplicationId AND d.DecisionCode='ACCEPTED'),
                    (SELECT MAX(e.OccurredAt) FROM person_activity_events e WHERE e.ClientId=o.ClientId
                     AND e.ResourceType='RecruitmentOffer' AND e.ResourceId=CAST(o.Id AS BINARY)
                     AND e.EventType='OFFER_STATUS_CHANGED' AND e.EventTitle='Offer Accepted')) AcceptedAt
                FROM recruitment_offers o WHERE o.ClientId=@ClientId AND o.Id IN @Ids AND o.Status='Accepted'
                HAVING AcceptedAt IS NOT NULL
                """, new { ClientId = clientId, Ids = acceptedIds })).ToDictionary(r => r.OfferId, r => r.AcceptedAt);
        foreach (var row in rows)
        {
            if (row.ClientId != clientId) continue;
            if (row.SourceType == "Offer" && times.TryGetValue(row.OfferId, out var time))
                row.AcceptedAtUtc = DateTime.SpecifyKind(time, DateTimeKind.Utc);
            if (!completed.TryGetValue(row.CandidateId, out var docs)) continue;
            if (row.SourceType == "Roster" ? docs.RosterId == row.RosterRowId && docs.OfferId is null
                : docs.OfferId == row.OfferId && docs.ApplicationId == row.ApplicationId)
                row.DocumentsSubmittedAtUtc = DateTime.SpecifyKind(docs.CompletedAtUtc, DateTimeKind.Utc);
        }
    }
}
