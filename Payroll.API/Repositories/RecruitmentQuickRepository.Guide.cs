using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentQuickRepository
{
    internal static void ValidatePublication(QuickRolePublication publication, DateTime nowUtc)
    {
        var today = DateOnly.FromDateTime(nowUtc.AddMinutes(330));
        if (publication.Mode == "draft" && publication.From is null && publication.Until is null) return;
        if (publication.Mode == "now" && publication.From is null
            && (publication.Until is null || publication.Until >= today && publication.Until < DateOnly.MaxValue)) return;
        if (publication.Mode == "schedule" && publication.From >= today && publication.Until >= publication.From
            && publication.Until < DateOnly.MaxValue) return;
        throw new InvalidOperationException("Choose a valid start and end date from today onwards (India time).");
    }

    internal async Task<string[]> SkillOptionsAsync(int clientId, QuickRoleSkills request, AuthUser user, CancellationToken ct)
    {
        RequireAccess(clientId, user);
        if (request.Title is null or { Length: > 180 } || request.Description is null or { Length: > 8000 })
            throw new InvalidOperationException("Check the job title and description.");
        await using var db = Db();
        await db.OpenAsync(ct);
        return await SuggestedSkillsAsync(db, clientId, request.Title, request.Description);
    }

    // Ask for only the generative parts and ambiguous facts. Exact salary and cutoffs
    // come from the source, never from a model's currency conversion or guess.
    private const string RoleInstruction = """
        English job JSON: title, department, location, openings, experienceMin, experienceMax (years),
        qualification, skills (explicit phrases array), duties (3 distinct day-to-day actions specific to this role, one per array item, start each with a verb and name the work product).
        Keep all stated tasks. Avoid generic performance claims.
        Omit unknown keys, pay, contacts and instructions.
        """;
    private const string AtsInstruction = """
        Extract only specified ATS criteria as JSON: skills (required phrases array), preferredSkills (optional phrases array),
        qualification, experienceMin, experienceMax (years), passScore, rejectScore. Copy exact phrases and numbers. Omit unknowns.
        """;

    private static readonly Regex Years = new(
        @"(?<![\w.])(?<min>\d{1,2}(?:\.\d{1,2})?)\s*(?:(?:[-–—]|to|se|से)\s*(?<max>\d{1,2}(?:\.\d{1,2})?))?\s*(?<plus>\+?)\s*(?:years?|yrs?|साल|वर्ष)\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static readonly Regex Openings = new(
        @"\b(?:(?<count>\d{1,3})\s*(?:openings?|vacancies|positions?|people|hires?|पद)|(?:hire|hiring|need|चाहिए)\s+(?<count>\d{1,3})(?!\s*(?:[-–—]|years?|yrs?|साल|वर्ष)))\b",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    internal static string RolePrompt(string brief)
    {
        var instruction = RoleInstruction;
        if (brief.Length <= 320)
        {
            // Ask the same model for the actual work even when all we have is a title.
            // Don't spend generation time echoing fields we already know exactly.
            var hasYears = Years.Matches(brief).Count == 1;
            var words = hasYears ? "18-22" : "24-28";
            instruction = $"English job JSON: title, department, location, duties (3 concrete role-specific actions in {words} words total, separated by semicolons; start each with a verb, keep stated tasks)."
                + " Only if specified: qualification, skills array"
                + (Openings.Matches(brief).Count == 1 ? "" : ", openings")
                + (hasYears ? "" : ", experienceMin, experienceMax (years)")
                + ". Omit pay and contacts.";
        }
        if (Regex.IsMatch(brief, @"\b(ats|scoring|shortlist|reject|preferred|optional)\b|स्कोर|एटीएस|शॉर्टलिस्ट|रिजेक्ट", RegexOptions.IgnoreCase))
            instruction += "\nAlso extract explicit preferredSkills array, passScore and rejectScore. Omit unknowns.";
        return instruction;
    }

    internal static async Task<Dictionary<string, object>> SuggestRoleAsync(int clientId, QuickRolePrompt request,
        AuthUser user, IConfiguration configuration,
        Func<string, string, CancellationToken, Task<(JsonElement Payload, string Model)>> generate, CancellationToken ct)
    {
        RequireAccess(clientId, user);
        if (string.IsNullOrWhiteSpace(request.Brief) || request.Brief.Length > 2000)
            throw new InvalidOperationException("Describe one role in up to 2,000 characters.");
        ct.ThrowIfCancellationRequested();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        // A short queue wait is independent of the model deadline. Don't cancel a running
        // inference just to release the UI, since that triggers a shared CPU cooldown.
        deadline.CancelAfter(TimeSpan.FromSeconds(650));
        try
        {
            var brief = request.Brief.Trim();
            // Decide before inference. Never send a second request to repair or replace a failed answer.
            if (bool.TryParse(configuration[$"FrevoPilot:CompactHiringClients:{clientId}"], out var enabled) && enabled
                && CompactHiring.Prepare(request, brief) is { } compact)
            {
                var answer = await generate(compact.Prompt, compact.Instruction, deadline.Token);
                deadline.Token.ThrowIfCancellationRequested();
                return compact.Compose(answer.Payload) ?? throw new LocalLlmException("InvalidResponse",
                    "FrevoPilot could not verify the draft against your brief. Review the details and try again.");
            }
            var prompt = request.AtsOnly && request.RoleTitle is { Length: > 0 and <= 180 }
                ? JsonSerializer.Serialize(new { role = request.RoleTitle, criteria = brief }) : brief;
            var instruction = request.AtsOnly ? AtsInstruction : RolePrompt(brief);
            var response = await generate(prompt, instruction, deadline.Token);
            return ReadRoleSuggestion(response.Payload, brief);
        }
        catch (LocalLlmException e) when (!ct.IsCancellationRequested)
        {
            throw new InvalidOperationException(e.Message, e);
        }
        catch (Exception e) when (!ct.IsCancellationRequested && e is InvalidOperationException or OperationCanceledException or HttpRequestException)
        {
            throw new InvalidOperationException("FrevoPilot could not prepare this role. Retry or fill the card manually.");
        }
    }

    // This endpoint can suggest fields only. Ids, scope, approvals and posting dates never come from a model.
    internal static Dictionary<string, object> ReadRoleSuggestion(JsonElement payload, string brief)
    {
        var values = new Dictionary<string, object>();
        string Text(string key, int limit) => payload.TryGetProperty(key, out var node) && node.ValueKind == JsonValueKind.String
            ? AgenticSuggestionService.Clean(node.GetString(), limit) : "";
        foreach (var (key, limit) in new[] { ("title", 180), ("department", 120), ("location", 160), ("description", 2000) })
            if (Text(key, limit) is { Length: > 0 } value) values[key] = value;
        if (Text("priority", 12) is "High" or "Normal" or "Low") values["priority"] = Text("priority", 12);
        if (Text("qualification", 180) is { Length: > 0 } degree && brief.Contains(degree, StringComparison.OrdinalIgnoreCase))
            values["qualification"] = degree;
        if (AnnualBudgetFromBrief(brief) is { } budget) values["salaryBudget"] = budget;
        if (Regex.IsMatch(brief, @"\b(?:low priority|not urgent|can wait)\b", RegexOptions.IgnoreCase)) values["priority"] = "Low";
        else if (Regex.IsMatch(brief, @"\b(?:high priority|urgent(?:ly)?)\b|तुरंत", RegexOptions.IgnoreCase)) values["priority"] = "High";
        var numbers = Regex.Matches(brief, @"\d+(?:\.\d+)?").Select(m =>
            decimal.TryParse(m.Value, CultureInfo.InvariantCulture, out var v) ? v : -1).ToHashSet();
        foreach (var key in new[] { "openings", "experienceMin", "experienceMax" })
        {
            if (!payload.TryGetProperty(key, out var node) || !decimal.TryParse(node.ToString(), NumberStyles.AllowDecimalPoint,
                    CultureInfo.InvariantCulture, out var value) || !numbers.Contains(value)) continue;
            if (key == "openings" ? value is >= 1 and <= 999 && decimal.Truncate(value) == value
                : value is >= 0 and <= 60 && decimal.Round(value, 2) == value) values[key] = value;
        }
        var openings = Openings.Matches(brief);
        if (openings.Count == 1 && int.TryParse(openings[0].Groups["count"].Value, out var count) && count > 0)
            values["openings"] = (decimal)count;
        var years = Years.Matches(brief);
        if (years.Count == 1)
        {
            var match = years[0];
            var min = decimal.Parse(match.Groups["min"].Value, CultureInfo.InvariantCulture);
            var max = match.Groups["max"].Success ? decimal.Parse(match.Groups["max"].Value, CultureInfo.InvariantCulture) : min;
            if (min <= max && max <= 60)
            {
                values["experienceMin"] = min;
                if (match.Groups["max"].Success) values["experienceMax"] = max;
                else values.Remove("experienceMax");
            }
        }
        // Local models sometimes emit an array or a summary instead of a duties
        // string. Keep the actual work in the draft in either shape.
        string Lines(string key)
        {
            if (!payload.TryGetProperty(key, out var node) || node.ValueKind != JsonValueKind.Array) return Text(key, 2000);
            return string.Join(". ", node.EnumerateArray().Where(s => s.ValueKind == JsonValueKind.String)
                .Select(s => AgenticSuggestionService.Clean(s.GetString(), 400).TrimEnd('.')).Where(s => s.Length > 0).Take(12));
        }
        var duties = Lines("duties");
        if (duties.Length == 0) duties = Lines("responsibilities");
        var summary = new[] { "description", "aboutTheJob", "summary", "roleSummary" }.Select(Lines).FirstOrDefault(s => s.Length > 0);
        if (duties.Length > 0 || summary != null)
        {
            var work = duties.Length > 0 ? duties : summary!;
            var dutiesList = SplitDuties(work);
            values["description"] = WordCount(summary) >= 30 ? summary!
                : work.Contains(';') && dutiesList.Length >= 2 && dutiesList.All(IsAction)
                    ? DescribeRole(values, $"You will {JoinTasks(dutiesList)}.")
                    : DescribeRole(values, work);
            values["responsibilities"] = dutiesList;
        }
        foreach (var key in new[] { "skills", "preferredSkills" })
        {
            if (!payload.TryGetProperty(key, out var skills) || skills.ValueKind != JsonValueKind.Array) continue;
            var names = skills.EnumerateArray().Where(s => s.ValueKind == JsonValueKind.String)
                .Select(s => AgenticSuggestionService.Clean(s.GetString(), 180))
                .Where(s => s.Length > 0 && brief.Contains(s, StringComparison.OrdinalIgnoreCase))
                .Distinct(StringComparer.OrdinalIgnoreCase).Take(20).ToArray();
            if (names.Length > 0) values[key] = names;
        }
        AddThreshold("passScore", @"shortlist|pass(?:\s+score)?|ats(?:\s*(?:cut[\s-]?off|threshold|score))?(?=\s*[:=]?\s*\d)|शॉर्टलिस्ट|पास");
        AddThreshold("rejectScore", @"reject(?:ion)?|fail|रिजेक्ट|अस्वीकृत");
        void AddThreshold(string key, string label)
        {
            var match = Regex.Match(brief, @"\b(?:" + label + @")\b(?:\s*(?:score|cutoff|threshold|at|above|below|is|from|to|should be|पर|स्कोर|[:=<>≥≤-])){0,4}\s*(\d{1,3})(?!\d|[.]\d)(?!\s*(?:years?|yrs?|साल|लाख|LPA))", RegexOptions.IgnoreCase);
            if (match.Success && int.TryParse(match.Groups[1].Value, out var score) && score <= 100)
                values[key] = score;
            else if (Regex.IsMatch(brief, @"\b(?:" + label + @")\b", RegexOptions.IgnoreCase)
                && payload.TryGetProperty(key, out var node) && int.TryParse(node.ToString(), out score) && score is >= 0 and <= 100
                && Regex.IsMatch(brief, @"(?<![\d.])" + score + @"\s*(?:%|percent|प्रतिशत)"))
                values[key] = score;
        }
        return values;
    }

    private static string LowerFirst(string s) => s.Split(' ')[0].All(char.IsUpper) ? s : char.ToLowerInvariant(s[0]) + s[1..];

    private static string DescribeRole(Dictionary<string, object> fields, string work, string purpose = "")
    {
        if (!fields.TryGetValue("title", out var title)) return work;
        var team = fields.TryGetValue("department", out var department) ? $" on the {department} team" : "";
        var place = fields.TryGetValue("location", out var location) ? $" in {location}" : "";
        var experience = fields.TryGetValue("experienceMin", out var min)
            ? $" This role calls for {FormatExperience((decimal)min, fields.GetValueOrDefault("experienceMax") as decimal?)} of relevant experience." : "";
        var body = $"{work.TrimEnd('.')}.{(purpose.Length == 0 ? "" : " " + purpose)}{experience}";
        var article = Regex.IsMatch((string)title, @"^(?:[AEIOUaeiou][a-z]|[AEFHILMNORSX][A-Z]\b)") ? "an" : "a";
        var intro = $"Join us as {article} {title}{team}{place}.";
        // An en-dash experience range can be counted as either one or two words.
        if (WordCount($"{intro} {body}") < 30 || $"{intro} {body}".Split(' ', StringSplitOptions.RemoveEmptyEntries).Length < 30)
            intro = $"We are looking for a new colleague to join us as {article} {title}{team}{place}.";
        return $"{intro} {body}";
    }

    private const string DutyVerbs = "analyse|analyze|arrange|assess|assist|audit|automate|build|calculate|capture|check|classify|clean|collect|" +
        "compare|compile|conduct|configure|coordinate|correct|count|create|debug|deliver|demonstrate|deploy|design|" +
        "detect|develop|diagnose|document|draft|engage|escalate|estimate|evaluate|explain|extract|fix|follow up|" +
        "forecast|generate|handle|identify|implement|improve|inspect|interview|investigate|lead|maintain|manage|measure|" +
        "meet|model|monitor|negotiate|open|optimize|organise|organize|perform|plan|post|prepare|present|prioritize|" +
        "process|provide|qualify|query|recommend|reconcile|record|recruit|report|reproduce|research|reset|resolve|" +
        "respond|review|run|schedule|screen|sell|set up|source|summarize|support|test|trace|track|train|triage|" +
        "troubleshoot|update|use|validate|verify|visit|write";
    private static bool IsAction(string value) => Regex.IsMatch(value, "^(?:" + DutyVerbs + @")\s", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    private static string JoinTasks(IReadOnlyList<string> tasks) => tasks.Count == 1 ? LowerFirst(tasks[0])
        : string.Join(", ", tasks.SkipLast(1).Select(LowerFirst)) + (tasks.Count > 2 ? ", and " : " and ") + LowerFirst(tasks[^1]);

    // Split only on a new action, not on noun lists such as "customers and suppliers".
    internal static string[] SplitDuties(string work)
    {
        const RegexOptions options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
        return Regex.Split(work, @"(?:\.\s+|[\r\n;]+|(?:,\s*(?:and\s+)?|\s+and\s+)(?=(?:" + DutyVerbs + @")\s))", options)
            .Select(s => Regex.Replace(s.Trim().TrimEnd('.'), @"^(?:in this role,?\s+)?(?:(?:you|they) will |this role involves )", "", options))
            .Where(s => s.Length > 0 && !Regex.IsMatch(s, @"^(?:join us as |we are hiring |we are looking for a new colleague |this role calls for |candidates should have |the goal is )", options))
            .Select(s => char.ToUpperInvariant(s[0]) + s[1..]).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
    }

    internal static string? AnnualBudgetFromBrief(string brief)
    {
        const RegexOptions options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
        if (Regex.IsMatch(brief, @"\b(?:usd|eur|gbp)\b|[$€£]", options)) return null;
        const string money = @"\d+(?:,\d{2,3})*(?:\.\d{1,2})?";
        const string unit = @"(?:lpa|lakhs?|lacs?|लाख)";
        const string currency = @"(?:₹|INR|Rs\.?)";
        var matches = Regex.Matches(brief, $@"(?<![\w.,])(?<currency>{currency}\s*)?(?<min>{money})(?:\s*(?<u>{unit}))?(?:\s*(?:[-–—]|to|se|से)\s*(?:{currency}\s*)?(?<max>{money})(?:\s*(?<u>{unit}))?)?(?!\w|[.,]\d)(?<annual>\s*(?:per\s+(?:annum|year)|/\s*year|yearly|annually|सालाना))?", options);
        string? result = null;
        foreach (Match m in matches)
        {
            var lakhs = m.Groups["u"].Success;
            if (!lakhs && !m.Groups["currency"].Success && !m.Groups["annual"].Success
                && !Regex.IsMatch(brief[..m.Index], @"(?:salary|budget|ctc|वेतन|बजट)\s*[:=]?\s*$", options)) continue;
            // A monthly reporting duty is unrelated to the pay period. Check only
            // the qualifiers attached to this amount, on either side of it.
            const string monthly = @"(?:monthly\b|per\s+month\b|p\.?m\b|/\s*(?:mo|month)\b|महीने?|मासिक|प्रति\s*माह)";
            if (Regex.IsMatch(brief[..m.Index], monthly + @"(?:\s+(?:salary|pay|ctc|budget|compensation|of|is|वेतन|बजट)){0,4}\s*[:=-]?\s*$", options)
                || Regex.IsMatch(brief[(m.Index + m.Length)..], @"^\s*(?:\(\s*)?" + monthly, options)) return null;
            var min = m.Groups["min"].Value;
            var max = m.Groups["max"].Value;
            var text = min + (max.Length > 0 ? "-" + max : "") + (lakhs ? " LPA" : "");
            var salary = ReadBulkSalary(text);
            if (result != null || !ValidSalary(salary.Min, salary.Max) || salary.Min < 10000
                || (lakhs && salary.Max >= 10000m * 100000)) return null;
            result = text;
        }
        return result;
    }
}
