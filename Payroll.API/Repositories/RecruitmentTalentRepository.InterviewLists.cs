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
        string? search, string? status, CancellationToken cancellationToken, bool groupByApplication = false, string? review = null)
    {
        var result = new RecruitmentInterviewsPage { PageSize = Math.Clamp(pageSize ?? 25, 1, 100), GroupedByApplication = groupByApplication,
            ReviewFilter = review?.Trim() ?? "" };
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
        // A filter can match an earlier round. Apply it before counting and paging, then
        // return every permitted round on that card, just as for status or panel searches.
        Dictionary<long, InterviewReviewCounts>? reviews = null;
        if (result.ReviewFilter.Length > 0)
        {
            reviews = await InterviewReviewCountsAsync(db, user, parameters, scope, cancellationToken);
            var matches = reviews.Values.Where(counts => MatchesReview(counts, result.ReviewFilter)).Select(c => c.InterviewId).ToArray();
            if (matches.Length == 0) return result;
            parameters.Add("MatchingReviews", matches);
            filters += " AND i.Id IN @MatchingReviews";
        }
        result.Total = groupByApplication
            ? await db.ExecuteScalarAsync<long>(new CommandDefinition($"SELECT COUNT(DISTINCT {InterviewCardKey})" + source + filters, parameters, cancellationToken: cancellationToken))
            : string.IsNullOrEmpty(term) && reviews is null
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
        if (groupByApplication || reviews != null)
        {
            var rooms = result.Rows.Where(row => row.Mode == "Virtual" && row.LocationOrLink == InternalInterviewPolicy.InternalDestination
                && row.ApplicationId > 0 && row.RoomClosed).ToArray();
            if (rooms.Length > 0)
            {
                parameters.Add("ReviewRooms", rooms.Select(row => row.Id).ToArray());
                reviews ??= await InterviewReviewCountsAsync(db, user, parameters, scope + " AND i.Id IN @ReviewRooms", cancellationToken);
                foreach (var room in rooms) room.AnswerReview = reviews.GetValueOrDefault(room.Id);
            }
        }
        return result;
    }

    internal static bool MatchesReview(InterviewReviewCounts counts, string filter) => filter switch
    {
        "verify" => counts.Verify > 0,
        "cited" => counts.Cited > 0,
        "pending" => counts.Pending > 0,
        "manual" => counts.Manual > 0,
        _ => false
    };

    private static async Task<Dictionary<long, InterviewReviewCounts>> InterviewReviewCountsAsync(MySqlConnection db,
        AuthUser user, DynamicParameters parameters, string scope, CancellationToken ct)
    {
        // A decision approver may see a scheduling card without access to the room report.
        if (!InternalInterviewPolicy.CanManage(user) && !InternalInterviewPolicy.IsSuperAdmin(user))
        {
            if (!InternalInterviewPolicy.Has(user, "recruitment.interview.panel")) return [];
            scope += " AND EXISTS(SELECT 1 FROM recruitment_interview_panel_members m WHERE m.InterviewId=i.Id AND m.PanelUserId=@UserId)";
        }
        if (!await db.ExecuteScalarAsync<bool>(new CommandDefinition("""
            SELECT COUNT(*)=2 FROM information_schema.tables WHERE table_schema=DATABASE()
            AND table_name IN ('recruitment_internal_interview_sessions','recruitment_internal_interview_events')
            """, cancellationToken: ct))) return [];
        parameters.Add("RoomDestination", InternalInterviewPolicy.InternalDestination);
        // The worker validates the exact criterion against the immutable question snapshot
        // before storing a draft. Count answers once, even with two notes or multiple retries.
        // No transcript, observation, browser event or question bank text leaves this query.
        var counts = await db.QueryAsync<InterviewReviewCounts>(new CommandDefinition($"""
            SELECT i.Id InterviewId, COUNT(DISTINCT ans.Id) Answered,
                COUNT(DISTINCT IF(n.Category IN ('mcqCorrect','mcqIncorrect'),ans.Id,NULL)) McqGraded,
                COUNT(DISTINCT IF(n.Category='mcqCorrect',ans.Id,NULL)) McqCorrect,
                COUNT(DISTINCT IF(n.Category='skillEvidence' AND LENGTH(TRIM(n.Criterion))>0,ans.Id,NULL)) Cited,
                COUNT(DISTINCT IF(n.Category IN ('needsHumanReview','inconsistency'),ans.Id,NULL)) Verify,
                COUNT(DISTINCT IF(r.Id IS NULL AND f.Id IS NULL,ans.Id,NULL)) Pending,
                COUNT(DISTINCT IF(r.Id IS NOT NULL OR f.Id IS NOT NULL,ans.Id,NULL))
                    - COUNT(DISTINCT IF(n.Category IS NOT NULL,ans.Id,NULL)) AS `Manual`
            {InterviewScopeJoin}
            JOIN recruitment_internal_interview_sessions s ON s.InterviewId=i.Id AND s.Status='Completed'
                AND s.TranscriptionConsent=TRUE AND s.MediaState<>'Purged' AND s.RetainUntilUtc>UTC_TIMESTAMP(6)
            JOIN recruitment_internal_interview_events ans ON ans.InterviewId=i.Id AND ans.Kind='answer' AND ans.Actor='candidate'
            JOIN recruitment_internal_interview_events q ON q.Id=ans.QuestionEventId AND q.InterviewId=i.Id AND q.Kind='question'
            LEFT JOIN recruitment_internal_interview_events r ON r.InterviewId=i.Id AND r.EventKey=CONCAT('review:',ans.Id)
                AND r.Kind='ai-review' AND r.Actor='ai-assistant' AND r.QuestionEventId=q.Id
            LEFT JOIN recruitment_internal_interview_events regraded ON regraded.InterviewId=i.Id
                AND regraded.EventKey=CONCAT('review:',ans.Id,':grade') AND regraded.Id>r.Id
                AND regraded.Kind='ai-review' AND regraded.Actor='ai-assistant' AND regraded.Source='frevopilot'
                AND r.Source='frevopilot' AND regraded.QuestionEventId=q.Id AND q.QuestionEventId IS NULL
            LEFT JOIN recruitment_internal_interview_events f ON r.Id IS NULL AND f.InterviewId=i.Id
                AND f.Kind='ai-error' AND f.EventKey LIKE CONCAT('review:',ans.Id,':failed:%')
            LEFT JOIN JSON_TABLE(IF(JSON_VALID(COALESCE(regraded.Text,r.Text)),COALESCE(regraded.Text,r.Text),'[]'),'$[*]' COLUMNS(
                QuestionId BIGINT PATH '$.questionEventId', AnswerId BIGINT PATH '$.answerEventId',
                Category VARCHAR(32) PATH '$.kind', Criterion VARCHAR(240) PATH '$.criterionQuote',
                Excerpt VARCHAR(600) PATH '$.evidenceQuote')) n
                ON n.QuestionId=q.Id AND n.AnswerId=ans.Id AND LENGTH(TRIM(n.Excerpt))>0
                    AND LOCATE(CAST(n.Excerpt AS BINARY),CAST(ans.Text AS BINARY))>0
                    AND (n.Category IN ('skillEvidence','needsHumanReview','inconsistency','answerSummary')
                        OR (r.Source='answer-key' AND n.Category IN ('mcqCorrect','mcqIncorrect')
                            AND CAST(n.Excerpt AS BINARY)=CAST(ans.Text AS BINARY)))
            {scope} AND i.ApplicationId>0 AND i.Mode='Virtual' AND i.LocationOrLink=@RoomDestination
            GROUP BY i.Id
            """, parameters, cancellationToken: ct));
        return counts.ToDictionary(c => c.InterviewId);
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
