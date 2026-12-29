using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    private const string PagePositionJoin = " FROM recruitment_candidate_applications a JOIN recruitment_open_positions p ON p.Id=a.PositionId";
    private const string PageApplicationJoin = PagePositionJoin + """

        JOIN recruitment_candidates c ON c.Id=a.CandidateId
        LEFT JOIN clients cl ON cl.Id=a.ClientId
        LEFT JOIN authusers u ON u.Id=a.RecruiterUserId
        LEFT JOIN recruitment_application_scores s ON s.ApplicationId=a.Id AND s.IsCurrent=TRUE AND (a.ResumeId IS NULL OR s.ResumeId=a.ResumeId)
        """ + BulkProfileJoin + ProfileReviewJoin;
    private const string PageCandidateName = "TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,'')))";
    private const string DocumentScore = "COALESCE(s.OverrideScore,s.TotalScore," + BulkScoreSql + ")";
    private const string PageScore = "COALESCE(" + DocumentScore + "," + ProfileScoreSql + ")";
    private const string PageNew = "LOWER(COALESCE(a.CurrentStage,'')) REGEXP 'new|application|intake'";
    private const string PageRejected = "LOWER(CONCAT_WS(' ',a.CurrentStage,a.CurrentStatus)) REGEXP 'reject|withdraw'";
    private const string PagePublished = "LOWER(COALESCE(a.SourceType,'')) REGEXP 'public[[:space:]]*job|career'";
    private const string PageCurrentStageJoin = " JOIN recruitment_application_pipeline_instances flow ON flow.ApplicationId=a.Id"
        + " JOIN recruitment_application_stage_instances flowStage ON flowStage.Id=flow.CurrentStageInstanceId";
    private static readonly IReadOnlyDictionary<string, string> ApplicationPageColumns = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
    {
        ["applicationCode"] = "a.ApplicationCode", ["candidateName"] = PageCandidateName, ["positionTitle"] = "p.PositionTitle",
        ["clientName"] = "COALESCE(cl.Name,'')", ["sourceType"] = "a.SourceType", ["currentStage"] = "a.CurrentStage",
        ["recruiterName"] = "COALESCE(u.DisplayName,u.Email,'')", ["appliedAt"] = "a.AppliedAt",
        ["currentCtc"] = "c.CurrentCtc", ["expectedCtc"] = "c.ExpectedCtc", ["noticePeriodDays"] = "c.NoticePeriodDays",
    };
    private static readonly HashSet<string> ApplicationPayColumns = new(["currentCtc", "expectedCtc", "noticePeriodDays"], StringComparer.OrdinalIgnoreCase);

    private static bool CanReadApplicationPayTerms(AuthUser user) =>
        RecruitmentPermissions.Has(user, "recruitment.candidate.view", "recruitment.offer.manage", "recruitment.proposal.manage");

    public async Task<RecruitmentApplicationsPage> GetApplicationsPageAsync(AuthUser user, RecruitmentApplicationsPageQuery query, CancellationToken cancellationToken)
    {
        var result = new RecruitmentApplicationsPage { PageSize = Math.Clamp(query.PageSize ?? 25, 1, 100) };
        var clientId = query.ClientId is > 0 ? query.ClientId : user.ClientId;
        var isSystem = RecruitmentPipelineStageAccess.IsSystem(user);
        if ((!isSystem && (user.Id <= 0 || !user.IsActive || user.MustChangePassword))
            || clientId.HasValue && !AllowsListClient(user, clientId.Value)) return result;

        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var parameters = new DynamicParameters(new { ClientId = user.ClientId ?? clientId, user.AssignedClientIds });
        var scope = await ApplicationsPageScopeAsync(db, user, parameters, cancellationToken);
        if (query.IncludeFacets != false)
            await ReadApplicationPageFacetsAsync(db, scope, parameters, result, cancellationToken);

        var filters = new List<string>();
        if (query.PositionId is > 0) Add("a.PositionId=@PositionId", "PositionId", query.PositionId);
        if (query.CandidateId is > 0) Add("a.CandidateId=@CandidateId", "CandidateId", query.CandidateId);
        if (query.ApplicationId is > 0) Add("a.Id=@ApplicationId", "ApplicationId", query.ApplicationId);
        if (!string.IsNullOrWhiteSpace(query.Stage)) Add("a.CurrentStage=@Stage", "Stage", query.Stage.Trim());
        if (query.ExcludeTalentPool == true) Add("c.ClientId<>@GlobalClientId", "GlobalClientId", GlobalTalentPoolClientId);
        if (!string.IsNullOrWhiteSpace(query.Search))
        {
            var search = query.Search.Trim();
            Add($"LOCATE(LOWER(@Search),LOWER(CONCAT_WS(' ',{PageCandidateName},c.CandidateCode,c.Email,c.Phone,a.ApplicationCode,p.PositionCode,p.PositionTitle)))>0",
                "Search", search[..Math.Min(200, search.Length)]);
        }
        if (query.Source == "published") filters.Add(PagePublished);
        if (query.Source == "manual") filters.Add($"NOT ({PagePublished})");
        switch (query.QuickFilter)
        {
            case "new": filters.Add(PageNew); break;
            case "needs-score": filters.Add($"{PageScore} IS NULL"); break;
            case "scored": filters.Add($"{PageScore} IS NOT NULL"); break;
            case "rejected": filters.Add(PageRejected); break;
            case "interview-ready": filters.Add("(" + InterviewReadySql + ")"); break;
            case "quick-interview-plan":
                filters.Add("NOT (" + PageRejected + @") AND (EXISTS(SELECT 1 FROM recruitment_application_pipeline_instances pi
 JOIN recruitment_application_stage_instances visit ON visit.Id=pi.CurrentStageInstanceId AND visit.Status='Active'
 JOIN recruitment_pipeline_stages stage ON stage.Id=visit.PipelineStageId AND stage.StageType='Interview'
 WHERE pi.ApplicationId=a.Id AND pi.Status='Active') OR (a.CurrentStage IN ('Shortlisted','Interview','Interview Scheduled','Interview Completed')
 AND NOT EXISTS(SELECT 1 FROM recruitment_application_pipeline_instances pi WHERE pi.ApplicationId=a.Id)))");
                break;
            case "interview-skipped": filters.Add(BulkInterviewSkippedSql); filters.Add("NOT (" + PageRejected + ")"); break;
            case "offer-ready":
                filters.Add("EXISTS(SELECT 1 FROM recruitment_application_stage_instances visit JOIN recruitment_pipeline_stages stage ON stage.Id=visit.PipelineStageId WHERE visit.Id=a.CurrentPipelineStageInstanceId AND stage.StageType='Offer')");
                filters.Add("NOT (" + PageRejected + ")");
                break;
            case "interview-queue":
                filters.Add("NOT (" + PageRejected + ") AND (a.CurrentStage IN ('Shortlisted','Selected for Interview','Ready for Interview') OR (" + InterviewReadySql + "))");
                filters.Add("NOT EXISTS(SELECT 1 FROM recruitment_interviews scheduled WHERE scheduled.ApplicationId=a.Id AND scheduled.Status IN ('Scheduled','Rescheduled'))");
                break;
            case "pipeline":
                filters.Add($"{DocumentScore} >= COALESCE(NULLIF(s.ShortlistThreshold,0),60)");
                filters.Add($"NOT ({PageNew}) AND NOT ({PageRejected})");
                break;
        }
        switch (query.ScoreBand)
        {
            case "needs-score": filters.Add($"{PageScore} IS NULL"); break;
            case "below-60": filters.Add($"{PageScore}<60"); break;
            case "60-79": filters.Add($"{PageScore}>=60 AND {PageScore}<80"); break;
            case "80-plus": filters.Add($"{PageScore}>=80"); break;
        }
        var canReadPay = CanReadApplicationPayTerms(user);
        var columnFilters = ReadApplicationColumnFilters(query.ColumnFilters);
        foreach (var (key, values) in columnFilters)
        {
            if (!ApplicationPageColumns.TryGetValue(key, out var column)) continue;
            var parameter = $"ColumnValues{filters.Count}";
            if (ApplicationPayColumns.Contains(key))
            {
                if (!canReadPay) continue;
                Add($"{column} IN @{parameter}", parameter, values.Select(ParseApplicationAmount).OfType<decimal>().ToArray());
            }
            else if (key == "appliedAt")
                Add($"{column} IN @{parameter}", parameter, values.Select(ParseApplicationDate).OfType<DateTime>().ToArray());
            else Add($"{column} IN @{parameter}", parameter, values);
        }

        var where = filters.Count == 0 ? scope : $"{scope} AND {string.Join(" AND ", filters)}";
        var page = Math.Max(1, query.Page ?? 1);
        var columnDirection = query.Direction is "asc" or "ascend" ? "ASC" : "DESC";
        var order = query.ColumnSort is { } keySort && (canReadPay || !ApplicationPayColumns.Contains(keySort))
            && ApplicationPageColumns.TryGetValue(keySort, out var sortColumn)
            ? $"{sortColumn} {columnDirection},a.Id {columnDirection}"
            : query.Sort == "oldest" ? "a.AppliedAt ASC,a.Id ASC" : "a.AppliedAt DESC,a.Id DESC";
        var sortScore = query.ColumnSort == "atsScore" || (string.IsNullOrEmpty(query.ColumnSort) && query.Sort == "score");
        var sortEligibility = query.ColumnSort == "eligibilityStatus";
        var needsAssessment = !string.IsNullOrEmpty(query.Eligibility) || query.QuickFilter is "review" or "ineligible" or "pipeline"
            || query.ScoreBand is "below-60" or "60-79" or "80-plus" || sortScore || sortEligibility
            || columnFilters.ContainsKey("atsScore") || columnFilters.ContainsKey("eligibilityStatus");
        long[] ids;
        if (needsAssessment)
        {
            var matches = await ReadAssessedApplicationIdsAsync(db, where, order, parameters, query, columnFilters, sortScore, sortEligibility,
                columnDirection == "ASC", cancellationToken);
            result.Total = matches.Count;
            result.Page = ClampApplicationPage(page, result.Total, result.PageSize);
            ids = matches.Skip((result.Page - 1) * result.PageSize).Take(result.PageSize).ToArray();
            if (query.IncludeFacets != false && query.QuickFilter is ("review" or "ineligible" or "pipeline"))
                result.Counts[query.QuickFilter] = result.Total;
        }
        else
        {
            result.Total = filters.Count == 0 && result.Counts.TryGetValue("all", out var all)
                ? all : await db.ExecuteScalarAsync<long>(new CommandDefinition("SELECT COUNT(*)" + PageApplicationJoin + where, parameters,
                    cancellationToken: cancellationToken));
            result.Page = ClampApplicationPage(page, result.Total, result.PageSize);
            parameters.Add("Limit", result.PageSize);
            parameters.Add("Offset", ((long)result.Page - 1) * result.PageSize);
            ids = (await db.QueryAsync<long>(new CommandDefinition($"SELECT a.Id{PageApplicationJoin}{where} ORDER BY {order} LIMIT @Limit OFFSET @Offset",
                parameters, cancellationToken: cancellationToken))).ToArray();
        }
        var includePipelineLayout = query.IncludePipelineLayout == true && clientId is > 0;
        if (ids.Length > 0)
        {
            var rows = (await ApplicationsAsync(db, user, clientId: clientId, pageIds: ids, cancellationToken: cancellationToken, includePipelineStage: includePipelineLayout))
                .ToDictionary(row => row.Id);
            result.Rows = ids.Where(rows.ContainsKey).Select(id => rows[id]).ToArray();
            if ((query.IncludeStageMoves == true || query.QuickFilter == "quick-interview-plan") && !IsPanelScoped(user) &&
                RecruitmentPermissions.Has(user, "recruitment.interview.schedule", "recruitment.manage", "settings.manage"))
            {
                // Read one batch for the visible page. Saving rechecks the room under the job lock.
                foreach (var group in (await QuickHistoryAsync(db, ids)).GroupBy(item => item.ApplicationId))
                {
                    if (!rows.TryGetValue(group.Key, out var row)) continue;
                    var context = new RecruitmentInterviewSchedulingContext();
                    FillQuickSchedule(context, group);
                    var latest = group.MaxBy(item => item.Id)!;
                    row.LatestInterviewResult = latest.Status == "Completed" ? latest.Result : "Pending";
                    row.InterviewDecisionPending = row.LatestInterviewResult == "Pending" && latest.HasPanelFeedback;
                    row.HasPriorInterview = true;
                    row.ActiveInterviewId = context.ActiveInterviewId;
                    row.ActiveInternalRoom = context.ActiveInternalRoom;
                }
            }
        }
        if (includePipelineLayout)
            result.PipelineLayout = await ReadApplicationsPipelineLayoutAsync(db, user, clientId!.Value, query.PositionId, result.Rows, cancellationToken);
        if (query.QuickFilter == "interview-queue") result.Counts[query.QuickFilter] = result.Total;
        if (query.IncludeStageMoves == true && user.Permissions.Any(permission =>
            permission.Equals("recruitment.manage", StringComparison.OrdinalIgnoreCase) || permission.Equals("settings.manage", StringComparison.OrdinalIgnoreCase)))
            await PopulateStageMovesAsync(db, result.Rows, user, cancellationToken);
        foreach (var row in result.Rows) ApplyProfileScoreForDisplay(row);
        return result;

        void Add(string clause, string parameter, object? value)
        {
            filters.Add(clause);
            parameters.Add(parameter, value);
        }
    }

    private static async Task<RecruitmentApplicationsPipelineLayout> ReadApplicationsPipelineLayoutAsync(MySqlConnection db,
        AuthUser user, int clientId, long? positionId, IReadOnlyList<RecruitmentCandidateApplication> applications, CancellationToken ct)
    {
        var assignedVersions = Array.Empty<long>();
        if (positionId is > 0)
        {
            var location = await db.QueryFirstOrDefaultAsync<string>(new CommandDefinition(
                "SELECT COALESCE(JobLocation,'') FROM recruitment_open_positions WHERE ClientId=@ClientId AND Id=@PositionId",
                new { ClientId = clientId, PositionId = positionId }, cancellationToken: ct));
            if (location is not null && await RecruitmentAccessScope.CanAccessLocationAsync(db, user, clientId, location))
                assignedVersions = (await db.QueryAsync<long>(new CommandDefinition(
                    "SELECT DISTINCT PipelineVersionId FROM recruitment_position_pipeline_assignments WHERE PositionId=@PositionId AND IsActive=TRUE",
                    new { PositionId = positionId }, cancellationToken: ct))).ToArray();
        }
        var runtimeVersions = assignedVersions.Concat(applications.Where(row => row.PipelineVersionId is > 0)
            .Select(row => row.PipelineVersionId!.Value)).Distinct().ToArray();
        var pipelines = (await db.QueryAsync<RecruitmentApplicationsPipeline>(new CommandDefinition("""
            SELECT COALESCE(v.Id,0) VersionId,d.PipelineName,COALESCE(v.Status,'') Status
            FROM recruitment_pipeline_definitions d
            LEFT JOIN recruitment_pipeline_versions v ON v.PipelineDefinitionId=d.Id AND
              (v.Id IN @RuntimeVersions OR (d.IsActive=TRUE AND @IncludeClientPipelines=TRUE AND
                v.Id=COALESCE(d.CurrentPublishedVersionId,CASE WHEN @IncludeDrafts=TRUE THEN (
                  SELECT latest.Id FROM recruitment_pipeline_versions latest WHERE latest.PipelineDefinitionId=d.Id AND latest.Status='Draft'
                  ORDER BY latest.VersionNumber DESC,latest.Id DESC LIMIT 1) END)))
            WHERE d.ClientId=@ClientId
            ORDER BY d.IsActive DESC,d.PipelineName,v.VersionNumber DESC
            """, new { ClientId = clientId, RuntimeVersions = runtimeVersions, IncludeClientPipelines = assignedVersions.Length == 0,
                IncludeDrafts = RecruitmentPermissions.CanConfigure(user) }, cancellationToken: ct))).ToArray();
        var versions = pipelines.Where(row => row.VersionId > 0).ToArray();
        if (versions.Length == 0) return new(pipelines.Length > 0, []);

        var currentStageIds = applications.Where(row => row.CurrentPipelineStageId is > 0).Select(row => row.CurrentPipelineStageId!.Value).Distinct().ToArray();
        var stages = (await db.QueryAsync<RecruitmentApplicationsPipelineStage>(new CommandDefinition("""
            SELECT Id,PipelineVersionId,StageName,StageType,CardScope,IsTerminal
            FROM recruitment_pipeline_stages
            WHERE PipelineVersionId IN @VersionIds AND (IsActive=TRUE OR Id IN @CurrentStageIds)
            ORDER BY DisplayOrder,Id
            """, new { VersionIds = versions.Select(row => row.VersionId).ToArray(), CurrentStageIds = currentStageIds },
            cancellationToken: ct))).ToArray();
        var allowed = await RecruitmentPipelineStageAccess.AllowedStageIdsAsync(db, stages.Select(stage => stage.Id), user);
        var stagesByVersion = stages.Where(stage => allowed.Contains(stage.Id)).ToLookup(stage => stage.PipelineVersionId);
        foreach (var pipeline in versions) pipeline.Stages = stagesByVersion[pipeline.VersionId].ToArray();
        return new(true, versions.Where(pipeline => pipeline.Stages.Count > 0).ToArray());
    }

    private static async Task PopulateStageMovesAsync(MySqlConnection db, IReadOnlyList<RecruitmentCandidateApplication> applications, AuthUser user, CancellationToken cancellationToken)
    {
        var managed = applications.Where(row => row.PipelineInstanceId is > 0).ToDictionary(row => row.Id);
        if (managed.Count == 0) return;
        var moves = (await db.QueryAsync<StageMoveRow>(new CommandDefinition(@"
SELECT a.Id ApplicationId,a.ClientId,p.BranchId,a.LastStageChangedAt,t.Id,n.StageName,t.ActionLabel,t.RequiresReason,
       (n.DisplayOrder>f.DisplayOrder AND NOT EXISTS (
           SELECT 1 FROM recruitment_pipeline_stages middleStage
           WHERE middleStage.PipelineVersionId=t.PipelineVersionId AND middleStage.CardScope='Application'
             AND middleStage.IsActive=TRUE AND middleStage.IsTerminal=FALSE
             AND middleStage.DisplayOrder>f.DisplayOrder AND middleStage.DisplayOrder<n.DisplayOrder)) IsNextStep,
EXISTS(SELECT 1 FROM recruitment_pipeline_transition_requests requests
WHERE requests.ApplicationId=a.Id AND requests.StageInstanceId=si.Id AND requests.TransitionId=t.Id
AND requests.Status IN ('Requested','Pending Approval')) PendingApproval"
            + RecruitmentPipelineRepository.ActiveApplicationTransitionsSql + @"
JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=a.ClientId
WHERE a.Id IN @Ids ORDER BY t.DisplayOrder,t.Id", new { Ids = managed.Keys.ToArray() }, cancellationToken: cancellationToken))).ToArray();

        var visible = moves.Where(move => managed[move.ApplicationId].LastStageChangedAt == move.LastStageChangedAt);
        if (RecruitmentAccessScope.IsRestricted(user))
        {
            var permitted = new HashSet<(int ClientId, int BranchId)>();
            foreach (var clientId in moves.Select(move => move.ClientId).Distinct())
                foreach (var location in await RecruitmentAccessScope.WorkLocationsAsync(db, user, clientId))
                    permitted.Add((clientId, location.Id));
            visible = visible.Where(move => permitted.Contains((move.ClientId, move.BranchId)));
        }
        var byApplication = visible.ToLookup(move => move.ApplicationId);
        foreach (var row in managed.Values)
            row.StageMoves = byApplication[row.Id].Select(move => new RecruitmentApplicationStageMove(move.Id, move.StageName, move.ActionLabel, move.RequiresReason, move.PendingApproval, move.IsNextStep)).ToArray();
    }

    private sealed class StageMoveRow
    {
        public bool IsNextStep { get; set; }
        public long ApplicationId { get; set; }
        public int ClientId { get; set; }
        public int BranchId { get; set; }
        public DateTime LastStageChangedAt { get; set; }
        public long Id { get; set; }
        public string StageName { get; set; } = "";
        public string ActionLabel { get; set; } = "";
        public bool RequiresReason { get; set; }
        public bool PendingApproval { get; set; }
    }

    private static async Task<string> ApplicationsPageScopeAsync(MySqlConnection db, AuthUser user, DynamicParameters parameters,
        CancellationToken cancellationToken, long[]? positionIds = null)
    {
        var scope = " WHERE a.ApplicationType='Application' AND a.ClientId>0 AND (@ClientId IS NULL OR a.ClientId=@ClientId)";
        if (SelectedClientAccess.IsSelected(user)) scope += " AND a.ClientId IN @AssignedClientIds";
        if (positionIds is not null)
        {
            parameters.Add("RequestedPositionIds", positionIds);
            scope += " AND a.PositionId IN @RequestedPositionIds";
        }

        if (RecruitmentAccessScope.IsRestricted(user))
        {
            // Application access historically uses the position's displayed location label. Resolve it once
            // per distinct location instead of making a scope query for every application in the client.
            var positions = await db.QueryAsync<ApplicationPageLocation>(new CommandDefinition(
                "SELECT DISTINCT a.ClientId,p.Id PositionId,p.JobLocation" + PagePositionJoin + scope + " AND p.ClientId=a.ClientId",
                parameters, cancellationToken: cancellationToken));
            var allowed = new List<long>();
            foreach (var group in positions.GroupBy(p => (p.ClientId, p.JobLocation)))
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (await RecruitmentAccessScope.CanAccessLocationAsync(db, user, group.Key.ClientId, group.Key.JobLocation))
                    allowed.AddRange(group.Select(p => p.PositionId));
            }
            if (allowed.Count == 0) return scope + " AND FALSE";
            parameters.Add("ScopePositionIds", allowed.Distinct().ToArray());
            scope += " AND p.ClientId=a.ClientId AND p.Id IN @ScopePositionIds";
        }

        if (RecruitmentPipelineStageAccess.IsSystem(user) || RecruitmentPipelineStageAccess.IsAdministrator(user)
            || !await RecruitmentPipelineStageAccess.HasPoliciesAsync(db)) return scope;
        var stageIds = await db.QueryAsync<long>(new CommandDefinition(
            "SELECT DISTINCT flowStage.PipelineStageId" + PagePositionJoin + PageCurrentStageJoin + scope + " AND flowStage.PipelineStageId>0",
            parameters, cancellationToken: cancellationToken));
        var allowedStages = await RecruitmentPipelineStageAccess.AllowedStageIdsAsync(db, stageIds, user);
        parameters.Add("ScopeStageIds", allowedStages.ToArray());
        return scope + """

             AND NOT EXISTS (SELECT 1 FROM recruitment_application_pipeline_instances flow
             JOIN recruitment_application_stage_instances flowStage ON flowStage.Id=flow.CurrentStageInstanceId
             WHERE flow.ApplicationId=a.Id AND flowStage.PipelineStageId>0 AND flowStage.PipelineStageId NOT IN @ScopeStageIds)
            """;
    }

    private static async Task ReadApplicationPageFacetsAsync(MySqlConnection db, string scope, DynamicParameters parameters,
        RecruitmentApplicationsPage result, CancellationToken cancellationToken)
    {
        var groups = (await db.QueryAsync<ApplicationPageFacet>(new CommandDefinition($"""
            SELECT a.CurrentStage,a.SourceType,p.PositionTitle,cl.Name ClientName,COALESCE(u.DisplayName,u.Email,'') RecruiterName,
            COUNT(*) Total,SUM({PageNew}) NewCount,SUM({PageScore} IS NOT NULL) Scored,SUM({PageRejected}) Rejected
            {PageApplicationJoin}{scope}
            GROUP BY a.CurrentStage,a.SourceType,p.PositionTitle,cl.Name,u.DisplayName,u.Email
            """, parameters, cancellationToken: cancellationToken))).ToArray();
        result.Stages = Facets(row => row.CurrentStage);
        result.Counts["all"] = groups.Sum(group => group.Total);
        result.Counts["new"] = groups.Sum(group => group.NewCount);
        result.Counts["scored"] = groups.Sum(group => group.Scored);
        result.Counts["needs-score"] = result.Counts["all"] - result.Counts["scored"];
        result.Counts["rejected"] = groups.Sum(group => group.Rejected);
        foreach (var stage in groups.GroupBy(group => group.CurrentStage, StringComparer.OrdinalIgnoreCase))
            result.Counts[$"stage:{stage.Key}"] = stage.Sum(group => group.Total);
        result.FilterOptions["currentStage"] = result.Stages.ToArray();
        result.FilterOptions["sourceType"] = Facets(row => row.SourceType);
        result.FilterOptions["positionTitle"] = Facets(row => row.PositionTitle);
        result.FilterOptions["clientName"] = Facets(row => row.ClientName);
        result.FilterOptions["recruiterName"] = Facets(row => row.RecruiterName);
        result.FilterOptions["eligibilityStatus"] = ["Eligible", "Needs review", "Not assessed", "Not eligible"];
        return;

        string[] Facets(Func<ApplicationPageFacet, string?> selector) => groups.Select(selector).OfType<string>()
            .Where(value => value.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).Order(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    private static async Task<List<long>> ReadAssessedApplicationIdsAsync(MySqlConnection db, string where, string order,
        DynamicParameters parameters, RecruitmentApplicationsPageQuery query, Dictionary<string, string[]> columnFilters,
        bool sortScore, bool sortEligibility, bool ascending, CancellationToken cancellationToken)
    {
        const int assessmentBatchSize = 100;
        parameters.Add("AssessmentLimit", assessmentBatchSize);
        var matches = new List<(long Id, decimal? Score, string Eligibility)>();
        for (long offset = 0; ; offset += assessmentBatchSize)
        {
            parameters.Add("AssessmentOffset", offset);
            var slice = (await db.QueryAsync<(long Id, decimal? ImportedScore)>(new CommandDefinition(
                $"SELECT a.Id,COALESCE({BulkScoreSql},IF(s.Id IS NULL,{ProfileScoreSql},NULL)) ImportedScore{PageApplicationJoin}{where} ORDER BY {order} LIMIT @AssessmentLimit OFFSET @AssessmentOffset",
                parameters, cancellationToken: cancellationToken))).ToArray();
            if (slice.Length == 0) break;
            var assessments = await ApplicationEligibilityByIdAsync(db, slice.Select(row => row.Id).ToArray());
            cancellationToken.ThrowIfCancellationRequested();
            foreach (var (id, imported) in slice)
            {
                if (!assessments.TryGetValue(id, out var assessment)) continue;
                var (status, label) = assessment.EligibilityStatus switch
                {
                    "Eligible" => ("eligible", "Eligible"),
                    "NeedsReview" => ("review", "Needs review"),
                    "Ineligible" => ("ineligible", "Not eligible"),
                    _ => ("pending", "Not assessed")
                };
                if (!string.IsNullOrEmpty(query.Eligibility) && status != query.Eligibility) continue;
                if (query.QuickFilter is ("review" or "ineligible") && status != query.QuickFilter) continue;
                if (query.QuickFilter == "pipeline" && status != "eligible") continue;
                if (query.ScoreBand is ("below-60" or "60-79" or "80-plus") && status is not ("eligible" or "review") && imported is null) continue;
                if (columnFilters.TryGetValue("eligibilityStatus", out var eligibilityFilters) && !eligibilityFilters.Contains(label)) continue;
                var score = (status is "eligible" or "review" ? assessment.AtsScore : null) ?? imported;
                var scoreLabel = score?.ToString("0.##", CultureInfo.InvariantCulture) ?? label;
                if (columnFilters.TryGetValue("atsScore", out var scoreFilters) && !scoreFilters.Contains(scoreLabel)) continue;
                matches.Add((id, score, label));
            }
            if (slice.Length < assessmentBatchSize) break;
        }

        var ordered = sortScore ? (ascending ? matches.OrderBy(row => row.Score) : matches.OrderByDescending(row => row.Score))
            : sortEligibility ? (ascending ? matches.OrderBy(row => row.Eligibility) : matches.OrderByDescending(row => row.Eligibility))
            : (IEnumerable<(long Id, decimal? Score, string Eligibility)>)matches;
        return ordered.Select(row => row.Id).ToList();
    }

    private static int ClampApplicationPage(int page, long total, int pageSize) =>
        (int)Math.Min(page, total == 0 ? 1 : (total - 1) / pageSize + 1);

    private static decimal? ParseApplicationAmount(string value) =>
        decimal.TryParse(value, NumberStyles.Number, CultureInfo.InvariantCulture, out var amount) ? amount : null;

    private static DateTime? ParseApplicationDate(string value) =>
        DateTime.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var date) ? date : null;

    private static Dictionary<string, string[]> ReadApplicationColumnFilters(string? json)
    {
        if (string.IsNullOrWhiteSpace(json) || json.Length > 12_000) return new(StringComparer.OrdinalIgnoreCase);
        try
        {
            var values = JsonSerializer.Deserialize<Dictionary<string, string[]?>>(json) ?? [];
            return values.Where(pair => pair.Value is { Length: > 0 and <= 100 } && pair.Value.All(value => value is { Length: <= 512 }))
                .GroupBy(pair => pair.Key, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(group => group.Key, group => group.First().Value!, StringComparer.OrdinalIgnoreCase);
        }
        catch (JsonException) { return new(StringComparer.OrdinalIgnoreCase); }
    }

    private sealed record ApplicationPageLocation(int ClientId, long PositionId, string JobLocation);

    private sealed class ApplicationPageFacet
    {
        public string? CurrentStage { get; init; }
        public string? SourceType { get; init; }
        public string? PositionTitle { get; init; }
        public string? ClientName { get; init; }
        public string? RecruiterName { get; init; }
        public long Total { get; init; }
        public long NewCount { get; init; }
        public long Scored { get; init; }
        public long Rejected { get; init; }
    }
}
