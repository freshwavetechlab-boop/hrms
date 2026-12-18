using System.Globalization;
using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentCollectionRepository
{
    // A roster link identifies one delivered release, never a candidate action or an application.
    private static Task<bool> IsRosterLinkAsync(MySqlConnection db, string hash, MySqlTransaction? tx) =>
        db.ExecuteScalarAsync<bool>("""
            SELECT EXISTS(SELECT 1 FROM recruitment_document_collection_requests
                WHERE TokenHash=@Hash AND RosterId IS NOT NULL AND OfferId IS NULL AND ApplicationId IS NULL)
            """, new { Hash = hash }, tx);

    private static async Task<DeliveredJoiningOffer?> RosterDeliveryAsync(MySqlConnection db, string hash,
        long? releaseId, MySqlTransaction? tx, CancellationToken ct, bool lockRows = false)
    {
        // A sent copy is pinned to a delivery + recipient. Never pick a newer, unsent release by candidate name.
        var rows = await db.QueryAsync<DeliveredJoiningOffer>(new CommandDefinition($"""
            SELECT docs.Id RequestId,docs.ClientId,docs.CandidateId,docs.RosterId,docs.TokenHash DocumentHash,
                r.WorkLocationId,rel.Id OfferId,rel.OfferNumber,rel.PdfHash,rel.RevisionKey,LOWER(TRIM(m.Recipient)) Recipient,q.BodyHtml
            FROM recruitment_document_collection_requests docs
            JOIN recruitment_document_roster r ON r.Id=docs.RosterId AND r.ClientId=docs.ClientId AND r.CandidateId=docs.CandidateId
            JOIN recruitment_candidates c ON c.Id=r.CandidateId AND c.ClientId=r.ClientId AND c.ProfileStatus<>'Archived'
            JOIN recruitment_document_mail_deliveries m ON m.RosterId=r.Id AND m.ClientId=r.ClientId
            JOIN recruitment_document_roster_releases rel ON rel.Id=m.ReleaseId AND rel.RosterId=r.Id AND rel.ClientId=r.ClientId
                AND rel.PdfHash=m.PdfHash
            JOIN notification_queue q ON q.Id=m.QueueId AND q.ClientId=m.ClientId AND q.ResourceId=CAST(m.Id AS BINARY)
                AND q.EventCode=@EventCode AND q.ResourceType='RecruitmentRosterOffer'
            WHERE docs.TokenHash=@Hash AND docs.ApplicationId IS NULL AND docs.OfferId IS NULL
                AND docs.Status IN ('Open','Completed') AND docs.ExpiresAtUtc>UTC_TIMESTAMP(6)
                AND (q.Status='Sent' OR q.SentAt IS NOT NULL) AND JSON_LENGTH(q.ToJson)=1
                AND SHA2(LOWER(TRIM(m.Recipient)),256)=docs.RecipientHash
                AND SHA2(LOWER(TRIM(c.Email)),256)=docs.RecipientHash
                AND SHA2(LOWER(TRIM(JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')))),256)=docs.RecipientHash
            ORDER BY q.SentAt DESC, q.Id DESC
            {(lockRows ? "FOR UPDATE" : "")}
            """, new { Hash = hash, EventCode = NotificationRepository.RosterOfferEvent }, tx, cancellationToken: ct));
        var issued = rows.FirstOrDefault(row => IsEmail(row.Recipient) && Regex.Matches(WebUtility.HtmlDecode(row.BodyHtml ?? ""),
            """<a\b[^>]*?\shref\s*=\s*["']https?://[^/"'<>\s]+/candidate-documents/([A-Za-z0-9_-]{43})["']""",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromSeconds(1))
            .Any(match => Hash(match.Groups[1].Value) == hash));
        return releaseId is null || issued?.OfferId == releaseId ? issued : null;
    }

    internal async Task<PublicRecruitmentDocumentRequest?> ReadRosterFormAsync(DeliveredJoiningOffer issued)
    {
        await using var db = Db();
        await db.OpenAsync();
        return await RosterFormAsync(db, issued, candidate: true);
    }

    private static async Task<PublicRecruitmentDocumentRequest?> RosterFormAsync(MySqlConnection db, DeliveredJoiningOffer issued, bool candidate)
    {
        var row = await db.QuerySingleOrDefaultAsync<RequestRow>("""
            SELECT Id,CandidateId,Status,ClientId,RequirementsJson,RecipientHash,ExpiresAtUtc
            FROM recruitment_document_collection_requests
            WHERE Id=@RequestId AND ClientId=@ClientId AND RosterId=@RosterId AND CandidateId=@CandidateId
              AND TokenHash=@DocumentHash AND ApplicationId IS NULL AND OfferId IS NULL AND ExpiresAtUtc>UTC_TIMESTAMP(6)
            """, issued);
        if (row is null || row.Status is not ("Open" or "Completed") || row.RecipientHash != EmailHash(issued.Recipient)) return null;
        var acceptedAt = await RosterAcceptedAtAsync(db, issued);
        var current = await CurrentReleaseAsync(db, issued);
        var form = State(row.Status);
        if (row.Status == "Open")
        {
            var requirements = ReadRequirements(row.RequirementsJson);
            var fields = await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(db, null, row.ClientId, includeAll: true);
            if (requirements.Count == 0 || requirements.Any(r => !fields.Any(f => f.Id == r.FieldConfigurationId))) return null;
            form = BuildPublicRequest(row.ClientId, requirements, fields, null, row.ExpiresAtUtc);
        }
        else if (!acceptedAt.HasValue) form = await SubmittedFormAsync(db, row, null);
        form.AcceptedAtUtc = acceptedAt;
        // Summary values must agree with the immutable PDF inputs, including after Employee Master edits.
        var values = await db.QuerySingleOrDefaultAsync<(string Name,string Title,string Annual,string Joining)>("""
            SELECT JSON_UNQUOTE(JSON_EXTRACT(ValuesJson,'$.candidateName')),
                   JSON_UNQUOTE(JSON_EXTRACT(ValuesJson,'$.positionTitle')),
                   JSON_UNQUOTE(JSON_EXTRACT(ValuesJson,'$.annualCtc')),
                   JSON_UNQUOTE(JSON_EXTRACT(ValuesJson,'$.joiningDate'))
            FROM recruitment_document_offer_render_inputs WHERE ClientId=@ClientId AND ReleaseId=@OfferId
            """, issued);
        decimal.TryParse(values.Annual, NumberStyles.Number, CultureInfo.InvariantCulture, out var annual);
        DateTime.TryParseExact(values.Joining, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var joining);
        form.CandidateEmail = issued.Recipient;
        form.CandidateName = values.Name;
        form.PositionTitle = values.Title;
        form.OfferReview = new()
        {
            Status = acceptedAt.HasValue ? "Completed" : !current ? "Superseded" : candidate ? "Open" : "Documents", Offer = new()
            {
                Status = acceptedAt.HasValue ? "Accepted" : "Issued", Id = issued.OfferId, OfferNumber = issued.OfferNumber, OfferedCtc = annual,
                ProposedJoiningDate = joining, DocumentUrl = "/api/public/recruitment/joining/roster-pdf"
            }
        };
        return form;
    }

    private static async Task<AdminJoiningResult?> RosterAdminAccessAsync(MySqlConnection db, AuthUser actor,
        string hash, long? releaseId, bool includeForm, CancellationToken ct)
    {
        var issued = await RosterDeliveryAsync(db, hash, releaseId, null, ct);
        if (issued is null || !CurrentOfferLetterService.CanReadHr(actor, issued.ClientId, "Roster")
            || !await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db, actor, issued.ClientId, issued.WorkLocationId)) return null;
        var form = includeForm ? await RosterFormAsync(db, issued, candidate: false) : null;
        if (includeForm && form is null) return null;
        var scope = new AdminJoiningScope(actor, issued.ClientId, issued.OfferId, issued.CandidateId, 0,
            issued.RequestId, issued.Recipient, issued.DocumentHash, "", hash, issued.RosterId, issued.PdfHash);
        return new([new(issued.OfferId, issued.OfferNumber, form?.PositionTitle ?? "")], scope, form);
    }

    private static async Task<bool> CurrentReleaseAsync(MySqlConnection db, DeliveredJoiningOffer issued, MySqlTransaction? tx = null)
        => issued.PdfHash.Length == 64 && issued.RevisionKey.Length == 64 &&
            await db.ExecuteScalarAsync<long?>("""
                SELECT Id FROM recruitment_document_roster_releases WHERE ClientId=@ClientId AND RosterId=@RosterId
                ORDER BY ReleasedAt DESC,Id DESC LIMIT 1
                """ + (tx is null ? "" : " FOR UPDATE"), issued, tx) == issued.OfferId;

    private static async Task<DateTime?> RosterAcceptedAtAsync(MySqlConnection db, DeliveredJoiningOffer issued, MySqlTransaction? tx = null)
    {
        var receipts = await db.QueryAsync<(string Payload, DateTime Time)>("""
            SELECT CAST(NewValuesJson AS CHAR),CreatedAt FROM recruitment_document_roster_audit
            WHERE RosterId=@RosterId AND ClientId=@ClientId AND Action=@Action ORDER BY Id
            """ + (tx is null ? "" : " FOR UPDATE"), new { issued.RosterId, issued.ClientId, Action = RecruitmentDocumentRepository.RosterAcceptanceAction }, tx);
        foreach (var receipt in receipts)
            if (RecruitmentDocumentRepository.IsRosterAcceptanceForRelease(receipt.Payload, issued.OfferId, issued.PdfHash, issued.RevisionKey))
                return DateTime.SpecifyKind(receipt.Time, DateTimeKind.Utc);
        return null;
    }

    private static async Task<DateTime> AcceptRosterAsync(MySqlConnection db, MySqlTransaction tx, DeliveredJoiningOffer issued)
    {
        var receipt = JsonSerializer.Serialize(new
        {
            version = 1, releaseId = issued.OfferId, issued.PdfHash, issued.RevisionKey, acceptedForJoining = true,
            source = "Candidate portal", issued.RequestId, issued.CandidateId
        }, Json);
        var time = await db.ExecuteScalarAsync<DateTime>("""
            INSERT INTO recruitment_document_roster_audit(RosterId,ClientId,Action,NewValuesJson,ActorUserId,CreatedAt)
            VALUES(@RosterId,@ClientId,@Action,@Receipt,0,UTC_TIMESTAMP(6));
            SELECT CreatedAt FROM recruitment_document_roster_audit WHERE Id=LAST_INSERT_ID();
            """, new { issued.RosterId, issued.ClientId, Action = RecruitmentDocumentRepository.RosterAcceptanceAction, Receipt = receipt }, tx);
        return DateTime.SpecifyKind(time, DateTimeKind.Utc);
    }
}
