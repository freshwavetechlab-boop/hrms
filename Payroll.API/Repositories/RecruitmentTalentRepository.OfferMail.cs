using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    private static async Task ApplyNativeOfferMailStatesAsync(MySqlConnection db, List<RecruitmentOffer> offers)
    {
        if (offers.Count == 0) return;
        var ids = offers.Select(row => row.Id).ToArray();
        var addresses = (await db.QueryAsync<NativeOfferMailAddress>("""
SELECT offerRow.Id,candidate.Email
FROM recruitment_offers offerRow
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId AND applicationRow.ClientId=offerRow.ClientId
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
WHERE offerRow.Id IN @Ids
""", new { Ids = ids })).ToDictionary(row => row.Id, row => row.Email);
        var receipts = new Dictionary<long, NativeOfferMailReceipt>();
        var tableCount = await db.ExecuteScalarAsync<int>("""
SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
 AND TABLE_NAME IN ('notification_queue','notification_queue_attachments','notification_logs','entity_attachments')
""");
        if (tableCount == 4)
        {
            var attempts = await db.QueryAsync<NativeOfferMailReceipt>("""
SELECT offerRow.Id,q.Status,q.SentAt,
 (SELECT log.Status FROM notification_logs log
  WHERE log.QueueId=q.Id AND log.Status IN ('Bounced','Deferred','Delivered')
    AND LOWER(TRIM(CONVERT(log.Recipient USING utf8mb4))) COLLATE utf8mb4_bin
      =LOWER(TRIM(CONVERT(candidate.Email USING utf8mb4))) COLLATE utf8mb4_bin
  ORDER BY log.CreatedAt DESC,log.Id DESC LIMIT 1) DeliveryReport
FROM recruitment_offers offerRow
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId AND applicationRow.ClientId=offerRow.ClientId
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
JOIN entity_attachments attachment ON CONVERT(attachment.public_id USING ascii)=CONVERT(offerRow.OfferLetterAttachmentPublicId USING ascii)
 AND attachment.client_id=offerRow.ClientId AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=candidate.Id
 AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
JOIN notification_queue_attachments queuedAttachment ON queuedAttachment.EntityAttachmentId=attachment.id
JOIN notification_queue q ON q.Id=queuedAttachment.QueueId AND q.ClientId=offerRow.ClientId
 AND q.ResourceType='RecruitmentOffer' AND q.ResourceId=CAST(offerRow.Id AS CHAR)
 AND q.EventCode='RECRUITMENT_OFFER_MILESTONE'
 AND LOWER(TRIM(CONVERT(JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')) USING utf8mb4))) COLLATE utf8mb4_bin
   =LOWER(TRIM(CONVERT(candidate.Email USING utf8mb4))) COLLATE utf8mb4_bin
WHERE offerRow.Id IN @Ids
ORDER BY q.Id DESC
""", new { Ids = ids });
            foreach (var attempt in attempts) receipts.TryAdd(attempt.Id, attempt);
        }
        foreach (var offer in offers)
        {
            if (!addresses.TryGetValue(offer.Id, out var email)) continue;
            if (!ExcelPayslipRepository.TryEmail(email, out _))
                (offer.OfferMailState, offer.OfferMailMessage) = (string.IsNullOrWhiteSpace(email) ? "Email missing" : "Invalid email", "Add a valid candidate email address.");
            else if (receipts.TryGetValue(offer.Id, out var receipt))
                (offer.OfferMailState, offer.OfferMailMessage) = receipt switch
                {
                    { DeliveryReport: "Bounced" } => ("Bounced", "The email bounced. Review the recipient address."),
                    { DeliveryReport: "Deferred" } => ("Check delivery", "The recipient server deferred delivery. Check the mailbox."),
                    { Status: "Sent" } or { SentAt: not null } => ("Sent", "This version was accepted by the mail server."),
                    { Status: "Pending" or "Queued" or "Retry" or "Processing" or "Sending" } => ("Queued", "Email delivery is in progress."),
                    { Status: "Failed" } => ("Send failed", "The email could not be sent. Check the mailbox."),
                    _ => ("Check delivery", "Check the mailbox for the last send attempt.")
                };
            else
                (offer.OfferMailState, offer.OfferMailMessage) = offer.Status switch
                {
                    "Pending Approval" => ("Awaiting approval", "The offer must be approved before emailing."),
                    "Rejected" or "Withdrawn" or "Expired" => ("Closed", "The offer is closed."),
                    "Draft" when offer.OfferLetterAttachmentPublicId.HasValue => ("Not sent", "Review the offer and its approval requirements."),
                    "Approved" or "Pending Candidate" or "Released" when offer.OfferLetterAttachmentPublicId.HasValue => ("Ready to send", "The offer can be emailed from this row."),
                    _ when !offer.OfferLetterAttachmentPublicId.HasValue => ("Needs details", "An offer letter is required before emailing."),
                    _ => ("Check delivery", "No verified email delivery was found. Check the mailbox.")
                };
        }
    }

    private sealed class NativeOfferMailAddress
    {
        public long Id { get; set; }
        public string Email { get; set; } = "";
    }

    private sealed class NativeOfferMailReceipt
    {
        public long Id { get; set; }
        public string Status { get; set; } = "";
        public DateTime? SentAt { get; set; }
        public string? DeliveryReport { get; set; }
    }

    public async Task<RecruitmentOfferReleaseIntent?> GetOfferReleaseIntentAsync(long offerId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var offer = (await OfferRowsAsync(db, user, null, null)).FirstOrDefault(row => row.Id == offerId);
        if (offer is null) return null;
        var alreadyReleased = offer.Status == "Pending Candidate";
        if (offer.Status is not ("Draft" or "Approved" or "Pending Candidate"))
            throw new InvalidOperationException("Only a draft or approved offer can be submitted or released.");
        var (policy, error) = alreadyReleased ? ((PipelineOfferPolicyContext?)null, "") : await PipelineOfferPolicyAsync(db, offer.ApplicationId, offer.OfferedCtc,
            offer.Currency, offer.Id, offer.StageOfferConfigurationId, offer.PipelineStageInstanceId);
        if (!string.IsNullOrWhiteSpace(error)) throw new InvalidOperationException(error);
        if (!alreadyReleased && offer.StageOfferConfigurationId.HasValue && policy is null)
            throw new InvalidOperationException("The pipeline offer configuration used by this offer is no longer available. Restore the published pipeline configuration before release.");
        if (policy is { VarianceExceeded: true, RequireApprovalWhenVarianceExceeded: false })
            throw new InvalidOperationException("The offer exceeds the allowed budget. Reduce the CTC or configure a budget-variance approval workflow before release.");
        var globalApprovalEnabled = !alreadyReleased && policy is null && (await FeatureSettingsAsync(db, offer.ClientId)).EnableOfferApproval;
        var requiresApproval = !alreadyReleased && OfferMailRequiresApproval(offer.Status, policy is not null,
            policy?.ApprovalWorkflowId, policy?.VarianceExceeded ?? false,
            policy?.RequireApprovalWhenVarianceExceeded ?? false, globalApprovalEnabled);
        var recipient = await db.QuerySingleAsync<OfferMailIntentRecipient>(@"SELECT candidate.Email CandidateEmail,
COALESCE(attachment.original_file_name,'') FileName,COALESCE(attachment.file_size_bytes,0) FileSizeBytes
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
LEFT JOIN entity_attachments attachment ON attachment.public_id=@PublicId AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
WHERE applicationRow.Id=@ApplicationId AND applicationRow.ClientId=@ClientId",
            new { offer.ApplicationId, offer.ClientId, PublicId = offer.OfferLetterAttachmentPublicId?.ToString() });
        return new(requiresApproval, recipient.CandidateEmail, recipient.FileName, recipient.FileSizeBytes);
    }

    internal static bool OfferMailRequiresApproval(string status, bool hasPipelinePolicy, long? approvalWorkflowId,
        bool varianceExceeded, bool requireVarianceApproval, bool globalApprovalEnabled) =>
        status != "Approved" && (hasPipelinePolicy
            ? (varianceExceeded && requireVarianceApproval) || approvalWorkflowId is > 0
            : globalApprovalEnabled);

    private sealed class OfferMailIntentRecipient
    {
        public string CandidateEmail { get; set; } = "";
        public string FileName { get; set; } = "";
        public long FileSizeBytes { get; set; }
    }
}
