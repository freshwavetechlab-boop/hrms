using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class RecruitmentPipelineRepository
{
    internal const string QuickPipelineCode = "QUICK_HIRING";
    internal const string QuickFormCode = "QUICK_CANDIDATE_APPLICATION_V1";
    internal const string QuickOfferStageCode = "OFFER_READY";
    internal const string QuickPositionOfferOutcome = "Q_PUBLISHED";

    internal async Task<(long VersionId, string Error)> EnsureQuickPipelineAsync(int clientId, long templateId, AuthUser user)
    {
        await using var db = Db();
        var found = await db.QuerySingleOrDefaultAsync<(long Id, long? VersionId)>(@"SELECT d.Id, v.Id VersionId
FROM recruitment_pipeline_definitions d LEFT JOIN recruitment_pipeline_versions v ON v.Id=d.CurrentPublishedVersionId
 AND v.Status='Published' AND v.ScopeType='Hybrid' AND d.IsActive=TRUE
WHERE d.ClientId=@ClientId AND d.PipelineCode=@QuickPipelineCode",
            new { ClientId = clientId, QuickPipelineCode });
        if (found.Id > 0)
            return found.VersionId is long versionId ? (versionId, "") : (0, "The client's Q hiring pipeline is inactive. Ask its administrator to review it.");

        // Configuration managers can already save this graph. Job publishers
        // without configuration access are limited to the server-built preset.
        var (saved, error) = await SavePipelineConfigurationCoreAsync(new()
        {
            Definition = new() { ClientId = clientId, PipelineCode = QuickPipelineCode, PipelineName = "Quick Hiring", Description = "Quick Recruitment candidate journey" },
            Configuration = BuildQuickPipeline(templateId)
        }, user, quickPreset: !RecruitmentPermissions.CanConfigure(user));
        return (saved?.Version.Id ?? 0, error);
    }

    internal static SaveRecruitmentPipelineVersion BuildQuickPipeline(long templateId)
    {
        RecruitmentStageOfferConfiguration OfferPolicy() => new()
        {
            OfferTemplateId = templateId, BudgetBasis = "SalaryRangeMaximum", MaximumVariancePercent = 0,
            RequireApprovalWhenVarianceExceeded = false, RequireAcceptedOfferToAdvance = true
        };

        (string Code, string Name, string Type, string Scope)[] definitions =
        [
            ("JOB_PUBLISHING", "JD & publishing", "Screening", "Position"),
            (QuickOfferStageCode, "Offer ready", "Offer", "Position"),
            ("NEW", "New", "Screening", "Application"),
            ("CHECKING", "Checking", "Screening", "Application"),
            ("SHORTLISTED", "Shortlisted", "Screening", "Application"),
            ("INTERVIEW", "Interview", "Interview", "Application"),
            ("OFFER", "Offer", "Offer", "Application"),
            ("INTERNAL_JOINING", "Joining", "Joining", "Application"),
            ("HIRED", "Hired", "Completed", "Application"),
            ("NOT_SELECTED", "Not selected", "Rejected", "Application")
        ];
        var stages = definitions.Select((stage, index) => new RecruitmentPipelineStage
        {
            Id = -index - 1, StageCode = stage.Code, StageName = stage.Name, StageType = stage.Type, CardScope = stage.Scope,
            StageNumber = index + 1, DisplayOrder = index + 1, IsInitial = index == 0, IsTerminal = stage.Type is "Completed" or "Rejected",
            CalendarEnabled = stage.Type == "Interview", AllowSkip = stage.Code == "SHORTLISTED",
            InterviewConfiguration = stage.Type == "Interview" ? new() { RoundNumber = 1, DefaultDurationMinutes = 30, FeedbackRequired = false } : null,
            OfferConfiguration = stage.Type == "Offer" ? OfferPolicy() : null
        }).ToList();
        var transitions = new List<RecruitmentPipelineTransition>();
        void Add(int from, int to, string code, string label) => transitions.Add(new()
        {
            FromStageId = stages[from].Id, ToStageId = stages[to].Id, FromStageCode = stages[from].StageCode, ToStageCode = stages[to].StageCode,
            OutcomeCode = code, ActionLabel = label, DisplayOrder = transitions.Count + 1
        });
        Add(0, 1, QuickPositionOfferOutcome, "Job published");
        Add(1, 2, "Q_ACCEPT_APPLICATIONS", "Start candidate intake");
        Add(2, 3, "TO_CHECKING", "Move to Checking");
        Add(3, 4, "TO_SHORTLISTED", "Shortlist");
        Add(4, 5, "TO_INTERVIEW", "Move to Interview");
        Add(4, 6, "SKIP_INTERVIEW", "Skip interview and prepare offer");
        Add(5, 6, "TO_OFFER", "Prepare offer");
        Add(6, 7, "TO_JOINING", "Offer accepted");
        Add(7, 8, "TO_HIRED", "Mark hired");
        for (var index = 2; index <= 7; index++) Add(index, 9, "NOT_SELECTED", "Not selected");
        return new() { PipelineDefinitionId = 1, ScopeType = "Hybrid", Stages = stages, Transitions = transitions };
    }

    internal static string QuickPipelineValidation() => ValidatePipelineDraft(BuildQuickPipeline(1));
}
