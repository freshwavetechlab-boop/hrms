using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    internal const string FinalOfferMailEvent = "RECRUITMENT_FINAL_OFFER";
    internal const string NativeOfferAcceptedAtSql = """
COALESCE(q.SentAt,(SELECT MAX(log.CreatedAt) FROM notification_logs log WHERE log.QueueId=q.Id AND log.Status='Sent'))
""";
    internal const string NativeOfferDeliveryReportSql = """
(SELECT log.Status FROM notification_logs log
 WHERE log.QueueId=q.Id AND log.Status IN ('Bounced','Deferred','Delivered')
   AND LOWER(TRIM(CONVERT(log.Recipient USING utf8mb4))) COLLATE utf8mb4_bin
     =LOWER(TRIM(CONVERT(JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')) USING utf8mb4))) COLLATE utf8mb4_bin
 ORDER BY log.CreatedAt DESC,log.Id DESC LIMIT 1)
""";

    private static async Task ApplyNativeOfferMailStatesAsync(MySqlConnection db, List<RecruitmentOffer> offers)
    {
        if (offers.Count == 0) return;
        var ids = offers.Select(row => row.Id).ToArray();
        var attempts = Array.Empty<NativeOfferMailReceipt>();
        var tableCount = await db.ExecuteScalarAsync<int>("""
SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
 AND TABLE_NAME IN ('notification_queue','notification_queue_attachments','notification_logs','entity_attachments','attachment_attributes')
""");
        if (tableCount == 5)
        {
            attempts = (await db.QueryAsync<NativeOfferMailReceipt>($"""
SELECT offerRow.Id,q.Status,{NativeOfferAcceptedAtSql} SentAt,q.CreatedAt,attachment.public_id DocumentPublicId,
 COALESCE(JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')),'') Recipient,q.EventCode=@FinalEvent IsFinal,
 {NativeOfferDeliveryReportSql} DeliveryReport,
 EXISTS(SELECT 1 FROM recruitment_audit correction
 WHERE correction.EntityType='RecruitmentOffer' AND correction.EntityId=offerRow.Id
 AND correction.Action='OFFER_PDF_CORRECTED'
 AND JSON_UNQUOTE(JSON_EXTRACT(correction.OldValueJson,'$.attachmentPublicId'))=attachment.public_id
 AND JSON_UNQUOTE(JSON_EXTRACT(correction.NewValueJson,'$.attachmentPublicId'))=offerRow.OfferLetterAttachmentPublicId
 AND JSON_EXTRACT(correction.NewValueJson,'$.clientId')=offerRow.ClientId) IsCorrectionSource
FROM recruitment_offers offerRow
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId AND applicationRow.ClientId=offerRow.ClientId
JOIN notification_queue q ON q.ClientId=offerRow.ClientId
 AND q.ResourceType='RecruitmentOffer' AND q.ResourceId=CAST(offerRow.Id AS CHAR)
 AND q.EventCode IN ('RECRUITMENT_OFFER_MILESTONE',@FinalEvent)
JOIN notification_queue_attachments queuedAttachment ON queuedAttachment.QueueId=q.Id
JOIN entity_attachments attachment ON attachment.id=queuedAttachment.EntityAttachmentId
 AND attachment.client_id=offerRow.ClientId AND attachment.entity_type='CANDIDATE'
 AND attachment.entity_id=applicationRow.CandidateId AND attachment.is_deleted=FALSE
JOIN attachment_attributes attributeRow ON attributeRow.id=attachment.attachment_attribute_id AND attributeRow.attribute_code='OFFER_LETTER'
WHERE offerRow.Id IN @Ids
ORDER BY q.Id DESC
""", new { Ids = ids, FinalEvent = FinalOfferMailEvent })).ToArray();
        }
        var receipts = attempts.ToLookup(attempt => (attempt.Id, attempt.IsFinal));
        foreach (var offer in offers)
        {
            var email = offer.MailRecipient;
            var originalAttempts = receipts[(offer.Id, false)];
            var finalAttempts = receipts[(offer.Id, true)];
            offer.LastSentOfferDocumentPublicId = LastSentDocument(originalAttempts);
            offer.LastSentFinalOfferDocumentPublicId = LastSentDocument(finalAttempts);
            var validEmail = ExcelPayslipRepository.TryEmail(email, out var destination);
            var receipt = originalAttempts.FirstOrDefault(attempt => attempt.DocumentPublicId == offer.OfferLetterAttachmentPublicId
                && attempt.Recipient.Trim().Equals(destination, StringComparison.OrdinalIgnoreCase));
            if (!validEmail)
                (offer.OfferMailState, offer.OfferMailMessage) = (string.IsNullOrWhiteSpace(email) ? "Email missing" : "Invalid email", "Add a valid candidate email address.");
            else if (receipt is not null)
                (offer.OfferMailState, offer.OfferMailMessage) = MailState(receipt);
            else if (originalAttempts.FirstOrDefault(attempt => attempt.IsCorrectionSource
                && (attempt.SentAt.HasValue || attempt.Status == "Sent")
                && attempt.Recipient.Trim().Equals(destination, StringComparison.OrdinalIgnoreCase)) is { } original)
            {
                var delivery = MailState(original);
                offer.OfferMailState = delivery.State;
                offer.OfferMailMessage = (delivery.State == "Sent" ? "The original letter was emailed." : delivery.Message)
                    + " The corrected PDF is available in the portal only.";
            }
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
            if (offer.FinalApprovalStatus == "Not requested") continue;
            if (offer.Status != "Accepted")
                (offer.FinalOfferMailState, offer.FinalOfferMailMessage) = ("Closed", "Only an accepted offer can be sent as a final signed offer.");
            else if (offer.FinalApprovalStatus != "Approved")
                (offer.FinalOfferMailState, offer.FinalOfferMailMessage) = ("Awaiting approval", "The final offer must be approved before emailing.");
            else if (!Guid.TryParse(offer.FinalOfferLetterAttachmentPublicId, out var finalDocument))
                (offer.FinalOfferMailState, offer.FinalOfferMailMessage) = ("Needs details", "Generate the approved final signed offer before emailing.");
            else if (!validEmail)
                (offer.FinalOfferMailState, offer.FinalOfferMailMessage) = (offer.OfferMailState, offer.OfferMailMessage);
            else
            {
                var finalReceipt = finalAttempts.FirstOrDefault(attempt => attempt.DocumentPublicId == finalDocument
                    && attempt.Recipient.Trim().Equals(destination, StringComparison.OrdinalIgnoreCase));
                (offer.FinalOfferMailState, offer.FinalOfferMailMessage) = finalReceipt is not null
                    ? MailState(finalReceipt) : ("Ready to send", "The approved final signed offer can be emailed from this row.");
            }
        }
    }

    private static Guid? LastSentDocument(IEnumerable<NativeOfferMailReceipt> attempts) =>
        attempts.Where(attempt => attempt.Status == "Sent" || attempt.SentAt.HasValue)
            .OrderByDescending(attempt => attempt.SentAt ?? attempt.CreatedAt)
            .Select(attempt => (Guid?)attempt.DocumentPublicId).FirstOrDefault();

    internal async Task RetryQuickOfferMailAsync(long offerId, int clientId, AuthUser user)
    {
        var offer = await GetOfferAsync(offerId, user, clientId, includeMailState: true);
        if (offer is null || !RecruitmentPermissions.Has(user, "recruitment.offer.issue")) throw new UnauthorizedAccessException();
        if (offer.Status is not ("Pending Candidate" or "Released") || offer.OfferMailState != "Send failed"
            || !offer.OfferLetterAttachmentPublicId.HasValue)
            throw new InvalidOperationException("Only a failed email for the current released offer can be retried.");
        await using var db = Db();
        await db.OpenAsync();
        var queueId = await db.QueryFirstOrDefaultAsync<long?>(@"
SELECT q.Id FROM notification_queue q
JOIN notification_queue_attachments queued ON queued.QueueId=q.Id
JOIN entity_attachments file ON file.id=queued.EntityAttachmentId AND file.public_id=@DocumentId AND file.is_deleted=FALSE
WHERE q.ClientId=@ClientId AND q.ResourceType='RecruitmentOffer' AND q.ResourceId=@OfferId
AND q.EventCode='RECRUITMENT_OFFER_MILESTONE' AND q.Status='Failed' AND q.SentAt IS NULL
AND LOWER(TRIM(JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]'))))=LOWER(TRIM(@Email))
ORDER BY q.Id DESC LIMIT 1", new
        {
            ClientId = clientId, OfferId = offerId.ToString(System.Globalization.CultureInfo.InvariantCulture),
            Email = offer.MailRecipient, DocumentId = offer.OfferLetterAttachmentPublicId.Value.ToString()
        });
        if (!queueId.HasValue || await db.ExecuteAsync(@"
UPDATE notification_queue SET Status='Pending',RetryCount=0,ErrorMessage=''
WHERE Id=@QueueId AND Status='Failed' AND SentAt IS NULL
AND NOT EXISTS(SELECT 1 FROM notification_logs WHERE QueueId=@QueueId AND Status='Sent')", new { QueueId = queueId.Value }) != 1)
            throw new InvalidOperationException("No failed unsent delivery was found. Refresh the offer before retrying.");
    }

    private static (string State, string Message) MailState(NativeOfferMailReceipt receipt) => receipt switch
    {
        { DeliveryReport: "Bounced" } => ("Bounced", "The email bounced. Review the recipient address."),
        { DeliveryReport: "Deferred" } => ("Check delivery", "The recipient server deferred delivery. Check the mailbox."),
        { Status: "Sent" } or { SentAt: not null } => ("Sent", "This version was accepted by the mail server."),
        { Status: "Pending" or "Queued" or "Retry" or "Processing" or "Sending" } => ("Queued", "Email delivery is in progress."),
        { Status: "Failed" or "Cancelled" } => ("Send failed", "The email could not be sent. Check the mailbox."),
        _ => ("Check delivery", "Check the mailbox for the last send attempt.")
    };

    private sealed class NativeOfferMailReceipt
    {
        public long Id { get; set; }
        public string Status { get; set; } = "";
        public DateTime? SentAt { get; set; }
        public DateTime CreatedAt { get; set; }
        public string? DeliveryReport { get; set; }
        public bool IsFinal { get; set; }
        public bool IsCorrectionSource { get; set; }
        public Guid DocumentPublicId { get; set; }
        public string Recipient { get; set; } = "";
    }

    public async Task<RecruitmentOfferReleaseIntent?> GetOfferReleaseIntentAsync(long offerId, AuthUser user, bool finalSigned = false)
    {
        await using var db = Db();
        await db.OpenAsync();
        var offer = (await OfferRowsAsync(db, user, null, null, offerId: offerId)).SingleOrDefault();
        if (offer is null) return null;
        if (finalSigned)
        {
            var document = await ReadFinalOfferMailDocumentAsync(db, offer.Id, offer.ClientId);
            if (document is null) throw new InvalidOperationException("Generate the current approved final signed offer before emailing.");
            return new(false, document.Email, document.FileName, document.FileSizeBytes);
        }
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

    internal static Task<FinalOfferMailDocument?> ReadFinalOfferMailDocumentAsync(MySqlConnection db, long offerId,
        int clientId, MySqlTransaction? tx = null) => db.QuerySingleOrDefaultAsync<FinalOfferMailDocument>("""
SELECT attachment.id AttachmentId,attachment.public_id DocumentPublicId,attachment.original_file_name FileName,attachment.file_size_bytes FileSizeBytes,
 o.OfferNumber,o.Currency,o.OfferedCtc,o.ProposedJoiningDate,a.Id ApplicationId,a.CandidateId,c.Email,c.CandidateCode,
 COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(w.PayloadJson,'$.FinalOfferDisplayName')),''),
    NULLIF(JSON_UNQUOTE(JSON_EXTRACT(w.PayloadJson,'$.CandidateName')),''),TRIM(CONCAT_WS(' ',c.FirstName,c.LastName))) CandidateName,
 COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(w.PayloadJson,'$.PositionTitle')),''),p.PositionTitle) PositionTitle,
 p.JobLocation WorkLocation,COALESCE((SELECT Name FROM clients WHERE Id=o.ClientId),'') ClientName,
 COALESCE((SELECT Name FROM organizations ORDER BY Id LIMIT 1),'') OrganizationName
FROM recruitment_offers o
JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId AND a.ClientId=o.ClientId
JOIN recruitment_candidates c ON c.Id=a.CandidateId
JOIN recruitment_open_positions p ON p.Id=a.PositionId
JOIN workflowinstances w ON w.Id=(SELECT MAX(w2.Id) FROM workflowinstances w2 WHERE w2.ResourceType=@Type AND w2.ResourceId=CAST(o.Id AS CHAR))
JOIN workflowhistory h ON h.Id=(SELECT MAX(h2.Id) FROM workflowhistory h2 WHERE h2.InstanceId=w.Id AND h2.Action=@DocumentEvent)
JOIN entity_attachments attachment ON CONVERT(attachment.public_id USING ascii)=CONVERT(h.Comment USING ascii)
 AND attachment.client_id=o.ClientId AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=a.CandidateId
 AND attachment.is_deleted=FALSE AND attachment.detected_mime_type='application/pdf'
JOIN attachment_attributes attributeRow ON attributeRow.id=attachment.attachment_attribute_id AND attributeRow.attribute_code='OFFER_LETTER'
WHERE o.Id=@OfferId AND o.ClientId=@ClientId AND o.Status='Accepted' AND w.Status='Approved'
""" + (tx is null ? "" : " FOR UPDATE"),
        new { OfferId = offerId, ClientId = clientId, Type = FinalOfferResource, DocumentEvent = FinalDocumentEvent }, tx);

    internal sealed class FinalOfferMailDocument
    {
        public long AttachmentId { get; set; }
        public Guid DocumentPublicId { get; set; }
        public string FileName { get; set; } = "";
        public long FileSizeBytes { get; set; }
        public string OfferNumber { get; set; } = "";
        public string Currency { get; set; } = "";
        public decimal OfferedCtc { get; set; }
        public DateTime ProposedJoiningDate { get; set; }
        public long ApplicationId { get; set; }
        public long CandidateId { get; set; }
        public string Email { get; set; } = "";
        public string CandidateCode { get; set; } = "";
        public string CandidateName { get; set; } = "";
        public string PositionTitle { get; set; } = "";
        public string WorkLocation { get; set; } = "";
        public string ClientName { get; set; } = "";
        public string OrganizationName { get; set; } = "";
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
