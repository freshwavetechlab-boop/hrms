using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed record StudioCriterion(string Code, string Label, decimal Weight);
public sealed record StudioSkill(string Name, bool Required, decimal Years, string Proficiency, decimal Weight);
public sealed record StudioBrief(string Title, string Experience, string Description, string[] Responsibilities,
    StudioSkill[] Skills, string[] Education, string[] Certifications, string Profile, StudioCriterion[] Criteria)
{
    public long PositionId { get; init; }
    public int ClientId { get; init; }
}

public sealed partial class RecruitmentTalentRepository
{
    // A reusable plan belongs to a position, independent of applicants, posting-specific overrides and resumes.
    internal static async Task<StudioBrief> InterviewBriefAsync(MySqlConnection db, long positionId, int clientId, long? postingId = null)
    {
        var job = await db.QuerySingleAsync<ScoringRow>("""
            SELECT p.Id PositionId,p.ClientId,p.PositionCategory,p.RequiredSkills,p.PreferredSkills,p.ExperienceRange,
                   r.Qualification,r.Certifications,jd.Id JobDescriptionVersionId,
                   COALESCE(NULLIF(TRIM(p.PositionTitle),''),jd.Title) ScoringPositionTitle,
                   CONCAT_WS(' ',COALESCE(NULLIF(jd.Summary,''),NULLIF(p.JobDescriptionText,''),NULLIF(r.JobDescriptionText,''),r.BusinessJustification),
                       NULLIF(jd.RolePurpose,'')) Description
            FROM recruitment_open_positions p
            JOIN recruitment_requisitions r ON r.Id=p.RequisitionId AND r.ClientId=p.ClientId
            LEFT JOIN recruitment_job_postings posting ON posting.Id=@postingId AND posting.PositionId=p.Id
            LEFT JOIN recruitment_job_description_versions jd ON jd.Id=COALESCE(posting.JobDescriptionVersionId,p.ApprovedJobDescriptionVersionId) AND jd.ClientId=p.ClientId
                AND jd.RequisitionId=p.RequisitionId
            WHERE p.Id=@positionId AND p.ClientId=@clientId
            """, new { positionId, clientId, postingId });
        var stage = await db.QueryFirstOrDefaultAsync<PipelineAtsScoringSelection>("""
            SELECT cfg.ScoringProfileId,cfg.RequireHumanConfirmation
            FROM recruitment_position_pipeline_assignments assignment
            JOIN recruitment_pipeline_stages stage ON stage.PipelineVersionId=assignment.PipelineVersionId
              AND stage.CardScope='Application' AND stage.IsActive=TRUE
            JOIN recruitment_stage_ats_configurations cfg ON cfg.PipelineStageId=stage.Id
            WHERE assignment.PositionId=@positionId AND (assignment.JobPostingId IS NULL OR assignment.JobPostingId=@postingId) AND assignment.IsActive=TRUE
            ORDER BY assignment.JobPostingId IS NULL,stage.DisplayOrder,stage.Id LIMIT 1
            """, new { positionId, postingId });
        stage ??= await db.QueryFirstOrDefaultAsync<PipelineAtsScoringSelection>("""
            SELECT COALESCE(NULLIF(p.AtsScoringProfileId,0),NULLIF(r.AtsScoringProfileId,0)) ScoringProfileId
            FROM recruitment_open_positions p JOIN recruitment_requisitions r ON r.Id=p.RequisitionId
            WHERE p.Id=@positionId AND p.ClientId=@clientId
            """, new { positionId, clientId });
        var features = await FeatureSettingsAsync(db, clientId);
        var (profile, _) = await ResolveJobScoringProfileAsync(db, job, features, stage);
        var active = profile?.Criteria.Where(c => c.IsActive && c.Weight > 0).ToList() ?? [];
        if (profile != null && active.Count == 0) active = DefaultScoringCriteria();
        var skills = (await ReadAtsSkillsAsync(db, job)).Where(s => !string.IsNullOrWhiteSpace(s.SkillName))
            .Select(s => new StudioSkill(s.SkillName.Trim(), s.IsRequired, s.MinimumYears, s.MinimumProficiency, s.WeightPercent)).ToList();
        foreach (var required in new[] { true, false })
            if (!skills.Any(s => s.Required == required))
                skills.AddRange(SplitTerms(required ? job.RequiredSkills : job.PreferredSkills)
                    .Select(s => new StudioSkill(s, required, 0, "", 0)));

        var education = SplitTerms(job.Qualification).ToArray();
        var certifications = SplitTerms(job.Certifications).ToArray();
        string[] responsibilities = [];
        if (job.JobDescriptionVersionId is long id)
        {
            using var parts = await db.QueryMultipleAsync("""
                SELECT ResponsibilityText FROM recruitment_jd_responsibilities WHERE JobDescriptionVersionId=@id ORDER BY DisplayOrder,Id LIMIT 30;
                SELECT TRIM(CONCAT_WS(' ',QualificationName,NULLIF(Specialization,''))) FROM recruitment_jd_qualification_requirements
                    WHERE JobDescriptionVersionId=@id AND IsMandatory=TRUE ORDER BY DisplayOrder,Id;
                SELECT CertificationName FROM recruitment_jd_certification_requirements
                    WHERE JobDescriptionVersionId=@id AND IsMandatory=TRUE ORDER BY DisplayOrder,Id;
                """, new { id });
            responsibilities = (await parts.ReadAsync<string>()).ToArray();
            var requiredEducation = (await parts.ReadAsync<string>()).ToArray();
            var requiredCertificates = (await parts.ReadAsync<string>()).ToArray();
            if (requiredEducation.Length > 0) education = requiredEducation;
            if (requiredCertificates.Length > 0) certifications = requiredCertificates;
        }
        return new(job.ScoringPositionTitle, job.ExperienceRange, job.Description, responsibilities,
            skills.OrderByDescending(s => s.Required).ThenByDescending(s => s.Weight)
                .DistinctBy(s => s.Name, StringComparer.OrdinalIgnoreCase).ToArray(),
            education, certifications, profile?.ProfileName ?? "Assigned profile unavailable",
            active.OrderByDescending(c => c.Weight).Select(c => new StudioCriterion(c.CriterionCode, c.CriterionLabel, c.Weight)).ToArray())
            { PositionId = positionId, ClientId = clientId };
    }
}
