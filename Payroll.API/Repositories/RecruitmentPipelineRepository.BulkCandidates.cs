using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentPipelineRepository
{
    internal async Task<RecruitmentPipelineVersion?> ReadBulkCandidatePipelineAsync(RecruitmentJobPosting job, AuthUser user,
        IDictionary<long, RecruitmentPipelineVersion?> versions)
    {
        await using var db = Db();
        await db.OpenAsync();
        var assignment = await ReadApplicationPipelineAssignmentAsync(db, new ApplicationSourceRow
        {
            ClientId = job.ClientId, PositionId = job.PositionId, JobPostingId = job.Id
        });
        if (assignment is null) return null;
        var versionId = assignment.PipelineVersionId;
        if (!versions.TryGetValue(versionId, out var version))
            versions[versionId] = version = await GetPipelineVersionAsync(versionId, user);
        return version;
    }

    internal async Task<(long VersionId, long StageId)> ReadCurrentBulkStageAsync(long applicationId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        if (!await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, applicationId, user)
            || !await RecruitmentAccessScope.CanAccessApplicationWorkLocationAsync(db, user, applicationId)) throw new UnauthorizedAccessException();
        return await db.QuerySingleOrDefaultAsync<(long VersionId, long StageId)>(@"
SELECT workflow.PipelineVersionId, stage.PipelineStageId
FROM recruitment_application_pipeline_instances workflow
JOIN recruitment_application_stage_instances stage ON stage.Id=workflow.CurrentStageInstanceId
WHERE workflow.ApplicationId=@ApplicationId", new { ApplicationId = applicationId });
    }

    internal static async Task<Dictionary<long, RecruitmentPipelineVersion>> ReadBulkCandidateTemplateGraphsAsync(
        MySqlConnector.MySqlConnection db, int clientId, long[] postingIds, CancellationToken cancellationToken)
    {
        var assignmentSql = ApplicationPipelineAssignmentSql("assignmentRow.PipelineVersionId", "posting.PositionId", "posting.Id");
        var assignedVersions = (await db.QueryAsync<(long PostingId, long? VersionId)>(new CommandDefinition($"""
            SELECT posting.Id,({assignmentSql}) FROM recruitment_job_postings posting
            WHERE posting.ClientId=@ClientId AND posting.Id IN @PostingIds
            """, new { ClientId = clientId, PostingIds = postingIds }, cancellationToken: cancellationToken)))
            .Where(row => row.VersionId.HasValue).ToArray();
        if (assignedVersions.Length == 0) return [];
        var versionIds = assignedVersions.Select(row => row.VersionId!.Value).Distinct().ToArray();
        using var results = await db.QueryMultipleAsync(new CommandDefinition("""
            SELECT stage.* FROM recruitment_pipeline_stages stage
            JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=stage.PipelineVersionId
            JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
            WHERE stage.PipelineVersionId IN @VersionIds AND definition.ClientId=@ClientId AND stage.CardScope='Application' AND stage.IsActive=TRUE
            ORDER BY stage.DisplayOrder,stage.Id;
            SELECT transitionRow.* FROM recruitment_pipeline_transitions transitionRow
            JOIN recruitment_pipeline_versions versionRow ON versionRow.Id=transitionRow.PipelineVersionId
            JOIN recruitment_pipeline_definitions definition ON definition.Id=versionRow.PipelineDefinitionId
            WHERE transitionRow.PipelineVersionId IN @VersionIds AND definition.ClientId=@ClientId AND transitionRow.IsActive=TRUE
            ORDER BY transitionRow.DisplayOrder,transitionRow.Id;
            """, new { ClientId = clientId, VersionIds = versionIds }, cancellationToken: cancellationToken));
        var stages = (await results.ReadAsync<RecruitmentPipelineStage>()).ToLookup(stage => stage.PipelineVersionId);
        var transitions = (await results.ReadAsync<RecruitmentPipelineTransition>()).ToLookup(transition => transition.PipelineVersionId);
        var graphs = versionIds.Where(id => stages.Contains(id)).ToDictionary(id => id, id => new RecruitmentPipelineVersion
        {
            Id = id, Stages = stages[id].ToList(), Transitions = transitions[id].ToList(),
        });
        return assignedVersions.Where(row => graphs.ContainsKey(row.VersionId!.Value))
            .ToDictionary(row => row.PostingId, row => graphs[row.VersionId!.Value]);
    }

    internal static List<RecruitmentPipelineTransition>? BulkCandidatePath(RecruitmentPipelineVersion pipeline, long from, long to)
    {
        if (from == to) return [];
        var stageById = pipeline.Stages.Where(stage => stage.IsActive && stage.CardScope == "Application").ToDictionary(stage => stage.Id);
        if (!stageById.TryGetValue(to, out var target) || !stageById.ContainsKey(from)) return null;
        var transitions = pipeline.Transitions.Where(edge => edge.IsActive && stageById.ContainsKey(edge.ToStageId));
        var outgoing = transitions.ToLookup(edge => edge.FromStageId);
        var previous = new Dictionary<long, RecruitmentPipelineTransition>();
        var visited = new HashSet<long> { from };
        var pending = new Queue<long>();
        pending.Enqueue(from);
        while (pending.TryDequeue(out var stageId))
        {
            if (stageById[stageId].IsTerminal) continue;
            foreach (var edge in outgoing[stageId].OrderBy(item => item.DisplayOrder))
            {
                var stage = stageById[edge.ToStageId];
                // A direct offer may follow an explicit skip transition, never a made-up interview.
                if (target.StageType == "Offer" && stage.StageType == "Interview") continue;
                if (stage.Id != target.Id && (stage.IsTerminal || stage.StageType is "Joining" or "Rejected" or "Completed")) continue;
                if (!visited.Add(stage.Id)) continue;
                previous.Add(stage.Id, edge);
                if (stage.Id == to)
                {
                    var path = new List<RecruitmentPipelineTransition>();
                    while (previous.TryGetValue(stage.Id, out var prior))
                    {
                        path.Add(prior);
                        stage = stageById[prior.FromStageId];
                    }
                    path.Reverse();
                    return path;
                }
                pending.Enqueue(stage.Id);
            }
        }
        return null;
    }
}
