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
        """;
    private const string PageCandidateName = "TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,'')))";
    private const string PageScore = "COALESCE(s.OverrideScore,s.TotalScore)";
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
            case "pipeline":
                filters.Add($"{PageScore} >= COALESCE(NULLIF(s.ShortlistThreshold,0),60)");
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
        if (ids.Length == 0) return result;

        var rows = (await ApplicationsAsync(db, user, clientId: clientId, pageIds: ids, cancellationToken: cancellationToken))
            .ToDictionary(row => row.Id);
        result.Rows = ids.Where(rows.ContainsKey).Select(id => rows[id]).ToArray();
        return result;

        void Add(string clause, string parameter, object? value)
        {
            filters.Add(clause);
            parameters.Add(parameter, value);
        }
    }

    private static async Task<string> ApplicationsPageScopeAsync(MySqlConnection db, AuthUser user, DynamicParameters parameters,
        CancellationToken cancellationToken)
    {
        var scope = " WHERE a.ApplicationType='Application' AND a.ClientId>0 AND (@ClientId IS NULL OR a.ClientId=@ClientId)";
        if (SelectedClientAccess.IsSelected(user)) scope += " AND a.ClientId IN @AssignedClientIds";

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
            var ids = (await db.QueryAsync<long>(new CommandDefinition(
                $"SELECT a.Id{PageApplicationJoin}{where} ORDER BY {order} LIMIT @AssessmentLimit OFFSET @AssessmentOffset",
                parameters, cancellationToken: cancellationToken))).ToArray();
            if (ids.Length == 0) break;
            var assessments = await ApplicationEligibilityByIdAsync(db, ids);
            cancellationToken.ThrowIfCancellationRequested();
            foreach (var id in ids)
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
                if (query.ScoreBand is ("below-60" or "60-79" or "80-plus") && status is not ("eligible" or "review")) continue;
                if (columnFilters.TryGetValue("eligibilityStatus", out var eligibilityFilters) && !eligibilityFilters.Contains(label)) continue;
                var score = status is "eligible" or "review" ? assessment.AtsScore : null;
                var scoreLabel = status is "eligible" or "review" ? score?.ToString("0.##", CultureInfo.InvariantCulture) ?? "" : label;
                if (columnFilters.TryGetValue("atsScore", out var scoreFilters) && !scoreFilters.Contains(scoreLabel)) continue;
                matches.Add((id, score, label));
            }
            if (ids.Length < assessmentBatchSize) break;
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
