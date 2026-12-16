using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    private sealed class BulkApplicationRow : RecruitmentCandidate
    {
        public long ApplicationId { get; set; }
        public string ApplicationCode { get; set; } = "";
        public long PositionId { get; set; }
        public long? JobPostingId { get; set; }
        public string StageName { get; set; } = "";
        public long? StageId { get; set; }
        public long? PipelineVersionId { get; set; }
        public decimal? DisplayedScore { get; set; }
        public decimal? ImportedScore { get; set; }
        public decimal? OfferedCtc { get; set; }
        public DateTime? ProposedJoiningDate { get; set; }
        public string? OfferStatus { get; set; }
        public string? EmployeeDetails { get; set; }
    }

    internal async Task<List<RecruitmentQuickCandidateJobChoice>> GetBulkCandidateJobChoicesAsync(int clientId, AuthUser user,
        RecruitmentPipelineRepository pipelines, CancellationToken cancellationToken)
    {
        RequireBulkCandidateAccess(user, clientId);
        var postings = (await pipelines.GetJobPostingsAsync(clientId, user))
            .Where(row => row.ClientId == clientId && row.Status is "Published" or "Closed")
            .GroupBy(row => row.PositionId)
            .Select(group => group.OrderByDescending(row => row.Status == "Published")
                .ThenByDescending(row => row.PublishedAtUtc ?? row.CreatedAtUtc).ThenByDescending(row => row.Id).First()).ToArray();
        if (postings.Length == 0) return [];

        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var parameters = new DynamicParameters(new { ClientId = clientId, user.AssignedClientIds, PostingIds = postings.Select(row => row.Id).ToArray() });
        var scope = await ApplicationsPageScopeAsync(db, user, parameters, cancellationToken, postings.Select(row => row.PositionId).ToArray());
        var counts = (await db.QueryAsync<(long PositionId, long? PostingId, int Count)>(new CommandDefinition($"""
            SELECT a.PositionId,a.JobPostingId,COUNT(*) {PagePositionJoin} {scope}
            AND p.ClientId=a.ClientId AND (a.JobPostingId IS NULL OR a.JobPostingId IN @PostingIds)
            GROUP BY a.PositionId,a.JobPostingId
            """, parameters, cancellationToken: cancellationToken)))
            .ToDictionary(row => (row.PositionId, row.PostingId), row => row.Count);
        return postings.Select(posting => new RecruitmentQuickCandidateJobChoice(
            posting.Id, posting.PositionId, posting.PositionCode, string.IsNullOrWhiteSpace(posting.PublicTitle) ? posting.PositionTitle : posting.PublicTitle,
            posting.JobLocation, counts.GetValueOrDefault((posting.PositionId, posting.Id)) + counts.GetValueOrDefault((posting.PositionId, null)))).ToList();
    }

    internal async Task<RecruitmentQuickCandidateTemplate> GetBulkCandidateTemplateAsync(int clientId, long[] postingIds, bool includeExisting,
        AuthUser user, RecruitmentPipelineRepository pipelines, CancellationToken cancellationToken)
    {
        RequireBulkCandidateAccess(user, clientId);
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var irctcContract = await IrctcQuickOfferContract.FindReplacementAsync(db, clientId) is not null;
        var ids = postingIds.Distinct().ToArray();
        if (ids.Length == 0)
        {
            var job = await BulkCandidateIntakeJobAsync(clientId);
            return new([new(0, job.Posting.PositionCode, job.Posting.PublicTitle, "", BulkTemplateStages(job))], [], irctcContract);
        }
        var postings = (await pipelines.GetJobPostingsAsync(clientId, user, ids))
            .Where(row => row.ClientId == clientId && row.Status is "Published" or "Closed").ToArray();
        if (postings.Length != ids.Length || postings.Select(job => job.PositionId).Distinct().Count() != postings.Length)
            throw new InvalidOperationException("Choose jobs available for this client.");

        var graphs = await RecruitmentPipelineRepository.ReadBulkCandidateTemplateGraphsAsync(db, clientId, ids, cancellationToken);
        var jobs = postings.Select(posting =>
        {
            var graph = graphs.GetValueOrDefault(posting.Id);
            var initial = graph?.Stages.OrderByDescending(stage => stage.IsInitial).ThenBy(stage => stage.DisplayOrder).ThenBy(stage => stage.Id).FirstOrDefault();
            var stages = graph is null || initial is null ? [] : BulkTemplateStages(new BulkJob(posting, graph, initial));
            return new RecruitmentQuickCandidateJob(posting.Id, posting.PositionCode,
                string.IsNullOrWhiteSpace(posting.PublicTitle) ? posting.PositionTitle : posting.PublicTitle, posting.JobLocation, stages);
        }).ToList();
        if (!includeExisting) return new(jobs, [], irctcContract);
        var rows = await ReadBulkApplicationsAsync(db, clientId, postings, user, null, cancellationToken);
        return new(jobs, FormatBulkCandidateRows(rows, postings), irctcContract);
    }

    private static List<string> BulkTemplateStages(BulkJob job) =>
        job.Stages.Where(stage => RecruitmentPipelineRepository.BulkCandidatePath(job.Pipeline, job.Initial.Id, stage.Id) is not null)
            .Select(stage => stage.StageName).ToList();

    private async Task<BulkJob> BulkCandidateIntakeJobAsync(int clientId)
    {
        await using var db = Db();
        var name = await db.ExecuteScalarAsync<string?>("SELECT Name FROM clients WHERE Id=@Id AND IsActive=TRUE", new { Id = clientId })
            ?? throw new InvalidOperationException("Select an active client.");
        var title = RecruitmentQuickRepository.CandidateIntakeTitle(name);
        var configuration = RecruitmentPipelineRepository.BuildQuickPipeline(0);
        var pipeline = new RecruitmentPipelineVersion { Stages = configuration.Stages, Transitions = configuration.Transitions };
        return new(new RecruitmentJobPosting { ClientId = clientId, PositionCode = title, PublicTitle = title }, pipeline,
            pipeline.Stages.First(stage => stage.StageCode == "NEW"));
    }

    internal async Task<List<Dictionary<string, string>>> ExportBulkCandidatesAsync(int clientId, long[] postingIds, AuthUser user,
        RecruitmentPipelineRepository pipelines, CancellationToken cancellationToken)
    {
        RequireBulkCandidateAccess(user, clientId);
        var jobs = await LoadBulkCandidateJobsAsync(clientId, postingIds, user, pipelines);
        if (jobs.Count == 0 || jobs.Count != postingIds.Distinct().Count()
            || jobs.Select(job => job.Posting.PositionId).Distinct().Count() != jobs.Count)
            throw new InvalidOperationException("Choose jobs with an active hiring pipeline.");
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var postings = jobs.Select(job => job.Posting).ToArray();
        var rows = await ReadBulkApplicationsAsync(db, clientId, postings, user, null, cancellationToken);
        return FormatBulkCandidateRows(rows, postings);
    }

    private static List<Dictionary<string, string>> FormatBulkCandidateRows(IEnumerable<BulkApplicationRow> rows, IReadOnlyCollection<RecruitmentJobPosting> postings)
    {
        var codes = postings.ToDictionary(job => job.PositionId, job => job.PositionCode);
        return rows.Select(row =>
        {
            var cells = new Dictionary<string, string>
            {
                ["applicationCode"] = row.ApplicationCode, ["job"] = codes[row.PositionId],
                ["firstName"] = row.FirstName, ["lastName"] = row.LastName, ["email"] = row.Email, ["phone"] = row.Phone,
                ["years"] = BulkNumber(row.TotalExperienceMonths / 12), ["months"] = BulkNumber(row.TotalExperienceMonths % 12),
                ["title"] = row.CurrentTitle, ["company"] = row.CurrentCompany, ["location"] = row.CurrentLocation,
                ["currentCtc"] = BulkNumber(row.CurrentCtc / 100_000), ["expectedCtc"] = BulkNumber(row.ExpectedCtc / 100_000),
                ["notice"] = BulkNumber(row.NoticePeriodDays), ["ats"] = BulkNumber(row.DisplayedScore), ["status"] = row.StageName,
                ["annualCtc"] = BulkNumber(row.OfferedCtc), ["joining"] = row.ProposedJoiningDate?.ToString("dd-MM-yyyy", CultureInfo.InvariantCulture) ?? "",
            };
            if (!string.IsNullOrWhiteSpace(row.EmployeeDetails))
            {
                using var details = JsonDocument.Parse(row.EmployeeDetails);
                if (details.RootElement.ValueKind == JsonValueKind.Object)
                    foreach (var key in BulkEmployeeKeys.Concat(IrctcOfferWorkbookFields.Keys))
                        if (details.RootElement.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String)
                            cells[key] = value.GetString() ?? "";
            }
            return cells;
        }).ToList();
    }

    private static async Task<IEnumerable<BulkApplicationRow>> ReadBulkApplicationsAsync(MySqlConnection db, int clientId,
        IReadOnlyCollection<RecruitmentJobPosting> postings, AuthUser user, string[]? codes, CancellationToken cancellationToken)
    {
        if (postings.Count == 0 || codes is { Length: 0 }) return [];
        var parameters = new DynamicParameters(new
        {
            ClientId = clientId, user.AssignedClientIds,
            PostingIds = postings.Select(job => job.Id).Distinct().ToArray(), Codes = codes,
            DetailsReason = BulkDetailsReason,
        });
        var scope = await ApplicationsPageScopeAsync(db, user, parameters, cancellationToken, postings.Select(job => job.PositionId).Distinct().ToArray());
        scope += " AND p.ClientId=a.ClientId AND (a.JobPostingId IS NULL OR a.JobPostingId IN @PostingIds)";
        if (codes is not null) scope += " AND a.ApplicationCode IN @Codes";
        return await db.QueryAsync<BulkApplicationRow>(new CommandDefinition($"""
            SELECT c.*,a.Id ApplicationId,a.ApplicationCode,a.PositionId,a.JobPostingId,
                COALESCE(stage.StageName,a.CurrentStage) StageName,stage.Id StageId,instance.PipelineVersionId,
                COALESCE(s.OverrideScore,s.TotalScore,CAST(JSON_UNQUOTE(JSON_EXTRACT(details.MetadataJson,'$.AtsScore')) AS DECIMAL(6,2))) DisplayedScore,
                CAST(JSON_UNQUOTE(JSON_EXTRACT(details.MetadataJson,'$.AtsScore')) AS DECIMAL(6,2)) ImportedScore,
                CAST(JSON_EXTRACT(details.MetadataJson,'$.EmployeeDetails') AS CHAR) EmployeeDetails,
                offer.OfferedCtc,offer.ProposedJoiningDate,offer.Status OfferStatus
            {PagePositionJoin}
            JOIN recruitment_candidates c ON c.Id=a.CandidateId
            LEFT JOIN recruitment_application_pipeline_instances instance ON instance.ApplicationId=a.Id
            LEFT JOIN recruitment_application_stage_instances visit ON visit.Id=instance.CurrentStageInstanceId
            LEFT JOIN recruitment_pipeline_stages stage ON stage.Id=visit.PipelineStageId
            LEFT JOIN recruitment_application_scores s ON s.Id=(
                SELECT score.Id FROM recruitment_application_scores score WHERE score.ApplicationId=a.Id AND score.IsCurrent=TRUE
                AND (a.ResumeId IS NULL OR score.ResumeId=a.ResumeId) ORDER BY score.Id DESC LIMIT 1)
            LEFT JOIN recruitment_application_stage_history details ON details.Id=(
                SELECT history.Id FROM recruitment_application_stage_history history WHERE history.ApplicationId=a.Id
                AND history.Reason=@DetailsReason ORDER BY history.Id DESC LIMIT 1)
            LEFT JOIN recruitment_offers offer ON offer.Id=(
                SELECT terms.Id FROM recruitment_offers terms WHERE terms.ApplicationId=a.Id
                AND terms.Status NOT IN ('Rejected','Withdrawn','Expired') ORDER BY terms.Id DESC LIMIT 1)
            {scope}
            ORDER BY a.PositionId,a.Id
            """, parameters, cancellationToken: cancellationToken));
    }

    private static string BulkNumber(decimal? value) => value?.ToString(CultureInfo.InvariantCulture) ?? "";
}
