using System.Net;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public sealed partial class RecruitmentLifecycleNotificationService
{
    public async Task MigrateNativeOfferMailHistoryAsync()
    {
        await using var db = Db();
        await db.OpenAsync();
        if (!await CommunicationRepository.MailTableExistsAsync(db, "recruitment_offers")
            || !await CommunicationRepository.MailTableExistsAsync(db, "recruitment_lifecycle_notification_deliveries")) return;
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        var offers = (await db.QueryAsync<NativeHistoryOffer>("SELECT Id,ClientId FROM recruitment_offers ORDER BY Id")).ToList();
        foreach (var offer in offers) await BackfillNativeOfferMailHistoryAsync(db, offer.Id, offer.ClientId);
    }

    // These adapters are reached only after the API verifies the exact native offer
    // through GetOffersAsync, including its client and pipeline-stage permissions.
    public async Task<EmployeeCommunicationConversation?> GetOfferConversationAsync(long offerId, int clientId)
    {
        await using var db = Db();
        await db.OpenAsync();
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        await BackfillNativeOfferMailHistoryAsync(db, offerId, clientId);
        return await CommunicationRepository.ReadRecruitmentConversationAsync(db, clientId, null, offerId);
    }

    public async Task<EmployeeCommunicationConversation> ReplyOfferConversationAsync(long offerId, int clientId,
        CommunicationConversationReplyRequest request, AuthUser actor)
    {
        await using var db = Db();
        await db.OpenAsync();
        var recipient = await db.QuerySingleOrDefaultAsync<OfferMailRecipient>(@"SELECT applicationRow.CandidateId,candidate.Email
FROM recruitment_offers offerRow
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
WHERE offerRow.Id=@OfferId AND applicationRow.ClientId=@ClientId", new { OfferId = offerId, ClientId = clientId });
        if (recipient is null) throw new InvalidOperationException("The offer was not found in your permitted client scope.");
        return await CommunicationRepository.ReplyRecruitmentConversationAsync(db, clientId, recipient.CandidateId, null,
            offerId, recipient.Email, request, actor.Id, configuration.GetValue<bool>("OutboundDelivery:Suppressed"));
    }

    // Validate ownership before changing an offer's status. Recheck under the queue transaction
    // because another tab may consume the attachment draft while approval/release runs.
    public async Task ValidateOfferComposeAsync(long offerId, int clientId, AuthUser actor, RecruitmentOfferMailCompose compose)
    {
        var normalized = CommunicationRepository.NormalizeOfferCompose(compose);
        await using var db = Db();
        await db.OpenAsync();
        await EnsureSchemaAsync(db);
        if (await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_lifecycle_notification_deliveries delivery
JOIN recruitment_offers offerRow ON offerRow.Id=@OfferId
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId AND applicationRow.ClientId=@ClientId
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
WHERE delivery.EventKey=CONCAT('OFFER_PENDING_CANDIDATE:',offerRow.Id,':CANDIDATE') AND delivery.RecipientEmail=candidate.Email",
            new { OfferId = offerId, ClientId = clientId }) > 0) return;
        var recipient = await db.QuerySingleOrDefaultAsync<OfferMailRecipient>(@"SELECT applicationRow.CandidateId,candidate.Email
FROM recruitment_offers offerRow
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId
JOIN recruitment_candidates candidate ON candidate.Id=applicationRow.CandidateId
JOIN entity_attachments attachment ON attachment.public_id=CAST(offerRow.OfferLetterAttachmentPublicId AS CHAR(36))
 AND attachment.client_id=applicationRow.ClientId AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=candidate.Id
 AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
JOIN attachment_attributes attributeRow ON attributeRow.id=attachment.attachment_attribute_id AND attributeRow.attribute_code='OFFER_LETTER'
WHERE offerRow.Id=@OfferId AND applicationRow.ClientId=@ClientId", new { OfferId = offerId, ClientId = clientId });
        if (recipient is null) throw new InvalidOperationException("Generate or link the current offer-letter attachment before releasing this offer.");
        if (!ValidEmail(recipient.Email)) throw new InvalidOperationException("Add a valid email address to this candidate before releasing the offer.");
        if (configuration.GetValue<bool>("OutboundDelivery:Suppressed"))
            throw new InvalidOperationException("Outbound delivery is suppressed for this application instance.");
        if (await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM notification_smtp_settings
WHERE Id=1 AND IsEnabled=TRUE AND DeliveryPaused=FALSE AND Host<>'' AND FromEmail<>''") == 0)
            throw new InvalidOperationException("Email delivery is not configured or is currently paused.");
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        await using var tx = await db.BeginTransactionAsync();
        _ = await CommunicationRepository.ResolveOfferDraftAttachmentsAsync(db, tx, normalized.DraftId, clientId, actor.Id);
        await tx.RollbackAsync();
    }

    public async Task QueueFinalOfferAsync(long offerId, int clientId, Guid expectedDocumentPublicId, AuthUser actor,
        RecruitmentOfferMailCompose? compose = null, bool resend = false, Guid? requestId = null)
    {
        if (actor.Id <= 0 || !actor.IsActive || actor.MustChangePassword || !SelectedClientAccess.Allows(actor, clientId)
            || !RecruitmentPermissions.Has(actor, "recruitment.offer.issue"))
            throw new UnauthorizedAccessException();
        if (requestId == Guid.Empty || (resend && !requestId.HasValue))
            throw new InvalidOperationException("Supply a valid email request ID to resend this final signed offer.");
        await using var db = Db();
        await db.OpenAsync();
        var current = await RecruitmentTalentRepository.ReadFinalOfferMailDocumentAsync(db, offerId, clientId);
        if (current is null || current.DocumentPublicId != expectedDocumentPublicId)
            throw new InvalidOperationException("The approved final signed offer changed. Refresh this offer and try again.");
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, current.ApplicationId, actor))
            throw new UnauthorizedAccessException();
        if (!ExcelPayslipRepository.TryEmail(current.Email, out var email))
            throw new InvalidOperationException("Add a valid email address to this candidate before sending the final signed offer.");
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        var normalized = CommunicationRepository.NormalizeOfferCompose(compose);
        var requestKey = requestId.HasValue ? $"ta-final:{clientId}:{offerId}:{requestId.Value:N}" : null;
        var fingerprint = requestKey is null ? null : CommunicationRepository.MailCompositionHash(new { expectedDocumentPublicId, resend, normalized });
        if (await AlreadyQueuedFinalOfferRequestAsync(db, actor.Id, requestKey, fingerprint)) return;
        var supplied = CommunicationRepository.OfferComposeForRecipient(normalized, email);
        var joiningDate = current.ProposedJoiningDate.ToString("dd MMM yyyy");
        var tokens = new Dictionary<string, string>
        {
            ["candidateFirstName"] = current.CandidateName.Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "",
            ["candidateName"] = current.CandidateName,
            ["candidateCode"] = current.CandidateCode,
            ["offerNumber"] = current.OfferNumber,
            ["positionTitle"] = current.PositionTitle,
            ["recipientEmail"] = email,
            ["currency"] = current.Currency,
            ["offeredCtc"] = current.OfferedCtc.ToString("N0"),
            ["proposedJoiningDate"] = joiningDate,
            ["joiningDate"] = joiningDate,
            ["workLocation"] = current.WorkLocation,
            ["clientName"] = current.ClientName,
            ["organizationName"] = current.OrganizationName,
            ["status"] = "Accepted",
        };
        var subject = WebUtility.HtmlDecode(Render(supplied.Subject ?? "Final signed offer - {{positionTitle}}", tokens))
            .ReplaceLineEndings(" ");
        if (subject.Length > 500)
            throw new InvalidOperationException("The email subject cannot exceed 500 characters after filling the template fields.");
        var bodyTemplate = supplied.Body ?? "<p>Dear {{candidateName}},</p><p>Please find your final signed offer letter attached.</p><p>Regards,<br>HR Team</p>";
        if (!bodyTemplate.Contains('<')) bodyTemplate = "<p>" + Html(bodyTemplate).ReplaceLineEndings("<br />") + "</p>";
        var body = Render(bodyTemplate, tokens);
        try
        {
            var result = await notifications.QueueDirectWithHeadersAsync(email, subject, body, new NotificationEvent
            {
                EventCode = RecruitmentTalentRepository.FinalOfferMailEvent, ResourceType = "RecruitmentOffer",
                ResourceId = offerId.ToString(), ClientId = clientId,
                ActorUserId = actor.Id, ActorName = actor.DisplayName, ActorEmail = actor.Email
            }, supplied.Cc, supplied.Bcc, onQueued: async (queueDb, tx, queueId) =>
            {
                await queueDb.ExecuteScalarAsync<long?>("SELECT Id FROM recruitment_offers WHERE Id=@OfferId AND ClientId=@ClientId FOR UPDATE",
                    new { OfferId = offerId, ClientId = clientId }, tx);
                var locked = await RecruitmentTalentRepository.ReadFinalOfferMailDocumentAsync(queueDb, offerId, clientId, tx);
                if (locked is null || locked.DocumentPublicId != expectedDocumentPublicId)
                    throw new InvalidOperationException("The approved final signed offer changed. Refresh this offer and try again.");
                if (!ExcelPayslipRepository.TryEmail(locked.Email, out var lockedEmail) || !email.Equals(lockedEmail, StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("The candidate email changed. Refresh this offer before sending.");
                if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(queueDb, locked.ApplicationId, actor, tx))
                    throw new UnauthorizedAccessException();
                if (await AlreadyQueuedFinalOfferRequestAsync(queueDb, actor.Id, requestKey, fingerprint, tx))
                    throw new OfferMailAlreadyQueuedException();
                var existing = await queueDb.QueryFirstOrDefaultAsync<FinalOfferMailAttempt>($"""
SELECT q.Status,{RecruitmentTalentRepository.NativeOfferAcceptedAtSql} SentAt,{RecruitmentTalentRepository.NativeOfferDeliveryReportSql} DeliveryReport
FROM notification_queue q
JOIN notification_queue_attachments attachment ON attachment.QueueId=q.Id AND attachment.EntityAttachmentId=@AttachmentId
WHERE q.EventCode=@EventCode AND q.ResourceType='RecruitmentOffer' AND q.ResourceId=@OfferId AND q.ClientId=@ClientId
 AND LOWER(TRIM(CONVERT(JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')) USING utf8mb4))) COLLATE utf8mb4_bin
   =LOWER(TRIM(CONVERT(@Email USING utf8mb4))) COLLATE utf8mb4_bin
ORDER BY q.Id DESC LIMIT 1
""", new { locked.AttachmentId, EventCode = RecruitmentTalentRepository.FinalOfferMailEvent,
                    OfferId = offerId.ToString(), ClientId = clientId, Email = email }, tx);
                if (existing?.Status is "Pending" or "Queued" or "Retry" or "Processing" or "Sending")
                    throw new InvalidOperationException("This final signed offer is already queued. Check the mailbox for delivery status.");
                if (!resend && existing is { DeliveryReport: not "Bounced" } && (existing.Status == "Sent" || existing.SentAt.HasValue))
                    throw new InvalidOperationException("This final signed offer was already accepted by the mail server.");
                await RecordOfferQueueAsync(queueDb, tx, clientId, locked.CandidateId, offerId, locked.AttachmentId,
                    queueId, email, subject, body, actor, supplied, requestKey, fingerprint);
            });
            if (!result.QueueId.HasValue) throw new InvalidOperationException(result.Error);
        }
        catch (OfferMailAlreadyQueuedException) { /* Another request committed this same send. */ }
    }

    private static async Task<bool> AlreadyQueuedFinalOfferRequestAsync(MySqlConnection db, int actorId, string? requestKey,
        string? fingerprint, MySqlTransaction? tx = null)
    {
        if (requestKey is null) return false;
        var prior = await db.QuerySingleOrDefaultAsync<(long Id, string? RequestFingerprint)>("""
SELECT Id,RequestFingerprint FROM employee_communication_messages WHERE CreatedByUserId=@ActorId AND IdempotencyKey=@RequestKey
""", new { ActorId = actorId, RequestKey = requestKey }, tx);
        if (prior.Id == 0) return false;
        if (!string.Equals(prior.RequestFingerprint, fingerprint, StringComparison.Ordinal))
            throw new InvalidOperationException("This email request was already used. Reopen the final signed offer to send another email.");
        return true;
    }

    internal static string EnsureOfferReviewLink(string body, string portalUrl)
    {
        if (string.IsNullOrWhiteSpace(portalUrl)) return body;
        var encoded = WebUtility.HtmlEncode(portalUrl);
        if (new[] { encoded, portalUrl }.Any(url => body.Contains($"href=\"{url}\"", StringComparison.OrdinalIgnoreCase)
            || body.Contains($"href='{url}'", StringComparison.OrdinalIgnoreCase))) return body;
        return body + $"<p><a href=\"{encoded}\">Review and respond to your offer</a></p>";
    }

    private static async Task BackfillNativeOfferMailHistoryAsync(MySqlConnection db, long offerId, int clientId)
    {
        // Import only durable candidate-delivery receipts. Internal stakeholder mail must
        // remain outside the candidate conversation; no queue or replacement PDF is created.
        if (!await CommunicationRepository.MailTableExistsAsync(db, "recruitment_lifecycle_notification_deliveries")) return;
        var rows = (await db.QueryAsync<NativeHistoryQueue>(@"SELECT q.*,applicationRow.CandidateId,
JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')) Recipient
FROM notification_queue q
JOIN recruitment_offers offerRow ON offerRow.Id=@OfferId AND q.ResourceId=CAST(offerRow.Id AS CHAR)
JOIN recruitment_candidate_applications applicationRow ON applicationRow.Id=offerRow.ApplicationId
WHERE applicationRow.ClientId=@ClientId AND q.ClientId=@ClientId
AND q.EventCode='RECRUITMENT_OFFER_MILESTONE' AND q.ResourceType='RecruitmentOffer'
AND JSON_LENGTH(q.ToJson)=1
AND EXISTS(SELECT 1 FROM recruitment_lifecycle_notification_deliveries delivery
 WHERE delivery.EventKey LIKE CONCAT('OFFER_%:',offerRow.Id,':CANDIDATE')
 AND delivery.RecipientEmail=JSON_UNQUOTE(JSON_EXTRACT(q.ToJson,'$[0]')))
AND NOT EXISTS(SELECT 1 FROM employee_communication_messages messageRow WHERE messageRow.EmailQueueId=q.Id)
ORDER BY q.Id", new { OfferId = offerId, ClientId = clientId })).ToList();
        foreach (var row in rows)
        {
            await using var tx = await db.BeginTransactionAsync();
            var attachments = (await db.QueryAsync<long>("SELECT EntityAttachmentId FROM notification_queue_attachments WHERE QueueId=@Id ORDER BY EntityAttachmentId",
                new { row.Id }, tx)).ToList();
            var conversation = await CommunicationRepository.RecordRecruitmentMailAsync(db, tx, clientId, row.CandidateId,
                null, offerId, row.Id, row.Recipient, row.Subject, row.BodyHtml, 0,
                new() { Cc = CommunicationRepository.MailAddressJson(row.CcJson), Bcc = CommunicationRepository.MailAddressJson(row.BccJson) }, attachments);
            await db.ExecuteAsync(@"UPDATE employee_communication_messages SET Status=@Status,CreatedAtUtc=@CreatedAt,
SentAtUtc=@SentAt,RetryCount=@RetryCount,ErrorMessage=@ErrorMessage,FromAddress=NULL WHERE EmailQueueId=@Id AND ConversationId=@Conversation;
UPDATE employee_communication_conversations SET LastMessageAtUtc=(SELECT MAX(CreatedAtUtc) FROM employee_communication_messages WHERE ConversationId=@Conversation)
WHERE Id=@Conversation", new { Status = row.Status is "Sent" or "Failed" or "Cancelled" ? row.Status : "Queued",
                row.CreatedAt, row.SentAt, row.RetryCount, row.ErrorMessage, row.Id, Conversation = conversation }, tx);
            await tx.CommitAsync();
        }
    }

    private async Task QueueReleasedOfferAsync(MySqlConnection db, OfferContext context, string eventKey,
        string email, string subject, string body, AuthUser actor, RecruitmentOfferMailCompose supplied)
    {
        await EnsureSchemaAsync(db);
        await CommunicationRepository.EnsureRecruitmentMailSchemaAsync(db);
        var compose = CommunicationRepository.OfferComposeForRecipient(supplied, email);
        try
        {
            var result = await notifications.QueueDirectWithHeadersAsync(email, subject, body, new NotificationEvent
            {
                EventCode = "RECRUITMENT_OFFER_MILESTONE", ResourceType = "RecruitmentOffer",
                ResourceId = context.Id.ToString(), ClientId = context.ClientId,
                ActorUserId = actor.Id, ActorName = actor.DisplayName, ActorEmail = actor.Email
            }, compose.Cc, compose.Bcc, onQueued: async (queueDb, tx, queueId) =>
            {
                var reserved = await queueDb.ExecuteAsync(@"INSERT IGNORE INTO recruitment_lifecycle_notification_deliveries
(EventKey,RecipientEmail,Status) VALUES(@EventKey,@Email,'Reserved')", new { EventKey = eventKey, Email = email }, tx);
                if (reserved == 0) throw new OfferMailAlreadyQueuedException();
                var letterId = await queueDb.ExecuteScalarAsync<long?>(@"SELECT attachment.id FROM entity_attachments attachment
JOIN attachment_attributes attributeRow ON attributeRow.id=attachment.attachment_attribute_id
WHERE attachment.public_id=@PublicId AND attachment.client_id=@ClientId
AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=@CandidateId
AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE AND attributeRow.attribute_code='OFFER_LETTER'
LIMIT 1 FOR UPDATE", new { PublicId = context.OfferLetterAttachmentPublicId?.ToString(), context.ClientId, context.CandidateId }, tx);
                if (letterId is null) throw new InvalidOperationException("The current offer-letter attachment is unavailable. Generate or link the offer letter and retry.");
                await RecordOfferQueueAsync(queueDb, tx, context.ClientId, context.CandidateId, context.Id, letterId.Value,
                    queueId, email, subject, body, actor, compose);
                await queueDb.ExecuteAsync(@"UPDATE recruitment_lifecycle_notification_deliveries
SET Status='Queued',QueuedAtUtc=UTC_TIMESTAMP(6),ErrorMessage='' WHERE EventKey=@EventKey AND RecipientEmail=@Email",
                    new { EventKey = eventKey, Email = email }, tx);
            });
            if (!result.QueueId.HasValue) throw new InvalidOperationException(result.Error);
        }
        catch (OfferMailAlreadyQueuedException)
        {
            // The queue and conversation were committed by the other request. Its delivery wins.
        }
    }

    private static async Task RecordOfferQueueAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long candidateId,
        long offerId, long letterId, long queueId, string email, string subject, string body, AuthUser actor, RecruitmentOfferMailCompose compose,
        string? requestKey = null, string? fingerprint = null)
    {
        var attachments = await CommunicationRepository.ResolveOfferDraftAttachmentsAsync(db, tx, compose.DraftId, clientId, actor.Id);
        attachments.Insert(0, letterId);
        foreach (var attachmentId in attachments.Distinct())
            await db.ExecuteAsync("INSERT INTO notification_queue_attachments(QueueId,EntityAttachmentId) VALUES(@QueueId,@AttachmentId)",
                new { QueueId = queueId, AttachmentId = attachmentId }, tx);
        var conversation = await CommunicationRepository.RecordRecruitmentMailAsync(db, tx, clientId, candidateId,
            null, offerId, queueId, email, subject, body, actor.Id, compose, attachments);
        if (requestKey is not null)
            await db.ExecuteAsync("""
UPDATE employee_communication_messages SET IdempotencyKey=@RequestKey,RequestFingerprint=@Fingerprint
WHERE EmailQueueId=@QueueId AND ConversationId=@Conversation
""", new { QueueId = queueId, Conversation = conversation, RequestKey = requestKey, Fingerprint = fingerprint }, tx);
        await CommunicationRepository.ConsumeOfferDraftAsync(db, tx, compose.DraftId, clientId, actor.Id);
    }

    private sealed class FinalOfferMailAttempt
    {
        public string Status { get; set; } = "";
        public DateTime? SentAt { get; set; }
        public string? DeliveryReport { get; set; }
    }

    private sealed class OfferMailAlreadyQueuedException : Exception { }
    private sealed class OfferMailRecipient
    {
        public long CandidateId { get; set; }
        public string Email { get; set; } = "";
    }
    private sealed class NativeHistoryQueue : NotificationQueueItem
    {
        public long CandidateId { get; set; }
        public string Recipient { get; set; } = "";
    }
    private sealed class NativeHistoryOffer
    {
        public long Id { get; set; }
        public int ClientId { get; set; }
    }
}
