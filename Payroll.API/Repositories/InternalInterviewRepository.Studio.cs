using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

public sealed record StudioPlan(InternalInterviewConfiguration? Configuration, List<InterviewQuestion> Questions, string Version);
public sealed record StudioSave(string Version, string Mode, int AnswerSeconds, int FollowUpLimit, List<InterviewQuestion> Questions, string QuestionFormat = "Open");

public sealed partial class InternalInterviewRepository
{
    private static async Task<int> StudioScopeAsync(MySqlConnection db, long positionId, AuthUser user)
    {
        Require(CanManage(user), "Interview scheduling permission is required.", 403);
        return await PositionScopeAsync(db, positionId, user);
    }

    public async Task<StudioBrief> StudioBriefAsync(long positionId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var clientId = await StudioScopeAsync(db, positionId, user);
        return await RecruitmentTalentRepository.InterviewBriefAsync(db, positionId, clientId);
    }

    public async Task<StudioPlan> StudioPlanAsync(long positionId, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var clientId = await StudioScopeAsync(db, positionId, user);
        await using var tx = await db.BeginTransactionAsync();
        var plan = await ReadPlanAsync(db, tx, positionId, clientId, false);
        await tx.CommitAsync();
        return plan;
    }

    // Store only the ordered references and interview settings on the position. The question bank
    // owns the content, and the existing room configuration takes a separate immutable copy.
    private static async Task<StudioPlan> ReadPlanAsync(MySqlConnection db, MySqlTransaction tx, long positionId, int clientId, bool locking)
    {
        var suffix = locking ? " FOR UPDATE" : "";
        var row = await db.QuerySingleOrDefaultAsync<StudioPosition>("""
            SELECT JSON_TYPE(SnapshotJson) Shape,JSON_EXTRACT(SnapshotJson,'$.interviewStudio') Plan
            FROM recruitment_open_positions WHERE Id=@positionId AND ClientId=@clientId
            """ + suffix, new { positionId, clientId }, tx);
        Require(row is not null, "Job no longer available.", 404);
        Require(!locking || row!.Shape is null or "OBJECT", "This position's settings need review before saving an interview plan.", 409);
        if (row!.Plan is null) return new(null, [], "new");
        var config = JsonSerializer.Deserialize<InternalInterviewConfiguration>(row.Plan, InternalInterviewSession.Json)!;
        var found = (await db.QueryAsync<InterviewQuestion>("""
            SELECT * FROM recruitment_interview_questions
            WHERE PositionId=@positionId AND ClientId=@clientId AND Id IN @Ids AND IsActive=TRUE
            ORDER BY Id
            """ + suffix, new { positionId, clientId, Ids = config.QuestionIds }, tx)).ToDictionary(q => q.Id);
        var ordered = config.QuestionIds.Where(found.ContainsKey).Select(id => found[id]).ToList();
        return MakePlan(config, ordered);
    }

    private sealed class StudioPosition
    {
        public string? Shape { get; set; }
        public string? Plan { get; set; }
    }

    internal static StudioPlan MakePlan(InternalInterviewConfiguration config, List<InterviewQuestion> questions)
    {
        var version = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            JsonSerializer.SerializeToUtf8Bytes(new { config, questions }, InternalInterviewSession.Json)));
        return new(config, questions, version);
    }

    internal static InternalInterviewConfiguration ValidatePlan(StudioSave draft, StudioPlan previous, long positionId, int clientId)
    {
        Require(draft.Version == previous.Version, "Another editor changed this job plan. Reopen the studio before saving.", 409);
        Require(draft.Mode is "AI" or "Hybrid", "Choose AI or Hybrid mode.");
        Require(draft.AnswerSeconds is >= 15 and <= 900 && draft.FollowUpLimit is >= 0 and <= 3, "Check answer duration and follow-up limit.");
        if (draft.Questions is not { Count: >= 1 and <= 40 } questions || questions.Any(q => q is null))
            throw new InternalInterviewException(400, "Choose between 1 and 40 questions.");
        var ids = new HashSet<long>();
        var texts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var q in questions)
        {
            Require(q.Id == 0 || (ids.Add(q.Id) && previous.Questions.Any(old => old.Id == q.Id)),
                "Only questions from this job plan can be updated.", 409);
            Require(q.PositionId == positionId && q.ClientId == clientId, "Question belongs to another job.", 403);
            ValidateQuestion(q);
            Require(q.Language == questions[0].Language && q.Difficulty == questions[0].Difficulty, "Use one language and difficulty for the interview.");
            q.Question = q.Question.Trim();
            q.EvaluationCriteria = q.EvaluationCriteria.Trim();
            q.Skill = q.Skill.Trim();
            q.FollowUpInstructions = q.FollowUpInstructions.Trim();
            q.IsActive = true;
            Require(texts.Add(QuestionIdentity(q.Question)), "Each interview question must be different.");
        }
        var config = new InternalInterviewConfiguration
        {
            Mode = draft.Mode, Language = questions[0].Language, Difficulty = questions[0].Difficulty, QuestionFormat = draft.QuestionFormat,
            AnswerSeconds = draft.AnswerSeconds, MaxQuestions = questions.Count, FollowUpLimit = draft.FollowUpLimit,
            TranscriptionEnabled = true, RecordingEnabled = false
        };
        ValidateQuestionFormat(config, questions);
        return config;
    }

    public async Task<StudioPlan> SaveStudioAsync(long positionId, StudioSave draft, AuthUser user)
    {
        await using var db = Db();
        await db.OpenAsync();
        var clientId = await StudioScopeAsync(db, positionId, user);
        await using var tx = await db.BeginTransactionAsync();
        var previous = await ReadPlanAsync(db, tx, positionId, clientId, true);
        var config = ValidatePlan(draft, previous, positionId, clientId);
        foreach (var question in draft.Questions)
        {
            // Rebuilding an unchanged draft must not create another copy of the same bank entry.
            var same = previous.Questions.FirstOrDefault(q => (question.Id == 0 || q.Id == question.Id)
                && q.Skill == question.Skill && q.Language == question.Language && q.Difficulty == question.Difficulty && q.QuestionWeight == question.QuestionWeight
                && q.Question == question.Question && q.EvaluationCriteria == question.EvaluationCriteria
                && q.FollowUpInstructions == question.FollowUpInstructions && q.ChoicesJson == question.ChoicesJson);
            if (same != null && (question.Id != 0 || !draft.Questions.Any(other => other.Id == same.Id)))
                question.Id = same.Id;
            else await PersistQuestionAsync(db, question, user, tx);
            config.QuestionIds.Add(question.Id);
        }
        ValidateConfiguration(config);
        await db.ExecuteAsync("""
            UPDATE recruitment_open_positions
            SET SnapshotJson=JSON_SET(COALESCE(SnapshotJson,JSON_OBJECT()),'$.interviewStudio',JSON_EXTRACT(@plan,'$'))
            WHERE Id=@positionId AND ClientId=@clientId
            """, new { plan = Json(config), positionId, clientId }, tx);
        await tx.CommitAsync();
        return MakePlan(config, draft.Questions);
    }
}
