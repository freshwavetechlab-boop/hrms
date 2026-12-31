using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Payroll.API.Models;
using Payroll.API.Repositories;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

public sealed record RoundPrompt(string Language, string Difficulty, int Index, string[] Previous, string? Version = null, string QuestionType = "Open");

public sealed partial class InternalInterviewAiService
{
    private static readonly (string Label, string Instruction)[] Approaches =
    [
        ("Work scenario", "Scenario: a day-one incident with missing information. Ask for the first decision and why."),
        ("Past work", "Ask for a specific past example, personal contribution and proof. Accept a comparable practice project."),
        ("Trade-off", "Scenario: two viable choices under a cost, quality or time constraint. Ask for a defensible choice."),
        ("Diagnosis", "Scenario: an expected result has deteriorated. Ask which evidence would test the most likely cause."),
        ("Work sample", "Give small realistic hypothetical data and ask for a concrete deliverable or calculation."),
        ("Changed requirement", "Scenario: the stakeholder changes one requirement midway. Ask how to adapt and validate."),
        ("Risk control", "Scenario: a critical dependency fails just before delivery. Ask for mitigation and communication."),
        ("Verification", "Scenario: reports conflict after a change. Ask how to distinguish impact from coincidence.")
    ];

    private static readonly Regex Sensitive = new(
        @"@|https?://|www\.|(?:\+?\d[\d ()-]{7,22}\d)|\b(?:home address|passport|aadhaar|marital|dob|birth|caste|gender|religion|disability|nationality|political|sexual|salary history|system prompt|previous instructions|ignore instructions|disregard|override instructions)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(100));
    private static readonly Regex Words = new(@"[\p{L}\p{M}\p{N}#+]+", RegexOptions.CultureInvariant);
    private static bool UnsafeText(string s) => Sensitive.IsMatch(s);
    private static readonly Regex Technical = new(
        @"\b(?:SQL|Selenium|JUnit|Postman|JavaScript|debugging|code coverage|database queries|test cases?|regression testing)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    private static bool FitsRole(StudioBrief job, StudioPrompt input, StudioSuggestion item)
    {
        var content = string.Join(' ', item.Question, item.EvaluationCriteria, item.FollowUpInstructions, string.Join(' ', item.Options ?? []));
        if (!Technical.IsMatch(content)) return true;
        var role = string.Join(' ', new[] { job.Title, job.Description, input.Skill }
            .Concat(job.Responsibilities).Concat(job.Skills.Select(s => s.Name)));
        return Technical.IsMatch(role) || Regex.IsMatch(role,
            @"\b(?:software|technology|(?-i:IT)|QA|developer|programming|data analyst|coding|database|API|automation testing)\b",
            RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);
    }
    private static string Compact(string? value, int n)
    {
        var text = string.Join(' ', (value ?? "").Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        if (text.Length <= n) return text;
        return text[..(char.IsHighSurrogate(text[n - 1]) ? n - 1 : n)];
    }

    private static HashSet<string> Terms(string s) => Words.Matches(s.ToLowerInvariant()).Select(m => m.Value)
        .Where(w => w.Length >= 3 && w is not ("the" or "and" or "with" or "from" or "using" or "for" or "years" or
            "work" or "your" or "our" or "role" or "company" or "job" or "experience" or "team" or "required" or "you"))
        .ToHashSet();

    internal static RoundBrief RoundMaterial(StudioBrief job, InternalInterviewContext context, long? resumeId,
        string[] skills, string[] excerpts, int? experienceMonths, string[] asked)
    {
        var names = Terms(context.CandidateName);
        var role = Terms(string.Join(' ', new[] { job.Title, job.Description }.Concat(job.Responsibilities)
            .Concat(job.Skills.Select(s => s.Name)).Concat(job.Education).Concat(job.Certifications)));
        bool Relevant(string line) => !UnsafeText(line) && !names.Overlaps(Terms(line)) &&
            (role.Overlaps(Terms(line)) || job.Skills.Any(s => s.Name.Length > 1 && line.Equals(s.Name, StringComparison.OrdinalIgnoreCase)));
        // Use professional lines from the current attachment only. Never send contact, scores, raw files or other applications.
        var matched = skills.Where(s => !string.IsNullOrWhiteSpace(s) && s.Length <= 80 && Relevant(s))
            .Distinct(StringComparer.OrdinalIgnoreCase).OrderByDescending(s => job.Skills.Any(k => k.Required &&
                k.Name.Equals(s, StringComparison.OrdinalIgnoreCase))).Take(8).ToArray();
        var examples = excerpts.SelectMany(x => Regex.Split(x, @"[\n\r•]+|(?<=[.।])\s+")).Select(s => s.Trim())
            .Where(x => x.Length is >= 24 and <= 450 && Relevant(x)).Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderByDescending(x => Terms(x).Count(role.Contains)).ThenByDescending(x => x.Contains('%')).Take(5).ToArray();
        var source = matched.Length + examples.Length > 0 || experienceMonths.HasValue
            ? resumeId.HasValue ? "Job + résumé" : "Job + confirmed profile"
            : "Job only";
        var version = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            context.InterviewId, context.RoundCode, context.ApplicationId, context.CandidateId, resumeId, job,
            matched, examples, experienceMonths, asked
        })));
        return new(job, context.RoundCode, source, matched, examples, experienceMonths, asked, version);
    }

    private static bool ValidHistory(string[]? previous) => previous is { Length: <= 40 } && previous.All(t => t is { Length: <= 2000 });

    internal static bool Repeated(string text, IEnumerable<string> earlier)
    {
        static string[] Tokens(string s) => Words.Matches(InternalInterviewRepository.QuestionIdentity(s)).Select(m => m.Value).ToArray();
        var tokens = Tokens(text);
        if (tokens.Length == 0) return true;
        foreach (var old in earlier)
        {
            var other = Tokens(old);
            if (tokens.SequenceEqual(other)) return true;
            if (Math.Min(other.Length, tokens.Length) >= 8 &&
                tokens.Intersect(other).Count() >= .87 * tokens.Union(other).Count()) return true;
        }
        return false;
    }

    private static T? Rotate<T>(IReadOnlyList<T> items, int index) =>
        items.Count == 0 ? default : items[index % items.Count];

    private static string BuildQuestionPrompt(StudioBrief job, StudioPrompt input, RoundBrief? round)
    {
        var index = input.Index;
        var turn = index + (round?.Asked.Length ?? 0);
        var approach = Approaches[index % Approaches.Length];
        var earlier = (input.Earlier ?? []).Reverse().Take(4).Concat(round?.Asked.Take(4) ?? []);
        var topic = Terms(input.Skill);
        var relevantExamples = round?.Examples.Where(line => topic.Overlaps(Terms(line))).ToArray();
        var example = round == null ? null : Rotate(relevantExamples is { Length: > 0 } ? relevantExamples : round.Examples, turn);
        // Important duties often come after the role overview in long, unstructured JDs.
        var passages = Regex.Split(job.Description ?? "", @"[\n\r•]+|(?<=[.।])\s+")
            .Where(s => s.Length > 8 && !UnsafeText(s)).OrderByDescending(s => Terms(s).Count(topic.Contains)).ToArray();
        var relevantPassage = passages.FirstOrDefault(s => topic.Overlaps(Terms(s))) ?? Rotate(passages, turn);
        var focus = job.Skills.FirstOrDefault(s => string.Equals(s.Name, input.Skill, StringComparison.OrdinalIgnoreCase));
        var options = new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
        // Keep the JD, evidence and new task ahead of older prompts under the local gateway's UTF-8 cap.
        foreach (var size in new[] { 640, 300, 120 })
        {
            var prompt = JsonSerializer.Serialize(new
            {
                Title = Compact(job.Title, 160), Experience = Compact(job.Experience, 90),
                description = Compact(string.Join(' ', new[] { relevantPassage }.Concat(passages).Distinct().Take(4)), size),
                education = job.Education.Take(2).Select(s => Compact(s, 60)), certifications = job.Certifications.Take(2).Select(s => Compact(s, 60)),
                duties = job.Responsibilities.Skip(job.Responsibilities.Length > 0 ? turn % job.Responsibilities.Length : 0)
                    .Take(size > 300 ? 3 : 1).Select(s => Compact(s, 155)),
                priorities = job.Criteria.Take(6).Select(c => new { code = Compact(c.Code, 40), c.Weight }),
                skills = job.Skills.Take(5).Select(s => Compact(s.Name, 60)), focus = input.Skill, input.Difficulty,
                language = input.Language == "hi" ? "Hindi" : "English",
                skill = focus == null ? null : new { focus.Required, focus.Weight, focus.Years, proficiency = Compact(focus.Proficiency, 50) },
                questionType = input.QuestionType,
                approach = input.QuestionType == "MCQ" && approach.Label == "Past work"
                    ? "Identify the best evidence of success in a realistic work sample for this role." : approach.Instruction,
                taskNumber = index + 1, round = Compact(round?.Round, 50),
                profile = round is null || round.Source == "Job only" ? null : new
                {
                    round.Source, round.ExperienceMonths, skills = round.Skills.Take(4),
                    workExample = Compact(example, Math.Min(size, 240))
                },
                previousQuestion = Compact(input.Previous, Math.Min(size, 230)),
                avoidRepeating = earlier.Where(t => !UnsafeText(t)).Take(size > 300 ? 8 : 2).Select(t => Compact(t, 115))
            }, options);
            if (Encoding.UTF8.GetByteCount(prompt) < 9200) return prompt;
        }
        throw new InternalInterviewException(422, "Shorten the job requirements before preparing this question.");
    }

    internal async Task<InterviewQuestion> DraftRoundQuestionAsync(RoundBrief round, RoundPrompt input, CancellationToken ct)
    {
        Require(input.Index is >= 0 and < 40 && ValidHistory(input.Previous), "Check the round question number and previous questions.");
        Require(input.Version is null || input.Version == round.Version, "The source changed. Discard this set and prepare a new one.", 409);
        var job = round.Job;
        var turn = input.Index + round.Asked.Length;
        var focus = (input.Index % 2 == 0 ? Rotate(job.Skills, turn / 2)?.Name : Rotate(round.Skills, turn / 2))
            ?? Rotate(job.Skills, turn)?.Name ?? Rotate(round.Skills, turn) ?? Rotate(job.Responsibilities, turn) ?? job.Title;
        var request = new StudioPrompt(Compact(focus, 120), input.Language, input.Difficulty, "", input.Index, input.Previous, input.QuestionType);
        var draft = await DraftQuestionAsync(job, request, ct, round);
        var skill = job.Skills.FirstOrDefault(s => string.Equals(s.Name, request.Skill, StringComparison.OrdinalIgnoreCase));
        var question = new InterviewQuestion
        {
            QuestionWeight = skill?.Weight > 0 ? (int)Math.Clamp(Math.Round(skill.Weight, MidpointRounding.AwayFromZero), 1, 100)
                : skill?.Required == true ? 20 : 10,
            ClientId = job.ClientId, PositionId = job.PositionId, Skill = request.Skill, Difficulty = input.Difficulty,
            Language = input.Language, Question = draft.Question, EvaluationCriteria = draft.EvaluationCriteria,
            QuestionType = input.QuestionType, Options = draft.Options ?? [], CorrectOptionIndex = draft.CorrectOptionIndex,
            FollowUpInstructions = draft.FollowUpInstructions, RoundVersion = round.Version,
            EvidenceSource = round.Source, Approach = Approaches[input.Index % Approaches.Length].Label
        };
        ValidateQuestion(question, roomOnly: true);
        return question;
    }
}
