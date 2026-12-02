using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    // The offer screen uses the current candidate document. Each application's
    // ResumeId continues to identify the version its ATS review used.
    internal const string CurrentCandidateResumeSql = """
(SELECT attachment.public_id
 FROM recruitment_candidate_resumes resume
 JOIN entity_attachments attachment
   ON CONVERT(attachment.public_id USING ascii)=CONVERT(resume.AttachmentPublicId USING ascii)
 WHERE resume.CandidateId=c.Id AND attachment.client_id=c.ClientId
 AND attachment.entity_type='CANDIDATE' AND attachment.entity_id=c.Id
 AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
 ORDER BY resume.IsPrimary DESC,attachment.uploaded_at_utc DESC,attachment.id DESC LIMIT 1)
""";

    public async Task<Guid?> CurrentOfferResumeAsync(long candidateId, AuthUser user, CancellationToken cancellationToken)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        if (await VisibleOfferResumeCandidateAsync(db, candidateId, user) is null) return null;
        return await db.QuerySingleOrDefaultAsync<Guid?>(new CommandDefinition(
            $"SELECT {CurrentCandidateResumeSql} FROM recruitment_candidates c WHERE c.Id=@CandidateId",
            new { CandidateId = candidateId }, cancellationToken: cancellationToken));
    }

    public async Task<(Guid? PublicId, string Error)> UploadOfferResumeAsync(long candidateId, IFormFile file,
        AuthUser user, string ipAddress, string userAgent, CancellationToken cancellationToken)
    {
        if (file.Length == 0) return (null, "Select a resume file with content.");
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var candidate = await VisibleOfferResumeCandidateAsync(db, candidateId, user);
        if (candidate is null) return (null, "Candidate was not found on an offer in your permitted scope.");
        if (candidate.ConsentStatus.Equals("Revoked", StringComparison.OrdinalIgnoreCase)) return (null, "Candidate consent is revoked. A new resume cannot be stored.");
        if (candidate.RetentionUntil.HasValue && candidate.RetentionUntil.Value < DateTime.UtcNow)
            return (null, "Candidate retention has expired. Review the candidate profile before uploading a resume.");

        var configurations = await attachments.GetEffectiveConfigurationsAsync(candidate.ClientId, "RECRUITMENT", "CANDIDATE_APPLICATION");
        var field = configurations.FirstOrDefault(row => row.AttributeCode.Equals("RESUME", StringComparison.OrdinalIgnoreCase));
        if (field is null) return (null, "Configure an active Resume attachment field for Candidate Application first.");

        var (attachment, error) = await attachments.UploadAsync(new AttachmentUploadMetadata
        {
            EntityType = "CANDIDATE",
            EntityId = candidateId,
            FieldConfigurationId = field.Id
        }, file, user, ipAddress, userAgent, cancellationToken, restoreMissingContent: true, registerCandidateResume: true);
        if (attachment is null) return (null, error ?? "Resume upload failed.");
        return (attachment.PublicId, "");
    }

    private static async Task<RecruitmentCandidate?> VisibleOfferResumeCandidateAsync(MySqlConnection db, long candidateId, AuthUser user)
    {
        var candidate = await CandidateByIdAsync(db, candidateId);
        if (candidate is null || !await CanAccessCandidateAsync(db, user, candidate)) return null;

        if (RecruitmentDocumentRepository.CanReadNativeOffersForSummary(user))
        {
            var applicationIds = await db.QueryAsync<long>("""
SELECT DISTINCT application.Id FROM recruitment_candidate_applications application
JOIN recruitment_offers offer ON offer.ApplicationId=application.Id AND offer.ClientId=application.ClientId
WHERE application.CandidateId=@CandidateId AND (@ClientId IS NULL OR application.ClientId=@ClientId)
""", new { CandidateId = candidateId, user.ClientId });
            var permitted = await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db, applicationIds, user);
            foreach (var applicationId in permitted)
                if (await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, user, applicationId)) return candidate;
        }

        return await RecruitmentDocumentRepository.HasVisibleRosterOfferForResumeAsync(db, candidate, user) ? candidate : null;
    }
}
