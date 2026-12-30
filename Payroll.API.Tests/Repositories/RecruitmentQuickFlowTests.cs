using Dapper;
using Microsoft.Extensions.Configuration;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentQuickFlowTests
{
    [Theory]
    [InlineData("Live", "Ready", 0, "Live", false)]
    [InlineData("Waiting", "Ready", 0, "Waiting", false)]
    [InlineData("Live", "Closing", 0, null, true)]
    [InlineData("Completed", "Ready", 0, null, true)]
    [InlineData("Live", "Ready", -30, null, false)]
    public void Room_status_belongs_only_to_the_current_session(string status, string mediaState, int offset, string? expected, bool closed)
    {
        var now = DateTime.UtcNow;
        var room = new RecruitmentInterview { RoomEndsAtUtc = now.AddMinutes(30) };
        var session = new InternalInterviewSession { Status = status, MediaState = mediaState, ScheduledEndUtc = now.AddMinutes(30 + offset) };
        RecruitmentTalentRepository.ApplyRoomStatus(room, session, now);
        Assert.Equal(expected, room.RoomStatus);
        Assert.Equal(closed, room.RoomClosed);
    }

    private static RecruitmentCandidate SavedProfile() => new()
    {
        Id = 19, ClientId = 4, CandidateCode = "C19", FirstName = "Test", LastName = "Person",
        Email = "Test@example.org", Phone = "+91 98765 43210"
    };

    [Theory]
    [InlineData("test@example.org", "09876543210", true, true)]
    [InlineData("TEST@example.org ", "9876543211", true, false)]
    [InlineData("new@example.org", "9876543210", false, true)]
    [InlineData("test@example.org", "", true, false)]
    [InlineData("test@example.org", "449876543210", true, false)]
    public void Profile_review_compares_normalized_contacts_without_changing_the_saved_values(string email, string phone, bool emailMatches, bool phoneMatches)
    {
        var saved = SavedProfile();
        var review = RecruitmentTalentRepository.ReviewQuickMatch(saved, new(4, 23, email, phone), false, "Open");
        Assert.Empty(review.BlockedReason);
        Assert.Equal(emailMatches, review.Profile!.EmailMatches);
        Assert.Equal(phoneMatches, review.Profile.PhoneMatches);
        Assert.Equal("Test Person", review.Profile.Name);
        Assert.Equal("+91 98765 43210", review.Profile.Phone);
        Assert.Equal("Test@example.org", saved.Email);
    }

    [Fact]
    public void Another_job_can_use_the_same_profile_but_duplicate_closed_and_restricted_applications_are_blocked()
    {
        var saved = SavedProfile();
        var lookup = new QuickCandidateLookup(4, 22, saved.Email, "9876543211");
        Assert.Contains("already applied", RecruitmentTalentRepository.ReviewQuickMatch(saved, lookup, true, "Open").BlockedReason);
        var next = lookup with { PositionId = 23 };
        Assert.Empty(RecruitmentTalentRepository.ReviewQuickMatch(saved, next, false, "Open").BlockedReason);
        foreach (var status in new[] { "Closed", "Cancelled", "Filled" })
            Assert.NotEmpty(RecruitmentTalentRepository.ReviewQuickMatch(saved, next, false, status).BlockedReason);
        saved.ProfileStatus = "Inactive";
        Assert.Contains("Inactive", RecruitmentTalentRepository.ReviewQuickMatch(saved, next, false, "Open").BlockedReason);
        saved.ProfileStatus = "Active";
        saved.ConsentStatus = "Revoked";
        Assert.Contains("revoked", RecruitmentTalentRepository.ReviewQuickMatch(saved, next, false, "Open").BlockedReason);
        saved.ConsentStatus = "Granted";
        saved.RetentionUntil = DateTime.UtcNow.AddDays(-1);
        Assert.Contains("expired", RecruitmentTalentRepository.ReviewQuickMatch(saved, next, false, "Open").BlockedReason);
    }

    [Fact]
    public void Confirmation_requires_the_same_single_profile_client_and_saved_contacts()
    {
        var saved = SavedProfile();
        var confirmation = new QuickProfileConfirmation(4, saved.Email, "9876543211", "Test Person", saved.Email, saved.Phone);
        Assert.True(RecruitmentTalentRepository.StillMatchesConfirmation([saved], 19, confirmation));
        Assert.False(RecruitmentTalentRepository.StillMatchesConfirmation([], 19, confirmation));
        Assert.False(RecruitmentTalentRepository.StillMatchesConfirmation([saved, new()], 19, confirmation));
        Assert.False(RecruitmentTalentRepository.StillMatchesConfirmation([saved], 20, confirmation));
        Assert.False(RecruitmentTalentRepository.StillMatchesConfirmation([saved], 19, confirmation with { ClientId = 9 }));
        saved.Phone = "9123456789";
        Assert.False(RecruitmentTalentRepository.StillMatchesConfirmation([saved], 19, confirmation));
    }

    [Theory]
    [InlineData("test@example.org", "9876543210", true)]
    [InlineData("test@example.org", "", true)]
    [InlineData("", "9876543210", true)]
    [InlineData("", "449876543210", false)]
    [InlineData("other@example.org", "9876543210", false)]
    [InlineData("test@example.org", "1111111111", false)]
    [InlineData("", "", false)]
    public void Reuse_requires_consistent_contacts(string email, string phone, bool expected)
    {
        var person = new RecruitmentCandidate { Email = "TEST@Example.org", Phone = "+91 98765 43210", ProfileStatus = "Active" };
        Assert.Equal(expected, RecruitmentTalentRepository.MatchesQuickIdentity(person, email, phone));
        person.ProfileStatus = "Archived";
        Assert.False(RecruitmentTalentRepository.MatchesQuickIdentity(person, email, phone));
    }

    [Theory]
    [InlineData("Screening", true)]
    [InlineData("Interview", true)]
    [InlineData("Offer", false)]
    [InlineData("Completed", false)]
    [InlineData("Joining", false)]
    public void Only_manual_screening_moves_have_advisory_ats(string target, bool allowed)
    {
        Assert.Equal(allowed, RecruitmentQuickPipelinePolicy.ManualReview(true, target));
        Assert.False(RecruitmentQuickPipelinePolicy.ManualReview(false, target));
    }

    [Theory]
    [InlineData("Scheduled", "Pending", true, true)]
    [InlineData("Rescheduled", "Pending", true, true)]
    [InlineData("Scheduled", "Pending", false, false)]
    [InlineData("Completed", "Rejected", true, true)]
    [InlineData("Completed", "Rejected", false, true)]
    [InlineData("Completed", "Selected", true, false)]
    [InlineData("Completed", "On Hold", true, false)]
    public void Panel_feedback_waits_for_a_decision_and_final_rejection_blocks_the_next_round(
        string status, string result, bool feedback, bool blocked)
    {
        var item = new RecruitmentInterview { Id = 22, Status = status, Result = result, RoomClosed = true, HasPanelFeedback = feedback };
        var context = new RecruitmentInterviewSchedulingContext();
        RecruitmentTalentRepository.FillQuickSchedule(context, [
            new() { Id = 10, Status = "Completed", Result = "Selected" },
            item, new() { Id = 23, Status = "Cancelled" }
        ]);
        Assert.Equal(blocked, context.SchedulingMessage.Length > 0);
        Assert.Equal(blocked, RecruitmentTalentRepository.RoundBlock(item).Length > 0);
    }

    [Fact]
    public void Review_filter_counts_answers_and_allows_overlapping_evidence_and_checks()
    {
        var counts = new InterviewReviewCounts { Answered = 3, Cited = 2, Verify = 2, Manual = 1 };
        Assert.True(RecruitmentTalentRepository.MatchesReview(counts, "cited"));
        Assert.True(RecruitmentTalentRepository.MatchesReview(counts, "verify"));
        Assert.True(RecruitmentTalentRepository.MatchesReview(counts, "manual"));
        Assert.False(RecruitmentTalentRepository.MatchesReview(counts, "pending"));
        Assert.False(RecruitmentTalentRepository.MatchesReview(counts, "unknown"));
    }

    [LocalInterviewDatabaseFact]
    public async Task Interview_cards_page_by_application_and_keep_only_visible_rounds()
    {
        var config = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("HRMS_INTERNAL_INTERVIEW_TEST_CONNECTION")!);
        Assert.Contains(config.Server, new[] { "localhost", "127.0.0.1", "::1" });
        config.Database = "";
        await using var db = new MySqlConnection(config.ConnectionString);
        await db.OpenAsync();
        config.Database = "hrms_interview_cards_" + Guid.NewGuid().ToString("N");
        await db.ExecuteAsync("CREATE DATABASE " + config.Database + " CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
        try
        {
            await db.ChangeDatabaseAsync(config.Database);
            await db.ExecuteAsync("""
                CREATE TABLE recruitment_candidate_applications (Id BIGINT, CandidateId BIGINT, PositionId BIGINT, ClientId INT, CurrentStage VARCHAR(30), CurrentPipelineStageInstanceId BIGINT);
                CREATE TABLE recruitment_application_pipeline_instances (Id BIGINT, ApplicationId BIGINT, PipelineVersionId BIGINT, CurrentStageInstanceId BIGINT);
                CREATE TABLE recruitment_application_stage_instances (Id BIGINT, PipelineStageId BIGINT);
                CREATE TABLE recruitment_pipeline_stages (Id BIGINT, StageCode VARCHAR(40), StageName VARCHAR(40), StageType VARCHAR(40), PipelineVersionId BIGINT, IsActive BOOLEAN);
                CREATE TABLE recruitment_interviews (Id BIGINT, ApplicationId BIGINT, PipelineStageInstanceId BIGINT, Mode VARCHAR(30), Status VARCHAR(30), Result VARCHAR(30), RoundCode VARCHAR(30),
                    ScheduledStart DATETIME, IsStandalone BOOLEAN DEFAULT FALSE, DecisionApproverUserId INT, CreatedByUserId INT DEFAULT 1, RoundConfigurationId BIGINT, DirectName VARCHAR(40), DirectEmail VARCHAR(40), DirectClientId INT);
                CREATE TABLE modulesettings (client_id INT, ModuleCode VARCHAR(120), IsEnabled BOOLEAN, SettingsJson JSON);
                CREATE TABLE recruitment_interview_stage_configurations (Id BIGINT, DefaultDurationMinutes INT, MinimumPanelCount INT, MinimumPassingScore INT,
                    FeedbackRequired BOOLEAN, ScoreInputMode VARCHAR(30), PanelAggregationMethod VARCHAR(30), CalendarEnabled BOOLEAN, AllowReschedule BOOLEAN);
                CREATE TABLE recruitment_candidates (Id BIGINT, FirstName VARCHAR(50), LastName VARCHAR(50), Email VARCHAR(50));
                CREATE TABLE recruitment_open_positions (Id BIGINT, JobLocation VARCHAR(40), PositionTitle VARCHAR(50));
                CREATE TABLE recruitment_interview_panel_members (Id BIGINT, InterviewId BIGINT, PanelUserId INT);
                CREATE TABLE recruitment_interview_feedback (InterviewId BIGINT, PanelUserId INT);
                CREATE TABLE authusers (Id INT, DisplayName VARCHAR(50), Email VARCHAR(50));
                INSERT INTO recruitment_candidate_applications VALUES (1,99,11,4,'Interview',71),(2,99,12,4,'Proposed',72),(3,100,13,9,'Interview',73);
                INSERT INTO recruitment_application_pipeline_instances VALUES(91,1,1,71),(92,2,1,72);
                INSERT INTO recruitment_application_stage_instances VALUES(71,1),(72,2);
                INSERT INTO recruitment_pipeline_stages VALUES(1,'ROUND','Review','Interview',1,1),(2,'OFFER','Proposed','Offer',1,1);
                INSERT INTO modulesettings VALUES (4,@Key,TRUE,'{"Rounds":[{"Name":"First"},{"Name":"Second"},{"Name":"Last"}]}');
                INSERT INTO recruitment_interviews (Id,ApplicationId,PipelineStageInstanceId,Mode,Status,Result,RoundCode,ScheduledStart) VALUES
                    (1,1,71,'Phone','Completed','Selected','First','2026-01-01'),(2,2,72,'Phone','Completed','Selected','Other','2026-01-02'),
                    (3,1,71,'Phone','Scheduled','Pending','Second','2026-01-03'),(4,3,73,'Phone','Scheduled','Pending','First','2026-01-04'),
                    (5,1,71,'TestMeeting','Scheduled','Pending','Hidden','2026-01-05');
                INSERT INTO recruitment_interview_panel_members VALUES(11,1,7),(12,3,8);
                INSERT INTO authusers VALUES (7,'Old panel',''),(8,'New panel','');
                """, new { Key = RecruitmentInterviewRounds.Key(4, 11, "ROUND") });
            var settings = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:Default"] = config.ConnectionString }).Build();
            var repo = new RecruitmentTalentRepository(settings, null!, null!, null!, null!, null!, null!, null!, null!, null!, null!, null!);
            var hr = new AuthUser { Id = 1, ClientId = 4, IsActive = true, Permissions = ["recruitment.interview.schedule"] };
            var first = await repo.GetInterviewsPageAsync(hr, 4, 1, 1, null, null, default, true);
            Assert.Equal(2, first.Total);
            Assert.Equal(new long[] { 3, 1 }, first.Rows.Select(r => r.Id));
            Assert.All(first.Rows, r => { Assert.Equal(3, r.PlannedRoundCount); Assert.False(r.ReachedOffer); });
            var second = await repo.GetInterviewsPageAsync(hr, 4, 2, 1, null, null, default, true);
            Assert.True(Assert.Single(second.Rows).ReachedOffer);
            var match = await repo.GetInterviewsPageAsync(hr, 4, 1, 1, "Old panel", "Completed", default, true);
            Assert.Equal(1, match.Total);
            Assert.Equal(2, match.Rows.Count);
            var panel = new AuthUser { Id = 7, IsActive = true, ClientId = 4, Permissions = ["recruitment.interview.panel"] };
            Assert.Equal(1, Assert.Single((await repo.GetInterviewsPageAsync(panel, 4, 1, 5, null, null, default, true)).Rows).Id);
            Assert.Equal(3, (await repo.GetInterviewsPageAsync(hr, 4, 1, 1, null, null, default)).Total);
            await db.ExecuteAsync("""
                INSERT INTO recruitment_interviews (Id,ApplicationId,Mode,Status,IsStandalone,DirectClientId,ScheduledStart) VALUES
                (6,0,'Phone','Scheduled',TRUE,4,'2026-01-06'),(7,0,'Phone','Scheduled',TRUE,4,'2026-01-07')
                """);
            Assert.Equal(4, (await repo.GetInterviewsPageAsync(hr, 4, 1, 5, null, null, default, true)).Total);

            await db.ExecuteAsync("""
                ALTER TABLE recruitment_interviews ADD COLUMN LocationOrLink VARCHAR(100);
                UPDATE recruitment_interviews SET Mode='Virtual',LocationOrLink=@Destination WHERE Id IN (1,2);
                CREATE TABLE recruitment_internal_interview_sessions (InterviewId BIGINT, Status VARCHAR(32), TranscriptionConsent BOOLEAN,
                    RetainUntilUtc DATETIME(6), MediaState VARCHAR(24));
                CREATE TABLE recruitment_internal_interview_events (Id BIGINT PRIMARY KEY, InterviewId BIGINT, EventKey VARCHAR(64),
                    Kind VARCHAR(40), Actor VARCHAR(64), QuestionEventId BIGINT, Text MEDIUMTEXT, Source VARCHAR(32) NOT NULL DEFAULT 'interview');
                INSERT INTO recruitment_internal_interview_sessions VALUES
                    (1,'Completed',TRUE,UTC_TIMESTAMP()+INTERVAL 1 DAY,'Closed'),
                    (2,'Completed',FALSE,UTC_TIMESTAMP()+INTERVAL 1 DAY,'Closed');
                INSERT INTO recruitment_internal_interview_events (Id,InterviewId,EventKey,Kind,Actor,QuestionEventId,Text) VALUES
                    (11,1,'q1','question','ai-assistant',NULL,'Describe a renewal campaign.'),
                    (12,1,'a1','answer','candidate',11,'I measured renewals weekly.'),
                    (13,1,'review:12:failed:0','ai-error','ai-assistant',11,'Recovered'),
                    (14,1,'review:12','ai-review','ai-assistant',11,
                        '[{"answerEventId":12,"questionEventId":11,"kind":"skillEvidence","evidenceQuote":"measured renewals","criterionQuote":"renewals"},
                          {"answerEventId":12,"questionEventId":11,"kind":"needsHumanReview","evidenceQuote":"weekly"}]'),
                    (15,1,'q2','question','panel:7',NULL,'When did it start?'),
                    (16,1,'a2','answer','candidate',15,'Last month.'),
                    (17,1,'q3','question','panel:7',NULL,'Is there a baseline?'),
                    (18,1,'a3','answer','candidate',17,'None.'),
                    (19,1,'review:18','ai-review','ai-assistant',17,
                        '[{"answerEventId":18,"questionEventId":17,"kind":"skillEvidence","evidenceQuote":"invented","criterionQuote":"baseline"}]'),
                    (20,1,'other','blur','candidate',NULL,''),
                    (21,2,'q','question','panel:8',NULL,'Example?'),(22,2,'a','answer','candidate',21,'Private');
                """, new { Destination = InternalInterviewPolicy.InternalDestination });
            var review = await repo.GetInterviewsPageAsync(hr, 4, 1, 1, null, null, default, true, "verify");
            Assert.Equal(1, review.Total);
            Assert.Equal(new long[] { 3, 1 }, review.Rows.Select(r => r.Id));
            var count = Assert.IsType<InterviewReviewCounts>(review.Rows.Single(row => row.Id == 1).AnswerReview);
            Assert.Equal((3, 1, 1, 1, 1), (count.Answered, count.Cited, count.Verify, count.Pending, count.Manual));
            Assert.Equal(1, (await repo.GetInterviewsPageAsync(hr, 4, 1, 1, null, null, default, true, "manual")).Total);
            Assert.Equal(1, (await repo.GetInterviewsPageAsync(hr, 4, 1, 1, null, null, default, true, "pending")).Total);
            Assert.Equal(1, (await repo.GetInterviewsPageAsync(panel, 4, 1, 1, null, null, default, true, "cited")).Total);
            await db.ExecuteAsync("UPDATE recruitment_interviews SET DecisionApproverUserId=8 WHERE Id=1");
            var other = new AuthUser { Id = 8, IsActive = true, ClientId = 4, Permissions = ["recruitment.interview.panel"] };
            Assert.Empty((await repo.GetInterviewsPageAsync(other, 4, 1, 5, null, null, default, true, "cited")).Rows);
            await db.ExecuteAsync("UPDATE recruitment_internal_interview_sessions SET MediaState='Purged' WHERE InterviewId=1");
            Assert.Empty((await repo.GetInterviewsPageAsync(hr, 4, 1, 5, null, null, default, true, "verify")).Rows);
        }
        finally { await db.ExecuteAsync("DROP DATABASE " + config.Database); }
    }

    [LocalInterviewDatabaseFact]
    public async Task Offer_requires_the_latest_passing_decision_for_this_application_and_stage()
    {
        var config = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("HRMS_INTERNAL_INTERVIEW_TEST_CONNECTION")!);
        Assert.Contains(config.Server, new[] { "localhost", "127.0.0.1", "::1" });
        config.Database = "";
        await using var db = new MySqlConnection(config.ConnectionString);
        await db.OpenAsync();
        var name = "hrms_round_decision_test_" + Guid.NewGuid().ToString("N");
        await db.ExecuteAsync("CREATE DATABASE " + name + " CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
        try
        {
            await db.ChangeDatabaseAsync(name);
            await db.ExecuteAsync("""
                CREATE TABLE recruitment_candidate_applications (Id BIGINT, CandidateId BIGINT, PositionId BIGINT, ClientId INT);
                CREATE TABLE recruitment_application_pipeline_instances (Id BIGINT, ApplicationId BIGINT, PipelineVersionId BIGINT, CurrentStageInstanceId BIGINT);
                CREATE TABLE recruitment_application_stage_instances (Id BIGINT, ApplicationPipelineInstanceId BIGINT, Status VARCHAR(20), PipelineStageId BIGINT);
                CREATE TABLE recruitment_pipeline_stages (Id BIGINT, StageCode VARCHAR(40), StageType VARCHAR(40), PipelineVersionId BIGINT, CardScope VARCHAR(20), IsActive BOOLEAN);
                CREATE TABLE recruitment_pipeline_transitions (Id BIGINT, FromStageId BIGINT, ToStageId BIGINT, PipelineVersionId BIGINT, IsActive BOOLEAN);
                CREATE TABLE recruitment_interviews (Id BIGINT, ApplicationId BIGINT, PipelineStageInstanceId BIGINT, Mode VARCHAR(30), Status VARCHAR(30), Result VARCHAR(30), RoundCode VARCHAR(30));
                CREATE TABLE modulesettings (client_id INT, ModuleCode VARCHAR(120), IsEnabled BOOLEAN, SettingsJson JSON);
                INSERT INTO recruitment_candidate_applications VALUES (1,99,11,4),(2,99,12,4);
                INSERT INTO recruitment_application_pipeline_instances VALUES(91,1,1,71),(92,2,1,72);
                INSERT INTO recruitment_application_stage_instances VALUES(71,91,'Active',1),(72,92,'Active',1);
                INSERT INTO recruitment_pipeline_stages VALUES(1,'ROUND','Interview',1,'Application',1),(2,'OFFER','Offer',1,'Application',1),(3,'NO','Rejected',1,'Application',1);
                INSERT INTO recruitment_pipeline_transitions VALUES(1,1,2,1,1),(2,1,3,1,1);
                INSERT INTO recruitment_interviews VALUES(1,1,71,'Virtual','Completed','Selected','First'),(2,1,71,'Virtual','Scheduled','Pending','Second');
                """);
            Task<bool> Available(int application, string target = "Offer") => db.ExecuteScalarAsync<bool>(
                "SELECT EXISTS(SELECT 1 " + RecruitmentPipelineRepository.ActiveApplicationTransitionsSql +
                " WHERE a.Id=@application AND n.StageType=@target)", new { application, target });
            Assert.False(await Available(1));
            Assert.True(await Available(1, "Rejected"));
            Assert.False(await Available(2));
            await db.ExecuteAsync("UPDATE recruitment_interviews SET Status='Completed',Result='Rejected' WHERE Id=2");
            Assert.False(await Available(1));
            await db.ExecuteAsync("UPDATE recruitment_interviews SET Result='Selected' WHERE Id=2");
            Assert.True(await Available(1));
            Assert.False(await Available(2));
            await db.ExecuteAsync("UPDATE recruitment_interviews SET PipelineStageInstanceId=68 WHERE Id=2");
            Assert.False(await Available(1));
            await db.ExecuteAsync("UPDATE recruitment_pipeline_stages SET StageType='Shortlisted' WHERE Id=1");
            Assert.True(await Available(2)); // Existing deliberate skip path.
        }
        finally { await db.ExecuteAsync("DROP DATABASE " + name); }
    }

    [Fact]
    public void Planning_distinguishes_open_closed_and_completed_rounds()
    {
        var context = new RecruitmentInterviewSchedulingContext();
        RecruitmentTalentRepository.FillQuickSchedule(context, []);
        Assert.Equal("Round 1", context.RoundCode);
        var item = new RecruitmentInterview { Id = 12, RoundCode = "Interview Coordination", Status = "Scheduled",
            Mode = "Virtual", LocationOrLink = InternalInterviewPolicy.InternalDestination };
        RecruitmentTalentRepository.FillQuickSchedule(context, [item]);
        Assert.Equal(12, context.ActiveInterviewId);
        Assert.True(context.ActiveInternalRoom);
        item.RoomClosed = true;
        context = new();
        RecruitmentTalentRepository.FillQuickSchedule(context, [item]);
        Assert.Null(context.ActiveInterviewId);
        Assert.Equal("Round 2", context.RoundCode);
        item.Status = "Completed";
        RecruitmentTalentRepository.FillQuickSchedule(context, [item, new() { Status = "Cancelled" }]);
        Assert.Equal("Round 2", context.RoundCode);
        context = new() { RoundPlan = new() };
        RecruitmentTalentRepository.FillQuickSchedule(context, [item]);
        Assert.NotEmpty(context.SchedulingMessage);
    }
}
