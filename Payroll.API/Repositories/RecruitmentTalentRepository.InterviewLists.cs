using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    private const string InterviewScopeJoin = """
         FROM recruitment_interviews i
         LEFT JOIN recruitment_candidate_applications a ON a.Id=i.ApplicationId
        """;
    private const string InterviewPositionJoin = InterviewScopeJoin + " LEFT JOIN recruitment_open_positions p ON p.Id=a.PositionId";
    private const string InterviewCandidateJoin = " LEFT JOIN recruitment_candidates c ON c.Id=a.CandidateId";
    private const string InterviewCandidateName = "COALESCE(NULLIF(TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))),''),NULLIF(i.DirectName,''),i.DirectEmail)";

    // A direct meeting has no application journey. Give each of these its own card.
    private const string InterviewCardKey = "CASE WHEN i.ApplicationId>0 AND i.IsStandalone=FALSE THEN i.ApplicationId ELSE -CAST(i.Id AS SIGNED) END";

    public async Task<RecruitmentInterviewsPage> GetInterviewsPageAsync(AuthUser user, int clientId, int? page, int? pageSize,
        string? search, string? status, CancellationToken cancellationToken, bool groupByApplication = false)
    {
        var result = new RecruitmentInterviewsPage { PageSize = Math.Clamp(pageSize ?? 25, 1, 100), GroupedByApplication = groupByApplication };
        if (!CanReadInterviewClient(user, clientId)) return result;

        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var parameters = new DynamicParameters(new { ClientId = clientId, UserId = user.Id });
        var scope = await InterviewListScopeAsync(db, user, clientId, parameters, cancellationToken);
        var statuses = (await db.QueryAsync<InterviewStatusCount>(new CommandDefinition(
            "SELECT i.Status,COUNT(*) Total" + InterviewScopeJoin + scope + " GROUP BY i.Status ORDER BY i.Status",
            parameters, cancellationToken: cancellationToken))).ToArray();
        result.Statuses = statuses.Where(row => row.Status.Length > 0).Select(row => row.Status).ToArray();

        var filters = scope;
        var selectedStatus = status?.Trim();
        if (!string.IsNullOrEmpty(selectedStatus))
        {
            parameters.Add("InterviewStatus", selectedStatus);
            filters += " AND i.Status=@InterviewStatus";
        }
        var source = InterviewScopeJoin;
        var term = search?.Trim();
        if (!string.IsNullOrEmpty(term))
        {
            parameters.Add("Search", term[..Math.Min(200, term.Length)]);
            source = InterviewPositionJoin + InterviewCandidateJoin;
            filters += $"""
                 AND (LOCATE(LOWER(@Search),LOWER(CONCAT_WS(' ',{InterviewCandidateName},COALESCE(p.PositionTitle,'Unlinked interview'),i.RoundCode,i.Status)))>0
                      OR EXISTS(SELECT 1 FROM recruitment_interview_panel_members pm LEFT JOIN authusers u ON u.Id=pm.PanelUserId
                                WHERE pm.InterviewId=i.Id AND LOCATE(LOWER(@Search),LOWER(COALESCE(NULLIF(u.DisplayName,''),u.Email,'Panel member')))>0))
                """;
        }
        result.Total = groupByApplication
            ? await db.ExecuteScalarAsync<long>(new CommandDefinition($"SELECT COUNT(DISTINCT {InterviewCardKey})" + source + filters, parameters, cancellationToken: cancellationToken))
            : string.IsNullOrEmpty(term)
            ? statuses.Where(row => string.IsNullOrEmpty(selectedStatus) || row.Status.Equals(selectedStatus, StringComparison.OrdinalIgnoreCase)).Sum(row => row.Total)
            : await db.ExecuteScalarAsync<long>(new CommandDefinition("SELECT COUNT(*)" + source + filters, parameters, cancellationToken: cancellationToken));
        if (result.Total == 0) return result;
        var lastPage = (result.Total - 1) / result.PageSize + 1;
        result.Page = (int)Math.Clamp((long)(page ?? 1), 1, lastPage);
        parameters.Add("InterviewLimit", result.PageSize);
        parameters.Add("InterviewOffset", (long)(result.Page - 1) * result.PageSize);
        // Search can match an older round. Page the matching cards first, then fetch
        // all rounds visible to this actor for those cards, with the same scope.
        var idSql = groupByApplication ? $"""
            SELECT i.Id {InterviewScopeJoin}
            JOIN (SELECT {InterviewCardKey} AS CardKey {source}{filters}
                  GROUP BY CardKey ORDER BY MAX(i.ScheduledStart) DESC, MAX(i.Id) DESC
                  LIMIT @InterviewLimit OFFSET @InterviewOffset) cards ON cards.CardKey={InterviewCardKey}
            {scope}
            """ : "SELECT i.Id" + source + filters + " ORDER BY i.ScheduledStart DESC,i.Id DESC LIMIT @InterviewLimit OFFSET @InterviewOffset";
        var ids = (await db.QueryAsync<long>(new CommandDefinition(idSql, parameters, cancellationToken: cancellationToken))).ToArray();
        if (ids.Length == 0) return result;
        result.Rows = (await InterviewRowsAsync(db, user, null, null, IsPanelScoped(user) ? user.Id : null, clientId,
            interviewIds: ids, cancellationToken: cancellationToken)).OrderByDescending(row => row.ScheduledStart).ThenByDescending(row => row.Id).ToArray();
        if (groupByApplication) await LoadInterviewProgressAsync(db, result.Rows, cancellationToken);
        return result;
    }

    private static async Task LoadInterviewProgressAsync(MySqlConnection db, IReadOnlyList<RecruitmentInterview> rows, CancellationToken cancellationToken)
    {
        var ids = rows.Where(r => r.ApplicationId > 0 && !r.IsStandalone).Select(r => r.ApplicationId).Distinct().ToArray();
        if (ids.Length == 0) return;
        var progress = (await db.QueryAsync<(long Id, bool Offered, int Planned)>(new CommandDefinition($"""
            SELECT a.Id, COALESCE(currentStage.StageType IN ('Offer','Joining','Hired','Joined') OR currentStage.StageCode='HIRED',
                       a.CurrentStage LIKE 'Offer%' OR a.CurrentStage IN ('Joining','Joined','Hired'), FALSE),
                   COALESCE((SELECT SUM(JSON_LENGTH(JSON_EXTRACT(plan.SettingsJson,'$.Rounds')))
                     FROM recruitment_pipeline_stages stage
                     JOIN modulesettings plan ON plan.client_id=a.ClientId AND plan.IsEnabled=TRUE
                       AND plan.ModuleCode={RecruitmentInterviewRounds.SettingsKeySql("a", "stage")}
                     WHERE stage.PipelineVersionId=flow.PipelineVersionId AND stage.IsActive=TRUE AND stage.StageType='Interview'
                       AND JSON_TYPE(JSON_EXTRACT(plan.SettingsJson,'$.Rounds'))='ARRAY'),0)
            FROM recruitment_candidate_applications a
            LEFT JOIN recruitment_application_pipeline_instances flow ON flow.ApplicationId=a.Id
            LEFT JOIN recruitment_application_stage_instances visit ON visit.Id=flow.CurrentStageInstanceId
            LEFT JOIN recruitment_pipeline_stages currentStage ON currentStage.Id=visit.PipelineStageId
            WHERE a.Id IN @Ids
            """, new { Ids = ids }, cancellationToken: cancellationToken))).ToDictionary(item => item.Id);
        foreach (var row in rows)
        {
            if (row.IsStandalone || !progress.TryGetValue(row.ApplicationId, out var item)) continue;
            row.PlannedRoundCount = item.Planned;
            row.ReachedOffer = item.Offered;
        }
    }

    public async Task<RecruitmentInterviewSummary> GetInterviewSummaryAsync(AuthUser user, int clientId, CancellationToken cancellationToken)
    {
        if (!CanReadInterviewClient(user, clientId)) return new(0, []);
        var now = DateTime.UtcNow;
        var zone = TimeZoneInfo.FindSystemTimeZoneById(OperatingSystem.IsWindows() ? "India Standard Time" : "Asia/Kolkata");
        var today = TimeZoneInfo.ConvertTimeFromUtc(now, zone).Date;
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var parameters = new DynamicParameters(new { ClientId = clientId, UserId = user.Id,
            DayStart = TimeZoneInfo.ConvertTimeToUtc(today, zone), DayEnd = TimeZoneInfo.ConvertTimeToUtc(today.AddDays(1), zone), UpcomingStart = now.AddHours(-1) });
        var scope = await InterviewListScopeAsync(db, user, clientId, parameters, cancellationToken);
        using var results = await db.QueryMultipleAsync(new CommandDefinition($"""
            SELECT COUNT(*) {InterviewScopeJoin}{scope} AND i.ScheduledStart>=@DayStart AND i.ScheduledStart<@DayEnd
              AND i.Status NOT IN ('Cancelled','No Show');
            SELECT i.Id,{InterviewCandidateName} CandidateName,i.RoundCode,i.ScheduledStart
              {InterviewScopeJoin}{InterviewCandidateJoin}{scope} AND i.ScheduledStart>=@UpcomingStart
              AND i.Status IN ('Scheduled','Rescheduled') ORDER BY i.ScheduledStart,i.Id LIMIT 5;
            """, parameters, cancellationToken: cancellationToken));
        return new(await results.ReadSingleAsync<long>(), (await results.ReadAsync<RecruitmentUpcomingInterview>()).ToArray());
    }

    private static bool CanReadInterviewClient(AuthUser user, int clientId) =>
        user.Id > 0 && user.IsActive && !user.MustChangePassword && AllowsListClient(user, clientId);

    private static async Task<string> InterviewListScopeAsync(MySqlConnection db, AuthUser user, int clientId,
        DynamicParameters parameters, CancellationToken cancellationToken)
    {
        const string panel = "EXISTS (SELECT 1 FROM recruitment_interview_panel_members pm WHERE pm.InterviewId=i.Id AND pm.PanelUserId=@UserId)";
        var scope = " WHERE i.Mode<>'TestMeeting' AND (a.ClientId=@ClientId OR (i.ApplicationId=0 AND i.DirectClientId=@ClientId))";
        if (!RecruitmentPermissions.IsAdmin(user))
            scope += $" AND (i.ApplicationId>0 OR i.CreatedByUserId=@UserId OR i.DecisionApproverUserId=@UserId OR {panel})";
        if (IsPanelScoped(user))
            scope += $" AND (i.DecisionApproverUserId=@UserId OR {panel})";

        if (RecruitmentAccessScope.IsRestricted(user))
        {
            var positions = await db.QueryAsync<InterviewScopePosition>(new CommandDefinition(
                "SELECT DISTINCT a.PositionId,p.JobLocation" + InterviewPositionJoin + scope + " AND i.ApplicationId>0",
                parameters, cancellationToken: cancellationToken));
            var allowed = await RecruitmentAccessScope.FilterAsync(db, user, positions, _ => clientId, row => row.JobLocation);
            parameters.Add("InterviewPositionIds", allowed.Select(row => row.PositionId).ToArray());
            scope += " AND (i.ApplicationId=0 OR a.PositionId IN @InterviewPositionIds)";
        }

        if (RecruitmentPipelineStageAccess.IsAdministrator(user) || !await RecruitmentPipelineStageAccess.HasPoliciesAsync(db)) return scope;
        var stageIds = await db.QueryAsync<long>(new CommandDefinition("SELECT DISTINCT flowStage.PipelineStageId" + InterviewScopeJoin + """
             JOIN recruitment_application_pipeline_instances flow ON flow.ApplicationId=a.Id
             JOIN recruitment_application_stage_instances flowStage ON flowStage.Id=flow.CurrentStageInstanceId
            """ + scope + " AND flowStage.PipelineStageId>0", parameters, cancellationToken: cancellationToken));
        var allowedStages = await RecruitmentPipelineStageAccess.AllowedStageIdsAsync(db, stageIds, user);
        parameters.Add("InterviewStageIds", allowedStages.ToArray());
        return scope + """
             AND NOT EXISTS (SELECT 1 FROM recruitment_application_pipeline_instances flow
             JOIN recruitment_application_stage_instances flowStage ON flowStage.Id=flow.CurrentStageInstanceId
             WHERE flow.ApplicationId=a.Id AND flowStage.PipelineStageId>0 AND flowStage.PipelineStageId NOT IN @InterviewStageIds)
            """;
    }

    private sealed class InterviewScopePosition { public long PositionId { get; init; } public string? JobLocation { get; init; } }
    private sealed class InterviewStatusCount { public string Status { get; init; } = ""; public long Total { get; init; } }
}
