using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed record QuickSkill(string Name, decimal MinimumYears, string Proficiency);
public sealed record QuickReviewProfile(string Version, string ProfileName, string[] Criteria, string ExperienceRange,
    int? MinimumMonths, QuickSkill[] RequiredSkills, string[] PreferredSkills, string[] Education, string[] RequiredEducation,
    string[] Certifications, string JobLocation, string JobTitle, int? ExperienceMonths, string Qualification,
    string Title, string Location, int? NoticeDays, string[] KnownSkills, string[] KnownCertifications,
    string Company = "", ProfileResumeDraft? Draft = null, bool ScoringEnabled = true)
{
    public int SuggestedNoticeDays => RecruitmentTalentRepository.FullCreditNoticeDays;
}
public sealed record QuickReviewAnswers(string Version, int? ExperienceMonths, string? Qualification, string? Title,
    string? Location, int? NoticeDays, string[]? Skills, string[]? Certifications);

public sealed partial class RecruitmentTalentRepository
{
    private static Task<ScoringRow?> ReadScoringInputsAsync(MySqlConnection db, long applicationId) =>
        db.QueryFirstOrDefaultAsync<ScoringRow>(@"SELECT a.Id ApplicationId,a.CandidateId,a.PositionId,a.ClientId,a.ApplicationType,
a.ResumeId ApplicationResumeId,a.CurrentStage,c.CurrentTitle,
COALESCE(resumeFacts.TotalExperienceMonths,NULLIF(c.TotalExperienceMonths,0),0) TotalExperienceMonths,
(resumeFacts.TotalExperienceMonths IS NOT NULL OR c.TotalExperienceMonths>0) HasExperienceEvidence,c.CurrentLocation,c.NoticePeriodDays,
c.HighestQualification,p.PositionCode,p.PositionTitle,p.PositionCategory,p.RequiredSkills,p.PreferredSkills,p.ExperienceRange,
p.JobLocation,r.Qualification,r.Certifications,jd.Id JobDescriptionVersionId,COALESCE(jd.VersionNumber,0) JobDescriptionVersionNumber,
COALESCE(NULLIF(jd.Title,''),p.PositionTitle) ScoringPositionTitle,cr.Id EffectiveResumeId,COALESCE(cr.ParsedText,'') ResumeText,
COALESCE(cr.ParsingStatus,'Pending') ParsingStatus,COALESCE(cr.ParsingError,'') ParsingError
FROM recruitment_candidate_applications a
JOIN recruitment_candidates c ON c.Id=a.CandidateId
JOIN recruitment_open_positions p ON p.Id=a.PositionId
JOIN recruitment_requisitions r ON r.Id=p.RequisitionId
LEFT JOIN recruitment_job_postings posting ON posting.Id=COALESCE(a.JobPostingId,CASE WHEN a.SourceType='Public Job' THEN a.SourceReferenceId END) AND posting.PositionId=a.PositionId
LEFT JOIN recruitment_job_description_versions jd ON jd.Id=COALESCE(posting.JobDescriptionVersionId,p.ApprovedJobDescriptionVersionId)
LEFT JOIN recruitment_candidate_resumes cr ON cr.CandidateId=a.CandidateId AND cr.Id=COALESCE(a.ResumeId,
 (SELECT x.Id FROM recruitment_candidate_resumes x WHERE x.CandidateId=a.CandidateId AND x.IsPrimary=TRUE ORDER BY x.CreatedAt DESC,x.Id DESC LIMIT 1))
LEFT JOIN recruitment_resume_parse_facts resumeFacts ON resumeFacts.ResumeId=cr.Id
WHERE a.Id=@Id", new { Id = applicationId });

    private static async Task<(RecruitmentAtsScoringProfile? Profile, PipelineAtsScoringSelection? Selection)> ResolveAtsProfileAsync(
        MySqlConnection db, ScoringRow data, long applicationId, RecruitmentFeatureSettings features, bool includePrevious = false)
    {
        var pipelineSelection = await db.QueryFirstOrDefaultAsync<PipelineAtsScoringSelection>(@"SELECT configuration.ScoringProfileId,configuration.RequireHumanConfirmation
FROM recruitment_application_pipeline_instances pipelineInstance
JOIN recruitment_application_stage_instances stageInstance ON stageInstance.Id=pipelineInstance.CurrentStageInstanceId
 AND stageInstance.Status IN ('Active','Paused')
JOIN recruitment_stage_ats_configurations configuration ON configuration.PipelineStageId=stageInstance.PipelineStageId
WHERE pipelineInstance.ApplicationId=@ApplicationId LIMIT 1", new { ApplicationId = applicationId });
        if (pipelineSelection is null && data.ApplicationType.Equals(TalentPoolMatchApplicationType, StringComparison.OrdinalIgnoreCase))
            pipelineSelection = await db.QueryFirstOrDefaultAsync<PipelineAtsScoringSelection>(@"SELECT configuration.ScoringProfileId,configuration.RequireHumanConfirmation
FROM recruitment_candidate_applications applicationRow
JOIN recruitment_position_pipeline_assignments assignment ON assignment.PositionId=applicationRow.PositionId AND assignment.IsActive=TRUE
 AND (assignment.JobPostingId=applicationRow.JobPostingId OR assignment.JobPostingId IS NULL)
JOIN recruitment_pipeline_stages stageRow ON stageRow.PipelineVersionId=assignment.PipelineVersionId
 AND stageRow.CardScope='Application' AND stageRow.IsActive=TRUE
JOIN recruitment_stage_ats_configurations configuration ON configuration.PipelineStageId=stageRow.Id
WHERE applicationRow.Id=@ApplicationId
ORDER BY (assignment.JobPostingId=applicationRow.JobPostingId) DESC,stageRow.DisplayOrder,stageRow.Id LIMIT 1", new { ApplicationId = applicationId });
        if (includePrevious && pipelineSelection is null)
            pipelineSelection = await db.QueryFirstOrDefaultAsync<PipelineAtsScoringSelection>(@"SELECT cfg.ScoringProfileId,cfg.RequireHumanConfirmation
FROM recruitment_application_stage_instances visit
JOIN recruitment_stage_ats_configurations cfg ON cfg.PipelineStageId=visit.PipelineStageId
WHERE visit.ApplicationId=@ApplicationId ORDER BY visit.Id DESC LIMIT 1", new { ApplicationId = applicationId });
        // Some pipelines start at Intake. Use the configured ATS stage before the first visit too.
        if (includePrevious && pipelineSelection is null)
            pipelineSelection = await db.QueryFirstOrDefaultAsync<PipelineAtsScoringSelection>(@"SELECT cfg.ScoringProfileId,cfg.RequireHumanConfirmation
FROM recruitment_application_pipeline_instances flow
JOIN recruitment_pipeline_stages stage ON stage.PipelineVersionId=flow.PipelineVersionId AND stage.IsActive=TRUE AND stage.CardScope='Application'
JOIN recruitment_stage_ats_configurations cfg ON cfg.PipelineStageId=stage.Id
WHERE flow.ApplicationId=@ApplicationId ORDER BY stage.DisplayOrder,stage.Id LIMIT 1", new { ApplicationId = applicationId });
        return await ResolveJobScoringProfileAsync(db, data, features, pipelineSelection);
    }

    private static async Task<(RecruitmentAtsScoringProfile? Profile, PipelineAtsScoringSelection? Selection)> ResolveJobScoringProfileAsync(
        MySqlConnection db, ScoringRow data, RecruitmentFeatureSettings features, PipelineAtsScoringSelection? pipelineSelection)
    {
        var pipelineProfileId = pipelineSelection?.ScoringProfileId;
        var preferredProfileId = pipelineProfileId ?? features.DefaultAtsScoringProfileId;
        RecruitmentAtsScoringProfile? profile = null;
        if (preferredProfileId.HasValue)
            profile = await db.QueryFirstOrDefaultAsync<RecruitmentAtsScoringProfile>(@"SELECT * FROM recruitment_ats_scoring_profiles
WHERE Id=@ProfileId AND IsActive=TRUE AND ClientId IN (0,@ClientId)
 AND (PositionCategory='' OR PositionCategory=@PositionCategory) LIMIT 1", new { ProfileId = preferredProfileId.Value, data.ClientId, data.PositionCategory });
        if (pipelineProfileId.HasValue && profile is null)
            return (null, pipelineSelection);
        profile ??= await db.QueryFirstOrDefaultAsync<RecruitmentAtsScoringProfile>(@"SELECT * FROM recruitment_ats_scoring_profiles
WHERE IsActive=TRUE AND ClientId IN (0,@ClientId) AND (PositionCategory='' OR PositionCategory=@PositionCategory)
ORDER BY ClientId=@ClientId DESC,PositionCategory=@PositionCategory DESC,IsDefault DESC,Id LIMIT 1", new { data.ClientId, data.PositionCategory });
        if (profile is null)
            profile = new RecruitmentAtsScoringProfile { ProfileName = "Built-in default", IsDefault = true, Criteria = DefaultScoringCriteria() };
        else
            await HydrateScoringProfilesAsync(db, [profile]);
        return (profile, pipelineSelection);
    }

    private static async Task<List<JdSkillScoringRow>> ReadAtsSkillsAsync(MySqlConnection db, ScoringRow data) =>
        data.JobDescriptionVersionId.HasValue
            ? (await db.QueryAsync<JdSkillScoringRow>(@"SELECT SkillId,SkillName,IsRequired,MinimumYears,MinimumProficiency,WeightPercent
FROM recruitment_jd_skill_requirements WHERE JobDescriptionVersionId=@Id ORDER BY IsRequired DESC,DisplayOrder,Id", new { Id = data.JobDescriptionVersionId.Value })).ToList()
            : [];

    private sealed class EducationRule
    {
        public string Name { get; set; } = "";
        public bool IsMandatory { get; set; }
    }

    public async Task<(QuickReviewProfile? Profile, string Error)> QuickProfileAsync(long applicationId, AuthUser user, QuickReviewAnswers? answers = null)
    {
        await using var db = Db();
        await db.OpenAsync();
        var app = await ApplicationByIdAsync(db, applicationId, user);
        if (app is null || app.ApplicationType != StandardApplicationType ||
            !RecruitmentPermissions.Has(user, "recruitment.manage", "settings.manage"))
            return (null, "Application not found in your allowed scope.");
        var candidate = await CandidateByIdAsync(db, app.CandidateId);
        if (candidate is null || candidate.ClientId != app.ClientId || !await CanAccessCandidateAsync(db, user, candidate)
            || candidate.ProfileStatus != "Active" || candidate.ConsentStatus == "Revoked" || candidate.RetentionUntil < DateTime.UtcNow)
            return (null, "Review this profile in its owning client.");
        var data = await ReadScoringInputsAsync(db, applicationId);
        if (data is null || data.CandidateId != candidate.Id || data.ClientId != app.ClientId)
            return (null, "Application details changed. Refresh and try again.");
        var features = await FeatureSettingsAsync(db, app.ClientId);
        var (profile, _) = await ResolveAtsProfileAsync(db, data, applicationId, features, includePrevious: true);
        if (profile is null) return (null, "The ATS profile assigned to this job is unavailable.");
        var activeCriteria = profile.Criteria.Where(c => c.IsActive && c.Weight > 0).ToList();
        if (activeCriteria.Count == 0) activeCriteria = DefaultScoringCriteria();
        var criteria = activeCriteria.OrderBy(c => c.DisplayOrder).Select(c => c.CriterionCode).ToArray();
        var skills = await ReadAtsSkillsAsync(db, data);
        var required = skills.Where(s => s.IsRequired && !string.IsNullOrWhiteSpace(s.SkillName))
            .Select(s => new QuickSkill(s.SkillName.Trim(), s.MinimumYears, s.MinimumProficiency)).DistinctBy(s => s.Name, StringComparer.OrdinalIgnoreCase).ToArray();
        if (required.Length == 0) required = SplitTerms(data.RequiredSkills).Select(name => new QuickSkill(name, 0, "")).ToArray();
        var preferred = skills.Where(s => !s.IsRequired && !string.IsNullOrWhiteSpace(s.SkillName)).Select(s => s.SkillName.Trim()).ToArray();
        if (preferred.Length == 0) preferred = SplitTerms(data.PreferredSkills).ToArray();
        preferred = preferred.Except(required.Select(s => s.Name), StringComparer.OrdinalIgnoreCase).ToArray();
        var education = data.JobDescriptionVersionId.HasValue
            ? (await db.QueryAsync<EducationRule>(@"SELECT TRIM(CONCAT_WS(' ',QualificationName,NULLIF(Specialization,''))) Name, IsMandatory
FROM recruitment_jd_qualification_requirements WHERE JobDescriptionVersionId=@Id ORDER BY IsMandatory DESC,DisplayOrder,Id",
                new { Id = data.JobDescriptionVersionId })).ToList() : [];
        var certifications = data.JobDescriptionVersionId.HasValue
            ? (await db.QueryAsync<string>(@"SELECT CertificationName FROM recruitment_jd_certification_requirements
WHERE JobDescriptionVersionId=@Id AND IsMandatory=TRUE ORDER BY DisplayOrder,Id", new { Id = data.JobDescriptionVersionId })).ToArray()
            : SplitTerms(data.Certifications).ToArray();
        var knownSkills = (await db.QueryAsync<string>("SELECT SkillName FROM recruitment_candidate_skills WHERE CandidateId=@Id ORDER BY Id", new { candidate.Id })).ToArray();
        var knownCertificates = (await db.QueryAsync<string>("SELECT CertificationName FROM recruitment_candidate_certifications WHERE CandidateId=@Id ORDER BY Id", new { candidate.Id })).ToArray();
        var minimum = RecruitmentEligibility.MinimumExperienceMonths(data.ExperienceRange);
        var result = new QuickReviewProfile("", profile.ProfileName, criteria, data.ExperienceRange, minimum is > 0 ? minimum : null,
            required, preferred,
            education.Count > 0 ? education.Select(e => e.Name).ToArray() : SplitTerms(data.Qualification).ToArray(),
            education.Where(e => e.IsMandatory).Select(e => e.Name).ToArray(), certifications, data.JobLocation, data.ScoringPositionTitle,
            candidate.TotalExperienceMonths > 0 ? candidate.TotalExperienceMonths : null, candidate.HighestQualification,
            candidate.CurrentTitle, candidate.CurrentLocation, candidate.NoticePeriodDays, knownSkills, knownCertificates,
            candidate.CurrentCompany, ScoringEnabled: features.EnableAtsScoring);
        var previous = await ProfileDraftJsonAsync(db, applicationId);
        if (previous is not null) result = result with { Draft = JsonSerializer.Deserialize<ProfileResumeDraft>(previous) };
        var weights = skills.GroupBy(s => s.SkillName.Trim(), StringComparer.OrdinalIgnoreCase)
            .ToDictionary(g => g.Key, g => g.First().WeightPercent, StringComparer.OrdinalIgnoreCase);
        result = result with { Version = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            JsonSerializer.SerializeToUtf8Bytes(new { applicationId, candidate.Id, app.ResumeId, result, weights,
                criteria = activeCriteria.Select(c => new { c.CriterionCode, c.Weight }) }))) };
        if (answers is null) return (result, "");
        if (app.ResumeId is > 0) return (null, "A resume is already attached. Refresh to review its ATS assessment.");
        if (answers.Version != result.Version) return (null, "The candidate or job changed. Reopen the profile to check the latest details.");
        if (answers.ExperienceMonths is < 0 or > 1200 || answers.NoticeDays is < 0 or > 3650 ||
            answers.Qualification?.Length > 250 || answers.Title?.Length > 180 || answers.Location?.Length > 180)
            return (null, "Check experience, education, job title, location and notice period.");
        var requestedSkills = answers.Skills ?? [];
        var requestedCertificates = answers.Certifications ?? [];
        if (requestedSkills.Length > 200 || requestedCertificates.Length > 100 ||
            requestedSkills.Concat(requestedCertificates).Any(s => string.IsNullOrWhiteSpace(s) || s.Length > 180) ||
            requestedSkills.Except(required.Select(s => s.Name).Concat(result.PreferredSkills), StringComparer.OrdinalIgnoreCase).Any() ||
            requestedCertificates.Except(certifications, StringComparer.OrdinalIgnoreCase).Any())
            return (null, "Select skills and certificates from the current job requirements.");

        var draft = AssessProfile(result, answers, activeCriteria, weights, features.EnableAtsScoring);
        if (draft is null) return (null, "Confirm at least one profile detail to create a draft.");
        await using var tx = await db.BeginTransactionAsync();
        var locked = await db.ExecuteScalarAsync<long?>(@"SELECT c.Id FROM recruitment_candidates c
JOIN recruitment_candidate_applications a ON a.CandidateId=c.Id AND a.ClientId=c.ClientId
WHERE c.Id=@CandidateId AND c.ClientId=@ClientId AND a.Id=@ApplicationId AND a.PositionId=@PositionId
 AND c.ProfileStatus='Active' AND c.ConsentStatus<>'Revoked' AND (c.RetentionUntil IS NULL OR c.RetentionUntil>=UTC_TIMESTAMP())
 AND c.TotalExperienceMonths=@TotalExperienceMonths AND c.HighestQualification=@HighestQualification
 AND c.CurrentTitle=@CurrentTitle AND c.CurrentLocation=@CurrentLocation AND c.NoticePeriodDays <=> @NoticePeriodDays
 AND a.ResumeId <=> @ResumeId FOR UPDATE",
            new { app.CandidateId, app.ClientId, ApplicationId = applicationId, app.PositionId, app.ResumeId,
                candidate.TotalExperienceMonths, candidate.HighestQualification, candidate.CurrentTitle, candidate.CurrentLocation, candidate.NoticePeriodDays }, tx);
        if (locked is null || await ProfileDraftJsonAsync(db, applicationId, tx) != previous)
            return (null, "The profile changed while you were reviewing it. Reload and try again.");
        await db.ExecuteAsync(@"UPDATE recruitment_candidates SET TotalExperienceMonths=COALESCE(@ExperienceMonths,TotalExperienceMonths),
HighestQualification=COALESCE(NULLIF(TRIM(@Qualification),''),HighestQualification),CurrentTitle=COALESCE(NULLIF(TRIM(@Title),''),CurrentTitle),
CurrentLocation=COALESCE(NULLIF(TRIM(@Location),''),CurrentLocation),NoticePeriodDays=COALESCE(@NoticeDays,NoticePeriodDays)
WHERE Id=@Id", new { candidate.Id, answers.ExperienceMonths, answers.Qualification, answers.Title, answers.Location, answers.NoticeDays }, tx);
        foreach (var skill in requestedSkills.Distinct(StringComparer.OrdinalIgnoreCase))
            await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_skills(CandidateId,SkillName,Source)
SELECT @Id,@Skill,'Recruiter' WHERE NOT EXISTS(SELECT 1 FROM recruitment_candidate_skills WHERE CandidateId=@Id AND SkillName=@Skill)",
                new { candidate.Id, Skill = skill }, tx);
        foreach (var certificate in requestedCertificates.Distinct(StringComparer.OrdinalIgnoreCase))
            await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_certifications(CandidateId,CertificationName)
SELECT @Id,@Certificate WHERE NOT EXISTS(SELECT 1 FROM recruitment_candidate_certifications WHERE CandidateId=@Id AND CertificationName=@Certificate)",
                new { candidate.Id, Certificate = certificate }, tx);
        await WriteActivityAsync(db, app.ClientId, app.CandidateId, null, "RECRUITMENT", "PROFILE_REVIEWED", "Recruiter reviewed profile",
            $"Reviewed job requirements for {app.ApplicationCode}. " + (draft.Score is decimal score ? $"Profile ATS score {score:0.##}/100." : "Draft resume saved."),
            "RecruitmentApplication", applicationId.ToString(), user, JsonSerializer.Serialize(new { app.PositionId, Draft = draft }), tx);
        await tx.CommitAsync();
        return (result with { Draft = draft }, "");
    }
}
