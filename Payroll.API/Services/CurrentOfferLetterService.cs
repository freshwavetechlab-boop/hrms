using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

// Only issued documents are resolved here. Mail receipts, selected-template drafts
// and files submitted by the candidate have their own identities and lifetimes.
public sealed class CurrentOfferLetterService(IConfiguration configuration, AttachmentRepository attachments,
    AttachmentStorageService storage)
{
    internal sealed class Letter
    {
        public string SourceType { get; set; } = "";
        public long SourceId { get; set; }
        public string OfferNumber { get; set; } = "";
        public string PositionTitle { get; set; } = "";
        public int ClientId { get; set; }
        public long CandidateId { get; set; }
        public long ApplicationId { get; set; }
        public int? WorkLocationId { get; set; }
        public Guid? PublicId { get; set; }
        public long? ReleaseId { get; set; }
    }

    private const string PipelineSql = """
        SELECT 'Offer' SourceType,o.Id SourceId,o.ClientId,o.ApplicationId,a.CandidateId,o.OfferNumber,
               COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(details.MetadataJson,'$.EmployeeDetails.offerDesignation')),''),p.PositionTitle) PositionTitle,
               letter.public_id PublicId
        FROM recruitment_offers o
        JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId AND a.ClientId=o.ClientId
        JOIN recruitment_candidates c ON c.Id=a.CandidateId AND c.ClientId IN (0,o.ClientId)
        JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=o.ClientId
        LEFT JOIN recruitment_application_stage_history details ON details.Id=a.SourceReferenceId
             AND details.ApplicationId=a.Id AND details.Reason='Q bulk candidate details'
        JOIN entity_attachments letter ON letter.public_id=COALESCE(
            (SELECT h.Comment FROM workflowinstances w
             JOIN workflowhistory h ON h.InstanceId=w.Id AND h.Action='FinalDocumentGenerated'
             JOIN entity_attachments f ON CONVERT(f.public_id USING ascii)=CONVERT(h.Comment USING ascii)
               AND f.client_id=o.ClientId AND f.entity_type='CANDIDATE' AND f.entity_id=a.CandidateId
               AND f.is_current=1 AND f.is_deleted=0
             JOIN attachment_attributes fa ON fa.id=f.attachment_attribute_id AND fa.attribute_code='OFFER_LETTER'
             WHERE o.Status='Accepted' AND w.ResourceType='RecruitmentFinalOffer' AND w.ResourceId=CAST(o.Id AS BINARY)
               AND w.Status='Approved' ORDER BY w.Id DESC,h.Id DESC LIMIT 1),o.OfferLetterAttachmentPublicId)
          AND letter.client_id=o.ClientId AND letter.entity_type='CANDIDATE' AND letter.entity_id=a.CandidateId
          AND letter.is_current=1 AND letter.is_deleted=0 AND letter.detected_mime_type='application/pdf'
        JOIN attachment_attributes attr ON attr.id=letter.attachment_attribute_id AND attr.attribute_code='OFFER_LETTER'
        WHERE o.ClientId=@ClientId AND (@SourceId IS NULL OR o.Id=@SourceId)
          AND o.Status IN ('Pending Candidate','Released','Accepted','Negotiation','Expired','Rejected')
          AND (@EmployeeId IS NULL OR (
              o.Status IN ('Pending Candidate','Released','Accepted','Negotiation')
              AND COALESCE(a.JoinedEmployeeId,c.EmployeeId)=@EmployeeId
              AND (c.EmployeeId IS NULL OR c.EmployeeId=@EmployeeId)
              AND NOT EXISTS(SELECT 1 FROM recruitment_document_roster other
                WHERE other.ClientId=o.ClientId AND other.CandidateId=c.Id AND other.EmployeeId<>@EmployeeId)))
        """;

    private const string RosterSql = """
        SELECT 'Roster' SourceType,r.Id SourceId,r.ClientId,r.CandidateId,r.WorkLocationId,issued.OfferNumber,
               COALESCE(JSON_UNQUOTE(JSON_EXTRACT(r.ValuesJson,'$.positionTitle')),'') PositionTitle,issued.Id ReleaseId
        FROM recruitment_document_roster r
        JOIN recruitment_candidates c ON c.Id=r.CandidateId AND c.ClientId=r.ClientId AND c.ProfileStatus<>'Archived'
        JOIN recruitment_document_roster_releases issued ON issued.Id=(
           SELECT rel.Id FROM recruitment_document_roster_releases rel WHERE rel.RosterId=r.Id AND rel.ClientId=r.ClientId
           ORDER BY rel.ReleasedAt DESC,rel.Id DESC LIMIT 1)
        WHERE r.ClientId=@ClientId AND (@SourceId IS NULL OR r.Id=@SourceId)
          AND (@EmployeeId IS NULL OR (
              COALESCE(r.EmployeeId,c.EmployeeId)=@EmployeeId
              AND (c.EmployeeId IS NULL OR c.EmployeeId=@EmployeeId)
              AND NOT EXISTS(SELECT 1 FROM recruitment_document_roster other
                WHERE other.ClientId=r.ClientId AND other.CandidateId=c.Id AND other.EmployeeId<>@EmployeeId)))
        """;

    internal static async Task<Letter?> ResolveAsync(MySqlConnection db, string sourceType, long sourceId, int clientId,
        int? employeeId = null)
    {
        if (clientId <= 0 || sourceId <= 0 || employeeId is <= 0 || sourceType is not ("Offer" or "Roster")) return null;
        return await db.QuerySingleOrDefaultAsync<Letter>(sourceType == "Offer" ? PipelineSql : RosterSql,
            new { SourceId = sourceId, ClientId = clientId, EmployeeId = employeeId });
    }

    internal static async Task<Guid?> CandidateDocumentAsync(MySqlConnection db, long offerId, int clientId,
        long applicationId, long candidateId)
    {
        var letter = await ResolveAsync(db, "Offer", offerId, clientId);
        return letter?.ApplicationId == applicationId && letter.CandidateId == candidateId ? letter.PublicId : null;
    }

    private async Task<MySqlConnection> OpenAsync(CancellationToken ct)
    {
        var db = new MySqlConnection(configuration.GetConnectionString("Default"));
        try { await db.OpenAsync(ct); return db; }
        catch { await db.DisposeAsync(); throw; }
    }

    // Only use a release already bound to the authenticated joining session or the authorized staff request.
    internal async Task<IResult> ReadDeliveredRosterAsync(int clientId, long rosterId, long releaseId, string hash, HttpContext http)
    {
        RecruitmentJoiningSignInEndpoints.PrivateResponse(http);
        await using var db = await OpenAsync(http.RequestAborted);
        return await ReadRosterPdfAsync(db, clientId, rosterId, releaseId, hash);
    }

    private static async Task<IResult> ReadRosterPdfAsync(MySqlConnection db, int clientId, long rosterId,
        long releaseId, string? expectedHash = null)
    {
        var release = await db.QuerySingleOrDefaultAsync<(byte[] Bytes, string Hash)>("""
            SELECT PdfBytes,PdfHash FROM recruitment_document_roster_releases
            WHERE Id=@ReleaseId AND ClientId=@ClientId AND RosterId=@RosterId
            """, new { ReleaseId = releaseId, ClientId = clientId, RosterId = rosterId });
        if (release.Bytes is null || expectedHash is not null && expectedHash != release.Hash) return Results.NotFound();
        var bytes = await RecruitmentDocumentRepository.MaterializeOfferPdfAsync(db, releaseId, clientId, release.Bytes, release.Hash);
        return Results.File(bytes, "application/pdf");
    }

    private static async Task<int?> EmployeeClientAsync(MySqlConnection db, AuthUser actor)
    {
        if (!AttachmentRepository.CanUseEmployeeProfileDocuments(actor)) return null;
        var client = await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM employees WHERE Id=@EmployeeId AND IsActive=TRUE", new { actor.EmployeeId });
        return client.HasValue && AttachmentRepository.EmployeeDocumentClientAllowed(actor, actor.EmployeeId!.Value, client.Value) ? client : null;
    }

    internal async Task<IResult> EmployeeListAsync(AuthUser actor, HttpContext http)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        await using var db = await OpenAsync(http.RequestAborted);
        var client = await EmployeeClientAsync(db, actor);
        if (client is null) return Results.StatusCode(403);
        var parameters = new { ClientId = client.Value, actor.EmployeeId, SourceId = (long?)null };
        var offers = await db.QueryAsync<Letter>(PipelineSql, parameters);
        var roster = await db.QueryAsync<Letter>(RosterSql, parameters);
        return Results.Ok(offers.Concat(roster).OrderByDescending(row => row.SourceId)
            .Select(row => new { row.SourceType, row.SourceId, row.OfferNumber, row.PositionTitle }));
    }

    internal static bool CanReadHr(AuthUser actor, int clientId, string sourceType) =>
        actor.Id > 0 && actor.IsActive && !actor.MustChangePassword && SelectedClientAccess.Allows(actor, clientId)
        && (!actor.ClientId.HasValue || actor.ClientId == clientId)
        && (sourceType == "Roster" ? RecruitmentPermissions.Has(actor, "recruitment.offer.issue")
            : sourceType == "Offer" && RecruitmentPermissions.Has(actor, "recruitment.offer.manage", "recruitment.offer.issue",
                "recruitment.proposal.manage", "recruitment.proposal.approve"));

    // The employee route never accepts a caller-supplied employee ID or client scope.
    internal async Task<IResult> ReadAsync(string sourceType, long sourceId, int? hrClientId, AuthUser actor, HttpContext http)
    {
        http.Response.Headers.CacheControl = "private, no-store";
        http.Response.Headers["Referrer-Policy"] = "no-referrer";
        http.Response.Headers["X-Content-Type-Options"] = "nosniff";
        await using var db = await OpenAsync(http.RequestAborted);
        var client = hrClientId ?? await EmployeeClientAsync(db, actor);
        if (client is null || hrClientId.HasValue && !CanReadHr(actor, client.Value, sourceType)) return Results.StatusCode(403);
        var letter = await ResolveAsync(db, sourceType, sourceId, client.Value, hrClientId.HasValue ? null : actor.EmployeeId);
        if (letter is null) return Results.NotFound();
        if (hrClientId.HasValue)
        {
            var allowed = sourceType == "Roster"
                ? await RecruitmentAccessScope.CanAccessWorkLocationIdAsync(db, actor, client.Value, letter.WorkLocationId)
                : await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, actor, letter.ApplicationId)
                  && await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, letter.ApplicationId, actor);
            if (!allowed) return Results.NotFound();
        }
        if (letter.ReleaseId is long releaseId)
            return await ReadRosterPdfAsync(db, letter.ClientId, letter.SourceId, releaseId);
        if (letter.PublicId is not Guid publicId) return Results.NotFound();
        var ip = http.Connection.RemoteIpAddress?.ToString() ?? "";
        var agent = http.Request.Headers.UserAgent.ToString();
        if (hrClientId.HasValue)
        {
            var (file, server, _) = await attachments.GetForContentAsync(publicId, actor, "HR_OFFER_VIEW", ip, agent);
            return file is null || server is null ? Results.NotFound() : new AttachmentContentResult(storage, server, file, true);
        }
        return await attachments.ReadEmployeeOfferAsync(actor, letter, storage, ip, agent);
    }

    internal static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        app.MapGet("/api/recruitment/offers/current/{sourceType}/{sourceId:long}/pdf",
            (CurrentOfferLetterService service, HttpContext http, string sourceType, long sourceId, int clientId) =>
                service.ReadAsync(sourceType, sourceId, clientId, currentUser(http), http));
        app.MapGet("/api/ess/profile/offer-letters", (CurrentOfferLetterService service, HttpContext http) =>
            service.EmployeeListAsync(currentUser(http), http));
        app.MapGet("/api/ess/profile/offer-letters/{sourceType}/{sourceId:long}/pdf",
            (CurrentOfferLetterService service, HttpContext http, string sourceType, long sourceId) =>
                service.ReadAsync(sourceType, sourceId, null, currentUser(http), http));
    }
}
