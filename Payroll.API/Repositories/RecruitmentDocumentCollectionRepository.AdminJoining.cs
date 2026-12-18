using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentCollectionRepository
{
    internal sealed record AdminJoiningScope(AuthUser Actor, int ClientId, long OfferId, long CandidateId,
        long ApplicationId, long RequestId, string Email, string DocumentHash, string ActionHash, string LinkHash,
        long? RosterId = null, string? PdfHash = null);

    private sealed class AdminDelivery
    {
        public long RequestId { get; init; }
        public int ClientId { get; init; }
        public long ApplicationId { get; init; }
        public long CandidateId { get; init; }
        public long OfferId { get; init; }
        public string OfferNumber { get; init; } = "";
        public string PositionTitle { get; init; } = "";
        public string Email { get; init; } = "";
        public string DocumentHash { get; init; } = "";
        public string ActionHash { get; init; } = "";
        public string? BodyHtml { get; init; }

        internal AdminJoiningScope Scope(AuthUser actor, string linkHash) => new(actor, ClientId, OfferId,
            CandidateId, ApplicationId, RequestId, Email, DocumentHash, ActionHash, linkHash);
    }

    // Match the sent mail even when the old link can no longer be decrypted. Never issue a candidate session.
    private static async Task<AdminDelivery[]> AdminDeliveriesAsync(MySqlConnection db, string linkHash,
        string recipientHash, long? offerId, MySqlTransaction? tx, CancellationToken ct)
    {
        var rows = await db.QueryAsync<AdminDelivery>(new CommandDefinition($"""
            SELECT docs.Id RequestId, docs.ClientId, docs.CandidateId, a.Id ApplicationId, o.Id OfferId,
                o.OfferNumber, p.PositionTitle, docs.TokenHash DocumentHash, action.TokenHash ActionHash,
                LOWER(TRIM(JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')))) Email,
                IF(@Legacy,q.BodyHtml,NULL) BodyHtml
            {DeliveredOfferSource(tx is not null)}
                AND docs.OfferId=o.Id AND docs.ApplicationId=a.Id AND p.ClientId=a.ClientId
                AND docs.Status IN ('Open','Completed') AND docs.ExpiresAtUtc>UTC_TIMESTAMP(6)
                AND o.Status IN ('Pending Candidate','Released') AND (o.ExpiryDate IS NULL OR o.ExpiryDate>=UTC_DATE())
                AND action.Status='Open' AND action.RevokedAtUtc IS NULL
                AND action.ExpiresAtUtc>UTC_TIMESTAMP(6) AND action.UseCount<action.MaximumUses
                AND EXISTS (SELECT 1 FROM recruitment_application_pipeline_instances pi
                    WHERE pi.ApplicationId=a.Id AND pi.CurrentStageInstanceId=action.PipelineStageInstanceId
                    {(tx is null ? "" : "FOR SHARE")})
                AND EXISTS (SELECT 1 FROM recruitment_candidates c WHERE c.Id=docs.CandidateId
                    AND c.ClientId IN (0,docs.ClientId) AND c.ProfileStatus<>'Archived'
                    AND LOWER(TRIM(c.Email))=LOWER(TRIM(JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]'))))
                    {(tx is null ? "" : "FOR SHARE")})
                AND SHA2(LOWER(TRIM(JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')))),256)=docs.RecipientHash
                AND (@OfferId IS NULL OR o.Id=@OfferId)
                AND ((@Legacy AND q.BodyHtml LIKE '%/candidate-documents/offer-%') OR
                     (NOT @Legacy AND docs.RecipientHash=@RecipientHash))
            ORDER BY q.Id DESC
            {(tx is null ? "" : "FOR UPDATE")}
            """, new { Legacy = linkHash.Length > 0, RecipientHash = recipientHash, OfferId = offerId }, tx,
            cancellationToken: ct));
        return rows.Where(row => IsEmail(row.Email) && (linkHash.Length == 0 || MatchesDeliveredLink(row.BodyHtml, linkHash)))
            .DistinctBy(row => row.OfferId).ToArray();
    }

    internal sealed record AdminOfferChoice(long OfferId, string OfferNumber, string PositionTitle);
    internal sealed record AdminJoiningResult(AdminOfferChoice[] Offers, AdminJoiningScope? Scope,
        PublicRecruitmentDocumentRequest? Request);

    internal async Task<AdminJoiningResult?> ResolveAdminJoiningAsync(AuthUser actor, string linkHash,
        string recipientHash, long? offerId, bool includeForm, CancellationToken ct)
    {
        if (!RecruitmentAdminJoiningEndpoints.Allowed(actor)) return null;
        await using var db = Db();
        await db.OpenAsync(ct);
        if (linkHash.Length != 0 && await IsRosterLinkAsync(db, linkHash, null))
            return await RosterAdminAccessAsync(db, actor, linkHash, offerId, includeForm, ct);
        var deliveries = await AdminDeliveriesAsync(db, linkHash, recipientHash, offerId, null, ct);
        if (linkHash.Length != 0 && deliveries.Length != 1) return null;
        var eligible = new List<AdminDelivery>();
        foreach (var row in deliveries)
        {
            if (CurrentOfferLetterService.CanReadHr(actor, row.ClientId, "Offer")
                && await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, row.ApplicationId, actor)
                && await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, actor, row.ApplicationId)
                && await CurrentOfferLetterService.CandidateDocumentAsync(db, row.OfferId, row.ClientId,
                    row.ApplicationId, row.CandidateId) is not null) eligible.Add(row);
        }
        if (eligible.Count == 0) return null;
        var choices = eligible.Select(r => new AdminOfferChoice(r.OfferId, r.OfferNumber, r.PositionTitle)).ToArray();
        if (eligible.Count > 1) return new(choices, null, null);
        var scope = eligible[0].Scope(actor, linkHash);
        if (!includeForm) return new(choices, scope, null);

        var request = await db.QuerySingleOrDefaultAsync<RequestRow>("""
            SELECT Id, ClientId, CandidateId, ApplicationId, OfferId, RecipientHash, Status, RequirementsJson, ExpiresAtUtc
            FROM recruitment_document_collection_requests
            WHERE Id=@RequestId AND TokenHash=@DocumentHash AND ClientId=@ClientId AND CandidateId=@CandidateId
                AND OfferId=@OfferId AND ApplicationId=@ApplicationId AND ExpiresAtUtc>UTC_TIMESTAMP(6)
            """, scope);
        if (request is null || request.Status is not ("Open" or "Completed") || request.RecipientHash != EmailHash(scope.Email)) return null;
        var offer = await db.QuerySingleOrDefaultAsync<PublicCandidateOffer>("""
            SELECT Id,OfferNumber,OfferedCtc,Currency,ProposedJoiningDate,ExpiryDate,Status FROM recruitment_offers
            WHERE Id=@OfferId AND ClientId=@ClientId AND ApplicationId=@ApplicationId AND Status IN ('Pending Candidate','Released')
            """, scope);
        if (offer is null) return null;
        var form = request.Status == "Completed" ? await SubmittedFormAsync(db, request, await ReadQuickIdentityAsync(db, request)) : State(request.Status);
        if (request.Status == "Open")
        {
            var requirements = ReadRequirements(request.RequirementsJson);
            var fields = await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(db, null, scope.ClientId, includeAll: true);
            if (requirements.Count == 0 || requirements.Any(r => !fields.Any(f => f.Id == r.FieldConfigurationId))) return null;
            form = BuildPublicRequest(scope.ClientId, requirements, fields, await ReadQuickIdentityAsync(db, request), request.ExpiresAtUtc);
        }
        form.CandidateEmail = scope.Email;
        form.OfferReview = new() { Status = "Documents", Offer = offer, PositionTitle = eligible[0].PositionTitle };
        return new(choices, scope, form);
    }

    private static async Task<bool> AdminScopeStillOpenAsync(MySqlConnection db, MySqlTransaction tx,
        AdminJoiningScope admin, CancellationToken ct)
    {
        var rows = await AdminDeliveriesAsync(db, admin.LinkHash, EmailHash(admin.Email), admin.OfferId, tx, ct);
        return rows.Length == 1 && rows[0].Scope(admin.Actor, admin.LinkHash) == admin;
    }
}
