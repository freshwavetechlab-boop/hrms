using System.Globalization;
using System.Text.Json;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    internal const string FinalOfferResource = "RecruitmentFinalOffer";
    private const string FinalDocumentEvent = "FinalDocumentGenerated";

    // Reuse workflow instances/history as approval versions and immutable document receipts.
    // Never reset Accepted, replace the original letter, or infer approval from acceptance.
    public async Task<(RecruitmentOffer? Row, string Error)> RequestFinalOfferAsync(long offerId, AuthUser user,
        CancellationToken cancellationToken = default, RecruitmentFinalOfferRevisionRequest? revision = null,
        int? selectedClientId = null)
    {
        var displayName = revision?.CandidateName?.Trim() ?? "";
        var note = revision?.Note?.Trim() ?? "";
        if (displayName.Length > 160 || displayName.Any(char.IsControl) || ContainsFinalOfferToken(displayName))
            return (null, "Enter a candidate name of up to 160 characters on one line.");
        if (note.Length > 500 || note.Any(character => char.IsControl(character) && character is not ('\r' or '\n' or '\t')) || ContainsFinalOfferToken(note))
            return (null, "Enter a correction of up to 500 characters without template placeholders.");

        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        await using var tx = await db.BeginTransactionAsync(cancellationToken);
        var offer = await db.QueryFirstOrDefaultAsync<RecruitmentOffer>(
            @"SELECT o.*,a.CandidateId,TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))) CandidateName,p.PositionTitle
FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId
JOIN recruitment_candidates c ON c.Id=a.CandidateId JOIN recruitment_open_positions p ON p.Id=a.PositionId
WHERE o.Id=@Id AND (@ClientId IS NULL OR o.ClientId=@ClientId)
AND (@SelectedClientId IS NULL OR o.ClientId=@SelectedClientId) FOR UPDATE",
            new { Id = offerId, user.ClientId, SelectedClientId = selectedClientId }, tx);
        if (offer is null) return (null, "Offer was not found.");
        if (revision is not null && !await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, offer.ApplicationId, user, tx))
            return (null, "Offer was not found.");
        if (offer.Status != "Accepted") return (null, "Candidate acceptance is required before final departmental approval.");
        var clientId = offer.ClientId;
        await db.ExecuteScalarAsync<int>("SELECT Id FROM clients WHERE Id=@Id FOR UPDATE", new { Id = clientId }, tx);
        var signing = await ResolveSigningSettingsAsync(db, clientId, tx);
        var approverId = signing.FinalApproverUserId ?? 0;
        if (!signing.Enabled || approverId <= 0)
            return (null, "Configure and enable this client's post-acceptance final signatory first.");
        var valid = await db.ExecuteScalarAsync<int>(
            "SELECT COUNT(*) FROM authusers WHERE Id=@Id AND IsActive=TRUE AND (ClientId IS NULL OR ClientId=@ClientId)",
            new { Id = approverId, ClientId = clientId }, tx);
        if (valid != 1) return (null, "The configured final signatory is inactive or outside this client.");
        var latest = await db.QueryFirstOrDefaultAsync<WorkflowInstance>(
            "SELECT * FROM workflowinstances WHERE ResourceType=@Type AND ResourceId=@Id ORDER BY Id DESC LIMIT 1",
            new { Type = FinalOfferResource, Id = offerId.ToString(CultureInfo.InvariantCulture) }, tx);
        long? previousDocumentWorkflow = null;
        if (revision is not null)
        {
            if (latest?.Status == "Pending")
                return (null, "A final offer revision is already awaiting departmental approval.");

            var previous = await db.QueryFirstOrDefaultAsync<FinalOfferApproval>(@"
SELECT w.Id,w.PayloadJson FROM workflowinstances w
JOIN workflowhistory h ON h.InstanceId=w.Id AND h.Action=@Event
JOIN entity_attachments a ON CONVERT(a.public_id USING ascii)=CONVERT(h.Comment USING ascii) AND a.client_id=@ClientId
    AND a.entity_type='CANDIDATE' AND a.entity_id=@CandidateId AND a.is_current=TRUE AND a.is_deleted=FALSE
WHERE w.ResourceType=@Type AND w.ResourceId=@Id AND w.Status='Approved'
ORDER BY w.Id DESC,h.Id DESC LIMIT 1", new
            {
                Event = FinalDocumentEvent, offer.ClientId, offer.CandidateId, Type = FinalOfferResource,
                Id = offerId.ToString(CultureInfo.InvariantCulture)
            }, tx);
            if (previous is null)
                return (null, "Generate the first final signed offer before requesting a revision.");
            previousDocumentWorkflow = previous.Id;
            if (latest?.Status == "Approved" && latest.Id != previousDocumentWorkflow
                && !await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(
SELECT 1 FROM workflowhistory WHERE InstanceId=@Id AND Action='FinalDocumentFailed')", new { latest.Id }, tx))
                return (null, "Finish generating the currently approved final offer before requesting another revision.");
            if (revision.CandidateName is null || revision.Note is null)
            {
                using var previousPayload = JsonDocument.Parse(previous.PayloadJson);
                var fields = previousPayload.RootElement;
                if (revision.CandidateName is null && fields.TryGetProperty("FinalOfferDisplayName", out var savedName) && savedName.ValueKind == JsonValueKind.String)
                    displayName = savedName.GetString() ?? "";
                if (revision.Note is null && fields.TryGetProperty("FinalOfferRevisionNote", out var savedNote) && savedNote.ValueKind == JsonValueKind.String)
                    note = savedNote.GetString() ?? "";
            }
        }
        else if (latest?.Status is "Pending" or "Approved")
        {
            await tx.CommitAsync(cancellationToken);
            if (latest.Status == "Approved") return await GenerateFinalOfferAsync(offerId, latest.Id, user, cancellationToken);
            return ((await OfferRowsAsync(db, user, offer.ApplicationId, null)).First(row => row.Id == offerId), "");
        }
        var code = $"FINAL_OFFER_{clientId}_{approverId}";
        await db.ExecuteAsync(@"INSERT INTO workflowmasters(ClientId,Code,Name,ResourceType,IsActive)
VALUES(@ClientId,@Code,'Final offer: departmental approval',@Type,TRUE) ON DUPLICATE KEY UPDATE Id=Id",
            new { ClientId = clientId, Code = code, Type = FinalOfferResource }, tx);
        var workflowId = await db.ExecuteScalarAsync<int>(
            "SELECT Id FROM workflowmasters WHERE ClientId=@ClientId AND Code=@Code AND IsActive=TRUE FOR UPDATE",
            new { ClientId = clientId, Code = code }, tx);
        if (workflowId <= 0) return (null, "The final offer approval workflow is inactive.");
        await db.ExecuteAsync(@"INSERT IGNORE INTO workflowstages(WorkflowId,StageOrder,Name,ApproverType,ApproverUserId)
VALUES(@Id,1,'Approve final signed offer','Specific User',@ApproverId)", new { Id = workflowId, ApproverId = approverId }, tx);
        var stages = (await db.QueryAsync<WorkflowStage>("SELECT * FROM workflowstages WHERE WorkflowId=@Id", new { Id = workflowId }, tx)).ToList();
        if (stages.Count != 1 || stages[0].ApproverType != "Specific User" || stages[0].ApproverUserId != approverId)
            return (null, "Final offer workflow must match the configured authorized signatory.");
        // Snapshot the bundled reference wording; existing generic/issued templates remain untouched.
        var body = BrandedOfferPdfService.DefaultTemplate;
        var instance = await workflows.StartInTransactionAsync(db, tx, new StartWorkflowRequest
        {
            WorkflowId = workflowId, ResourceType = FinalOfferResource, ResourceId = offerId.ToString(CultureInfo.InvariantCulture),
            PayloadJson = JsonSerializer.Serialize(new { OfferId = offerId, offer.OfferNumber, offer.ApplicationId,
                offer.ClientId, offer.CandidateName, FinalOfferDisplayName = displayName, FinalOfferRevisionNote = note,
                offer.PositionTitle, offer.OfferedCtc, offer.Currency, offer.ProposedJoiningDate, OfferTemplateId = 0L,
                OfferLetterTemplateHash = BrandedOfferPdfService.TemplateHash(body), FinalOfferBody = body,
                OriginalOfferAttachment = offer.OfferLetterAttachmentPublicId, FinalApproverUserId = approverId,
                PreviousFinalOfferWorkflowInstanceId = previousDocumentWorkflow })
        }, user.Id);
        if (instance is null) return (null, "The departmental approval task could not be created.");
        await tx.CommitAsync(cancellationToken);
        return ((await OfferRowsAsync(db, user, offer.ApplicationId, null)).First(row => row.Id == offerId), "");
    }

    private static bool ContainsFinalOfferToken(string value) =>
        value.Contains("[[", StringComparison.Ordinal) || value.Contains("]]", StringComparison.Ordinal)
        || value.Contains("{{", StringComparison.Ordinal) || value.Contains("}}", StringComparison.Ordinal);

    public async Task TryRequestAcceptedFinalOfferAsync(long offerId, AuthUser user)
    {
        try
        {
            await using var db = Db(); await db.OpenAsync();
            var clientId = await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM recruitment_offers WHERE Id=@Id AND (@ClientId IS NULL OR ClientId=@ClientId)", new { Id = offerId, user.ClientId });
            if (!clientId.HasValue || !(await ResolveSigningSettingsAsync(db, clientId.Value)).Enabled) return;
            var result = await RequestFinalOfferAsync(offerId, user);
            if (result.Row is null) logger.LogWarning("Offer {OfferId} final approval needs attention: {Reason}", offerId, result.Error);
        }
        catch (Exception exception)
        {
            // Acceptance is already committed. A document/configuration outage must not report a failed acceptance.
            logger.LogError(exception, "Accepted offer {OfferId} final approval needs retry from Offers", offerId);
        }
    }

    public async Task TryRequestAcceptedFinalOfferForApplicationAsync(long applicationId, AuthUser user)
    {
        try
        {
            await using var db = Db();
            var id = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_offers
WHERE ApplicationId=@ApplicationId AND Status='Accepted' AND (@ClientId IS NULL OR ClientId=@ClientId) ORDER BY Id DESC LIMIT 1",
                new { ApplicationId = applicationId, user.ClientId });
            if (id.HasValue) await TryRequestAcceptedFinalOfferAsync(id.Value,user);
        }
        catch (Exception exception) { logger.LogError(exception, "Accepted application {ApplicationId} final approval needs retry", applicationId); }
    }

    public async Task<(RecruitmentOffer? Row, string Error)> GenerateFinalOfferAsync(long offerId, long instanceId,
        AuthUser user, CancellationToken cancellationToken = default)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var key = $"final-offer:{db.Database}:{offerId}";
        if (await db.ExecuteScalarAsync<int>("SELECT GET_LOCK(@Key,0)", new { Key = key }) != 1)
            return (null, "This offer's final letter is already being processed. Refresh shortly.");
        try
        {
            var result = await GenerateOfferLetterAsync(offerId, user, "", "Final departmental approval", cancellationToken, instanceId);
            if (result.Row is null)
                await db.ExecuteAsync(@"INSERT INTO workflowhistory(InstanceId,Action,ActorUserId,Comment)
SELECT Id,'FinalDocumentFailed',@UserId,@Error FROM workflowinstances WHERE Id=@Id AND ResourceType=@Type AND ResourceId=@OfferId",
                    new { Id = instanceId, Type = FinalOfferResource, OfferId = offerId.ToString(CultureInfo.InvariantCulture), UserId = user.Id, Error = result.Error[..Math.Min(450, result.Error.Length)] });
            return result;
        }
        finally { await db.ExecuteScalarAsync<int>("SELECT RELEASE_LOCK(@Key)", new { Key = key }); }
    }

    private sealed class FinalOfferApproval
    {
        public long Id { get; set; }
        public string Status { get; set; } = "";
        public string PayloadJson { get; set; } = "{}";
        public string? AttachmentId { get; set; }
    }
}
