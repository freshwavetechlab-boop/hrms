using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

internal sealed record RoundBrief(StudioBrief Job, string Round, string Source, string[] Skills,
    string[] Examples, int? ExperienceMonths, string[] Asked, string Version);

public sealed partial class InternalInterviewRepository
{
    internal async Task<RoundBrief> RoundBriefAsync(long id, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var context = await ContextAsync(db, id);
        await AuthorizeAsync(db, context, user, true);
        return await ReadRoundAsync(db, context, user);
    }

    private async Task<RoundBrief> ReadRoundAsync(MySqlConnection db, InternalInterviewContext context, AuthUser user)
    {
        Require(!Terminal(context.InterviewStatus) && ScheduleUtc(context.ScheduledEnd, context.TimeZoneId) > Now,
            "Reschedule the interview before preparing new questions.", 409);
        Require(SelectedClientAccess.Allows(user, context.ClientId)
            && RecruitmentPermissions.Has(user, "recruitment.candidate.view", "recruitment.candidate.manage")
            && await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, context.ApplicationId, user),
            "You need access to this application to prepare private questions. You can still use the job bank.", 403);
        var locked = await db.ExecuteScalarAsync<bool>("""
            SELECT EXISTS(SELECT 1 FROM recruitment_internal_interview_sessions WHERE InterviewId=@InterviewId
                AND (ConsentAtUtc IS NOT NULL OR StartedAtUtc IS NOT NULL OR Status NOT IN ('Scheduled','Cancelled')))
            """, context);
        Require(!locked, "This interview is locked. Prepare questions in the next round.", 409);
        return await RecruitmentTalentRepository.ReadRoundMaterialAsync(db, context, Now);
    }

    internal static void AppendApprovedRound(InternalInterviewConfiguration config, List<InterviewQuestion> bank,
        List<InterviewQuestion> extras, RoundBrief brief)
    {
        ValidateConfiguration(config, extras.Count);
        var seen = bank.Select(q => q.Question).Concat(brief.Asked).ToList();
        foreach (var row in extras)
        {
            if (row is null || row.ClientId != brief.Job.ClientId || row.PositionId != brief.Job.PositionId ||
                row.RoundVersion != brief.Version || row.Id > 0 || row.Language != config.Language ||
                row.Difficulty != config.Difficulty || !row.IsActive)
                throw new InternalInterviewException(409, "The application, job or round has changed. Generate a new set for this interview.");
            ValidateQuestion(row, roomOnly: true);
            Require(row.Approach is { Length: > 0 and <= 80 } && row.EvidenceSource == brief.Source,
                "Review the source for this question.");
            Require(row.QuestionType == "MCQ" || config.FollowUpLimit == 0 || ApprovedFollowUps(row).Length > 0, "Add an approved follow-up or switch follow-ups off.");
            Require(!InternalInterviewAiService.Repeated(row.Question, seen),
                "Choose a different question. This one is already included or was asked previously.");
            seen.Add(row.Question);
            // Only a snapshot alias. Never FK to a shared bank row or write these to the position plan.
            row.Id = -(bank.Count + 1L);
            bank.Add(row);
        }
    }
}

public sealed partial class RecruitmentTalentRepository
{
    private sealed class RoundApplication
    {
        public long? PostingId { get; set; }
        public long? ResumeId { get; set; }
        public long? ParsedId { get; set; }
        public int? ExperienceMonths { get; set; }
    }

    internal static async Task<RoundBrief> ReadRoundMaterialAsync(MySqlConnection db, InternalInterviewContext context, DateTime now)
    {
        var app = await db.QuerySingleOrDefaultAsync<RoundApplication>("""
            SELECT a.ResumeId, r.Id ParsedId, f.TotalExperienceMonths ExperienceMonths, posting.Id PostingId
            FROM recruitment_candidate_applications a
            JOIN recruitment_candidates c ON c.Id=a.CandidateId AND c.ClientId=a.ClientId
            JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=a.ClientId
            LEFT JOIN recruitment_job_postings posting ON posting.Id=COALESCE(a.JobPostingId,
                CASE WHEN a.SourceType='Public Job' THEN a.SourceReferenceId END) AND posting.PositionId=a.PositionId
            LEFT JOIN recruitment_candidate_resumes r ON r.Id=a.ResumeId AND r.CandidateId=a.CandidateId AND r.ParsingStatus='Parsed'
                AND EXISTS(SELECT 1 FROM entity_attachments x WHERE x.public_id=r.AttachmentPublicId
                    AND x.entity_type='CANDIDATE' AND x.entity_id=r.CandidateId AND x.is_current=TRUE AND x.is_deleted=FALSE)
            LEFT JOIN recruitment_resume_parse_facts f ON f.ResumeId=r.Id
            WHERE a.Id=@ApplicationId AND a.CandidateId=@CandidateId AND a.PositionId=@PositionId AND a.ClientId=@ClientId
                AND c.ProfileStatus='Active' AND c.ConsentStatus<>'Revoked' AND (c.RetentionUntil IS NULL OR c.RetentionUntil>=UTC_TIMESTAMP())
            """, context) ?? throw new InternalInterviewException(409, "This profile is unavailable. Use the shared job questions.");
        var job = await InterviewBriefAsync(db, context.PositionId, context.ClientId, app.PostingId);
        var reviewed = app.ResumeId is null ? await ProfileDraftJsonAsync(db, context.ApplicationId) : null;
        var answers = reviewed is null ? null : JsonSerializer.Deserialize<ProfileResumeDraft>(reviewed)?.Answers;
        string[] skills = answers is null ? [] : [..answers.Skills ?? [], ..answers.Certifications ?? [],
            answers.Title ?? "", answers.Qualification ?? ""];
        string[] excerpts = [];
        if (app.ParsedId.HasValue)
        {
            using var parts = await db.QueryMultipleAsync("""
                SELECT SkillName FROM recruitment_resume_skills WHERE ResumeId=@ParsedId ORDER BY Confidence DESC,Id LIMIT 80;
                SELECT LEFT(Content,5000) FROM recruitment_resume_sections WHERE ResumeId=@ParsedId
                  AND SectionCode IN ('PROJECTS','EXPERIENCE','SUMMARY') AND Confidence>=0.80
                  ORDER BY FIELD(SectionCode,'PROJECTS','EXPERIENCE','SUMMARY'),DisplayOrder,Id LIMIT 6;
                """, new { app.ParsedId });
            skills = (await parts.ReadAsync<string>()).ToArray();
            excerpts = (await parts.ReadAsync<string>()).ToArray();
        }
        var asked = (await db.QueryAsync<string>("""
            SELECT e.Text FROM recruitment_interviews i
            JOIN recruitment_internal_interview_sessions s ON s.InterviewId=i.Id
            JOIN recruitment_internal_interview_events e ON e.InterviewId=i.Id AND e.Kind='question'
            WHERE i.ApplicationId=@ApplicationId AND i.Id<>@InterviewId AND s.RetainUntilUtc>@now AND s.MediaState<>'Purged'
            ORDER BY e.Id DESC LIMIT 160
            """, new { context.ApplicationId, context.InterviewId, now })).ToArray();
        return InternalInterviewAiService.RoundMaterial(job, context, app.ResumeId, skills, excerpts,
            app.ExperienceMonths ?? answers?.ExperienceMonths, asked);
    }
}
