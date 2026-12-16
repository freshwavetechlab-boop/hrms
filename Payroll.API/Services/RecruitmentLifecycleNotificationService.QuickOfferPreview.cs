using System.Net;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public sealed record QuickOfferPreviewRequest(long ApplicationId, long? OfferId, decimal? AnnualCtc, DateTime? JoiningDate,
    IReadOnlyList<RecruitmentRequestedDocument> DocumentRequests);

public sealed record QuickOfferPreview(string Recipient, string Subject, string BodyHtml, string EmailNotice,
    PublicRecruitmentDocumentRequest DocumentForm);

public sealed partial class RecruitmentLifecycleNotificationService
{
    public async Task<QuickOfferPreview> PreviewQuickOfferAsync(int clientId, QuickOfferPreviewRequest request, AuthUser actor)
    {
        if (clientId <= 0 || actor.Id <= 0 || !actor.IsActive || actor.MustChangePassword
            || !SelectedClientAccess.Allows(actor, clientId) || !RecruitmentPermissions.Has(actor, "recruitment.offer.issue"))
            throw new UnauthorizedAccessException();

        await using var db = Db();
        await db.OpenAsync();
        if (!await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, actor, request.ApplicationId)
            || !await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, request.ApplicationId, actor))
            throw new UnauthorizedAccessException();
        var offer = await db.QuerySingleOrDefaultAsync<OfferContext>(@"SELECT COALESCE(o.OfferNumber,'Assigned when saved') OfferNumber,
COALESCE(o.Currency,'INR') Currency, COALESCE(o.Status,'Draft') Status, o.OfferedCtc, o.ProposedJoiningDate, o.OfferLetterAttachmentPublicId,
a.ClientId, c.Id CandidateId, c.Email CandidateEmail, c.CandidateCode, c.FirstName CandidateFirstName,
CONCAT(c.FirstName,' ',c.LastName) CandidateName, p.PositionTitle, p.JobLocation WorkLocation,
COALESCE((SELECT Name FROM clients WHERE Id=a.ClientId),'') ClientName,
COALESCE((SELECT Name FROM organizations ORDER BY Id LIMIT 1),'') OrganizationName
FROM recruitment_candidate_applications a
JOIN recruitment_candidates c ON c.Id=a.CandidateId
JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=a.ClientId
LEFT JOIN recruitment_offers o ON o.Id=@OfferId AND o.ApplicationId=a.Id AND o.ClientId=a.ClientId
WHERE a.Id=@ApplicationId AND a.ClientId=@ClientId", new { request.OfferId, request.ApplicationId, ClientId = clientId });
        if (offer is null) throw new UnauthorizedAccessException();

        var settings = await db.QuerySingleOrDefaultAsync<RecruitmentLifecycleNotificationRule>(@"SELECT SubjectTemplate, CandidateBodyTemplate,
SendToCandidate, (IsEnabled AND NOT IsDeleted) IsEnabled FROM recruitment_lifecycle_notification_rules
WHERE ClientId=@ClientId AND TriggerCode='OFFER_RELEASED'", new { ClientId = clientId });
        var defaults = DefaultRules.Single(rule => rule.Code == "OFFER_RELEASED");
        settings ??= new() { SubjectTemplate = defaults.Subject, CandidateBodyTemplate = defaults.CandidateBody, SendToCandidate = defaults.Candidate, IsEnabled = true };
        var canSend = settings.IsEnabled && settings.SendToCandidate;
        var emailNotice = !canSend ? "Candidate email is turned off for this client."
            : !ValidEmail(offer.CandidateEmail) ? "Add a valid candidate email address before sending." : "";

        const string previewUrl = "https://preview.invalid/offer-and-documents";
        if (offer.Status is not ("Approved" or "Pending Candidate"))
        {
            offer.OfferedCtc = request.AnnualCtc ?? offer.OfferedCtc;
            offer.ProposedJoiningDate = request.JoiningDate ?? offer.ProposedJoiningDate;
        }
        var tokens = OfferTokens(offer, "Pending Candidate", RecruitmentDocumentCollectionMail.OfferLinkPlaceholder);
        if (offer.OfferedCtc <= 0) tokens["offeredCtc"] = "Pending";
        if (offer.ProposedJoiningDate == default) tokens["proposedJoiningDate"] = tokens["joiningDate"] = "Pending";
        var documentForm = await RecruitmentDocumentCollectionRepository.PreviewQuickRequestAsync(db, clientId, offer.CandidateId,
            offer.CandidateName.Trim(), offer.CandidateEmail, offer.PositionTitle, request.DocumentRequests ?? [], request.ApplicationId,
            offer.OfferLetterAttachmentPublicId.HasValue ? request.OfferId : null);
        documentForm.OfferReview = new PublicRecruitmentCandidateActionContext
        {
            Status = "Open", PurposeCode = "OFFER_RESPONSE", CandidateName = offer.CandidateName.Trim(), PositionTitle = offer.PositionTitle,
            Offer = new PublicCandidateOffer
            {
                OfferNumber = offer.OfferNumber, OfferedCtc = offer.OfferedCtc, Currency = offer.Currency,
                ProposedJoiningDate = offer.ProposedJoiningDate, Status = "Pending Candidate"
            }
        };
        return new(offer.CandidateEmail, WebUtility.HtmlDecode(Render(settings.SubjectTemplate, tokens)),
            RecruitmentDocumentCollectionMail.AppendCombinedOfferLink(Render(settings.CandidateBodyTemplate, tokens), previewUrl), emailNotice, documentForm);
    }
}
