using System.Net;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentCollectionRepository
{
    internal async Task<DeliveredJoiningOffer?> ReadDeliveredJoiningOfferAsync(AuthRepository.JoiningSession session,
        long offerId, CancellationToken cancellationToken)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var rows = await FindDeliveredOffersAsync(db, session.Email, session.LegacyLinkHash, offerId, cancellationToken: cancellationToken);
        return rows.SingleOrDefault();
    }

    internal sealed class DeliveredJoiningOffer
    {
        public long? RosterId { get; init; }
        public long RequestId { get; init; }
        public long CandidateId { get; init; }
        public int ClientId { get; init; }
        public int? WorkLocationId { get; init; }
        public string Recipient { get; init; } = "";
        public string PdfHash { get; init; } = "";
        public string RevisionKey { get; init; } = "";
        public long OfferId { get; init; }
        public string OfferNumber { get; init; } = "";
        public string PositionTitle { get; init; } = "";
        public string DocumentHash { get; init; } = "";
        public string ActionHash { get; init; } = "";
        public string? BodyHtml { get; init; }
    }

    internal static async Task<DeliveredJoiningOffer[]> FindDeliveredOffersAsync(MySqlConnection db, string email,
        string? legacyLinkHash, long? offerId = null, MySqlTransaction? tx = null, CancellationToken cancellationToken = default)
    {
        if (legacyLinkHash is not null && await IsRosterLinkAsync(db, legacyLinkHash, tx))
        {
            var issued = await RosterDeliveryAsync(db, legacyLinkHash, offerId, tx, cancellationToken);
            return issued is not null && string.Equals(issued.Recipient, email.Trim(), StringComparison.OrdinalIgnoreCase)
                ? [issued] : [];
        }
        // The request, exact To recipient, action session and offer must all belong to the same candidate and client.
        var rows = await db.QueryAsync<DeliveredJoiningOffer>(new CommandDefinition($"""
            SELECT o.Id OfferId,o.OfferNumber,p.PositionTitle,docs.Id RequestId,docs.CandidateId,docs.ClientId,
                docs.TokenHash DocumentHash,action.TokenHash ActionHash,
                IF(@Legacy,q.BodyHtml,NULL) BodyHtml
            {DeliveredOfferSource()}
                AND docs.RecipientHash=@EmailHash AND (@OfferId IS NULL OR o.Id=@OfferId)
                AND LOWER(TRIM(JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]'))))=@Email
            ORDER BY q.Id DESC
            """, new { Email = email, EmailHash = EmailHash(email), OfferId = offerId, Legacy = legacyLinkHash is not null },
            tx, cancellationToken: cancellationToken));
        return rows.Where(row => legacyLinkHash is null || MatchesDeliveredLink(row.BodyHtml, legacyLinkHash))
            .DistinctBy(row => row.OfferId).ToArray();
    }

    private static string DeliveredOfferSource(bool lockRows = false) => $"""
            FROM recruitment_document_collection_requests docs
            JOIN recruitment_candidate_applications a ON a.ClientId=docs.ClientId AND a.CandidateId=docs.CandidateId
            JOIN recruitment_offers o ON o.ApplicationId=a.Id AND o.ClientId=docs.ClientId
                AND ((o.Id=docs.OfferId AND a.Id=docs.ApplicationId) OR docs.Status='Completed')
            JOIN recruitment_open_positions p ON p.Id=a.PositionId
            JOIN recruitment_candidate_action_sessions action ON action.Id=(
                SELECT s.Id FROM recruitment_candidate_action_sessions s WHERE s.OfferId=o.Id AND s.ApplicationId=a.Id
                    AND s.CandidateId=docs.CandidateId AND s.ClientId=docs.ClientId AND s.PurposeCode='OFFER_RESPONSE'
                    AND s.Status IN ('Open','Completed') AND s.RevokedAtUtc IS NULL ORDER BY s.Id DESC LIMIT 1 {(lockRows ? "FOR SHARE" : "")})
            JOIN notification_queue q ON q.ResourceType='RecruitmentOffer' AND q.ResourceId=CAST(o.Id AS BINARY)
                AND q.ClientId=docs.ClientId AND q.EventCode='RECRUITMENT_OFFER_MILESTONE'
            WHERE o.OfferLetterAttachmentPublicId IS NOT NULL
                AND o.Status IN ('Pending Candidate','Released','Accepted','Rejected','Negotiation','Expired')
                AND JSON_LENGTH(q.ToJson)=1
                AND (q.Status='Sent' OR q.SentAt IS NOT NULL)
                AND (q.BodyHtml LIKE '%/candidate-documents/%' OR q.BodyHtml LIKE '%/joining-documents%')
                AND EXISTS (SELECT 1 FROM notification_queue_attachments qa
                    JOIN entity_attachments attachment ON attachment.id=qa.EntityAttachmentId
                    JOIN attachment_attributes attributeRow ON attributeRow.id=attachment.attachment_attribute_id
                    WHERE qa.QueueId=q.Id AND attachment.client_id=docs.ClientId AND attachment.entity_id=docs.CandidateId
                        AND attachment.entity_type='CANDIDATE' AND attributeRow.attribute_code='OFFER_LETTER' {(lockRows ? "FOR SHARE" : "")})
            """;

    internal static bool MatchesDeliveredLink(string? bodyHtml, string linkHash)
    {
        var html = WebUtility.HtmlDecode(bodyHtml ?? "");
        return Regex.Matches(html, "<a\\b[^>]*?\\shref\\s*=\\s*[\"']https?://[^/\"'<>\\s]+/candidate-documents/(offer-[A-Za-z0-9_-]{44,394})[\"']",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1))
            .Any(match => Hash(match.Groups[1].Value) == linkHash);
    }
}
