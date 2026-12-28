using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed record ProfileComponent(string Label, decimal Weight, decimal Credit, bool Answered);
public sealed record ProfileResumeDraft(QuickReviewAnswers Answers, decimal? Score, List<ProfileComponent> Components,
    string ProfileName, DateTime ReviewedAtUtc);

public sealed partial class RecruitmentTalentRepository
{
    // Reuse the existing application review event. A draft is never a candidate attachment,
    // parsed document, manual override or input to automated pipeline decisions.
    private const string ProfileReviewJoin = @"
 LEFT JOIN person_activity_events reviewed ON reviewed.Id=(
   SELECT MAX(evt.Id) FROM person_activity_events evt
   WHERE evt.CandidateId=a.CandidateId AND evt.ClientId=a.ClientId
     AND evt.ResourceType='RecruitmentApplication' AND evt.ResourceId=CAST(a.Id AS CHAR)
     AND evt.EventType='PROFILE_REVIEWED' AND evt.ModuleCode='RECRUITMENT')
 AND JSON_EXTRACT(reviewed.MetadataJson,'$.PositionId')=a.PositionId ";
    private const string ProfileScoreSql =
        "CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(reviewed.MetadataJson,'$.Draft.Score')),'null') AS DECIMAL(5,2))";

    private static Task<string?> ProfileDraftJsonAsync(MySqlConnection db, long applicationId, MySqlTransaction? tx = null) =>
        db.ExecuteScalarAsync<string?>("SELECT CAST(JSON_EXTRACT(reviewed.MetadataJson,'$.Draft') AS CHAR) " +
            "FROM recruitment_candidate_applications a " + ProfileReviewJoin + " WHERE a.Id=@applicationId", new { applicationId }, tx);

    internal const int FullCreditNoticeDays = 30;
    private static decimal NoticePeriodRatio(int? days) =>
        !days.HasValue ? 0m : days <= FullCreditNoticeDays ? 1m : days <= 60 ? .6m : days <= 90 ? .3m : 0m;

    // Apply only after deriving eligibility, layout and available stage moves.
    // Keep the draft available for review after the original has been scored.
    internal static void ApplyProfileScoreForDisplay(RecruitmentCandidateApplication row)
    {
        if (!row.HasProfileDraft || row.AtsScore.HasValue || row.AtsOverridden || row.ImportedAtsScore.HasValue)
            row.ProfileAtsScore = null;
        else
            row.AtsScore = row.ProfileAtsScore;
    }

    internal static ProfileResumeDraft? AssessProfile(QuickReviewProfile job, QuickReviewAnswers input,
        IEnumerable<RecruitmentAtsScoringCriterion> criteria, IReadOnlyDictionary<string, decimal> weights, bool enabled)
    {
        static string? Clean(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
        static string[]? Confirmed(IEnumerable<string> choices, string[]? checkedItems) =>
            checkedItems is null ? null : choices.Intersect(checkedItems, StringComparer.OrdinalIgnoreCase).ToArray();
        var required = job.RequiredSkills.Select(skill => skill.Name).ToArray();
        var answers = input with
        {
            Qualification = Clean(input.Qualification), Title = Clean(input.Title), Location = Clean(input.Location),
            Skills = Confirmed(required.Concat(job.PreferredSkills), input.Skills),
            Certifications = Confirmed(job.Certifications, input.Certifications)
        };
        if (answers.ExperienceMonths is null && answers.NoticeDays is null && answers.Qualification is null &&
            answers.Title is null && answers.Location is null && answers.Skills is not { Length: > 0 } &&
            answers.Certifications is not { Length: > 0 })
            return null;

        decimal SkillCredit(string[] names)
        {
            var normalized = RecruitmentAtsDomainRules.NormalizeBucketWeights(names.Select(name => weights.GetValueOrDefault(name)));
            return names.Select((name, i) => answers.Skills?.Contains(name, StringComparer.OrdinalIgnoreCase) == true ? normalized[i] : 0m).Sum();
        }

        // Only requirements that actually exist for this job participate in the denominator.
        // Skipping an applicable question cannot award credit or inflate the remaining weights.
        var components = new List<ProfileComponent>();
        foreach (var rule in criteria.Where(rule => rule.Weight > 0).OrderBy(rule => rule.DisplayOrder))
        {
            decimal? ratio;
            switch (rule.CriterionCode)
            {
                case "requiredSkills" when required.Length > 0:
                    ratio = answers.Skills is null ? null : SkillCredit(required); break;
                case "preferredSkills" when job.PreferredSkills.Length > 0:
                    ratio = answers.Skills is null ? null : SkillCredit(job.PreferredSkills); break;
                case "experience" when job.MinimumMonths > 0:
                    ratio = answers.ExperienceMonths is int months ? ExperienceRatio(months, job.ExperienceRange) : null; break;
                case "qualification" when job.Education.Length > 0:
                    ratio = answers.Qualification is null ? null : TextCriterionScore("", string.Join(", ", job.Education), answers.Qualification); break;
                case "certifications" when job.Certifications.Length > 0:
                    ratio = answers.Certifications is null ? null : Ratio(answers.Certifications.Length, job.Certifications.Length); break;
                case "roleSimilarity" when !string.IsNullOrWhiteSpace(job.JobTitle):
                    ratio = answers.Title is null ? null : TokenSimilarity(answers.Title, job.JobTitle); break;
                case "location" when !string.IsNullOrWhiteSpace(job.JobLocation):
                    ratio = answers.Location is null ? null : LocationCriterionRatio(job.JobLocation, answers.Location, ""); break;
                case "noticePeriod":
                    ratio = answers.NoticeDays.HasValue ? NoticePeriodRatio(answers.NoticeDays) : null; break;
                default: continue;
            }
            components.Add(new(rule.CriterionLabel, rule.Weight, Round(rule.Weight * (ratio ?? 0)), ratio.HasValue));
        }
        var total = components.Sum(c => c.Weight);
        decimal? score = enabled && total > 0
            ? Math.Clamp(Round(100m * components.Sum(c => c.Credit) / total), 0, 100) : null;
        return new(answers, score, enabled ? components : [], job.ProfileName, DateTime.UtcNow);
    }
}
