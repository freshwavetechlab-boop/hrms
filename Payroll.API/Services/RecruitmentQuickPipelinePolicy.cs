using System.Data;
using Dapper;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

internal static class RecruitmentQuickPipelinePolicy
{
    internal static bool ManualReview(bool requested, string targetStageType) =>
        requested && targetStageType is "ATS" or "Screening" or "Shortlist" or "Shortlisted" or "Interview";

    internal static Task<bool> IsSeededRequestAsync(IDbConnection db, long requisitionId) =>
        db.ExecuteScalarAsync<bool>("""
SELECT EXISTS (SELECT 1 FROM recruitment_requisitions r
WHERE r.Id=@Id AND r.SourceType=@RequestSource AND EXISTS (
    SELECT 1 FROM recruitment_audit audit WHERE audit.EntityType='RecruitmentRequisition' AND audit.EntityId=r.Id AND audit.Action='Quick Recruitment Create'
))
""", new { Id = requisitionId, RequestSource = RecruitmentRepository.QuickRequestSource });

    // Verify the native request's server-side audit and the bound Q pipeline.
    internal static Task<bool> IsSeededAsync(IDbConnection db, long applicationId, IDbTransaction? transaction = null) =>
        db.ExecuteScalarAsync<bool>("""
SELECT EXISTS (
    SELECT 1 FROM recruitment_candidate_applications a
    JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=a.ClientId
    JOIN recruitment_requisitions r ON r.Id=p.RequisitionId AND r.ClientId=a.ClientId
    JOIN recruitment_application_pipeline_instances flow ON flow.ApplicationId=a.Id
    JOIN recruitment_pipeline_versions v ON v.Id=flow.PipelineVersionId
    JOIN recruitment_pipeline_definitions d ON d.Id=v.PipelineDefinitionId AND d.ClientId=a.ClientId
    WHERE a.Id=@ApplicationId AND d.PipelineCode=@PipelineCode AND r.SourceType=@RequestSource
      AND EXISTS (SELECT 1 FROM recruitment_audit audit
          WHERE audit.EntityType='RecruitmentRequisition' AND audit.EntityId=r.Id AND audit.Action='Quick Recruitment Create')
)
""", new { ApplicationId = applicationId, PipelineCode = RecruitmentPipelineRepository.QuickPipelineCode,
            RequestSource = RecruitmentRepository.QuickRequestSource }, transaction);
}
