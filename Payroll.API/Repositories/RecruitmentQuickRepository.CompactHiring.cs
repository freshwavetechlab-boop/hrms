using System.Text.Json;
using System.Text.RegularExpressions;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentQuickRepository
{
    // An optional plan for one local inference. The source owns all facts and constraints.
    // If any clause cannot be accounted for, send the original brief to the normal workflow.
    private sealed record CompactHiring(string Prompt, string Instruction, Func<JsonElement, Dictionary<string, object>?> Compose)
    {
        private const RegexOptions IgnoreCase = RegexOptions.CultureInvariant | RegexOptions.IgnoreCase;
        private const string Goal = "English job JSON. Only field: goal. Name a measurable benefit of this work for users or the business in 3-6 words, e.g. fewer payment errors. Noun phrase only. Avoid repeating tasks, numbers or new requirements.";
        private const string Action = "English job JSON. Only field: action. One concrete 11-word imperative work clause. Use the stated skill to solve a specific issue in this role.";
        private const string Duties = "English job JSON. Only field: action. Describe the day-to-day work in one concrete 14-word imperative sentence. No qualifications, numbers or tools.";
        private const string Criteria = "English recruitment JSON. Never copy a heading as a key. Extract only skills (required phrases array) and preferredSkills (optional phrases array). Copy exact phrases. Omit unknowns.";

        internal static CompactHiring? Prepare(QuickRolePrompt request, string brief)
        {
            if (brief.Length > 900 || Regex.IsMatch(brief,
                @"[@<>;!?]|\b(no|never|not|without|instead|override|ignore|unless|except|contact|optional|exclude|only|avoid|or|bonus|visa|remote|hybrid|shift|shifts|weekends?|part-time|relocation|travel|leave|allowance|plus|must|should|may|cannot)\b|नहीं|मत\b|या\b", IgnoreCase))
                return null;
            var text = Regex.Replace(brief, @"\s+", " ");
            return request.AtsOnly ? PrepareCriteria(request.RoleTitle, text, brief) : PrepareJob(text, brief);
        }

        private static CompactHiring? PrepareCriteria(string? title, string text, string brief)
        {
            if (title is null || !Regex.IsMatch(title, @"^[a-zA-Z][a-zA-Z0-9 +#&/-]{1,90}$")) return null;
            text = Regex.Replace(text, @"^(?:for this role |ATS[: ]+)", "", IgnoreCase);
            string[]? required = null, preferred = null;
            int? pass = null, reject = null;
            foreach (var part in Regex.Split(text.TrimEnd('.', '।'), @"\s*[,।.]\s*| and (?=(?:require|prefer) )| और ", IgnoreCase))
            {
                var score = Regex.Match(part, @"^(shortlist|reject|शॉर्टलिस्ट|रिजेक्ट) (?:at )?([0-9]{1,3})\s*%$", IgnoreCase);
                if (score.Success)
                {
                    var label = score.Groups[1].Value;
                    ref var threshold = ref (Regex.IsMatch(label, "shortlist|शॉर्टलिस्ट", IgnoreCase) ? ref pass : ref reject);
                    if (threshold.HasValue) return null;
                    threshold = int.Parse(score.Groups[2].Value);
                    continue;
                }
                var skill = Regex.Match(part, @"^(?:(require|prefer) (.+)|(.+) (अनिवार्य है|ज़रूरी है|को प्राथमिकता दें))$", IgnoreCase);
                if (!skill.Success) return null;
                var names = Regex.Split(skill.Groups[2].Value + skill.Groups[3].Value, " and ", IgnoreCase);
                if (names.Length > 10 || names.Any(n => !Regex.IsMatch(n, @"^[a-zA-Z][a-zA-Z0-9+#/-]*(?: [a-zA-Z0-9+#/-]+){0,3}$")
                    || n.Length > 40 || Regex.IsMatch(n, @"\b(require|prefer|shortlist|reject|years?|experience|degree|salary|budget|and|with|for|in|at)\b", IgnoreCase))) return null;
                var prefer = skill.Groups[1].Value.Equals("prefer", StringComparison.OrdinalIgnoreCase) || skill.Groups[4].Value.StartsWith("को ");
                ref var target = ref (prefer ? ref preferred : ref required);
                if (target != null) return null;
                target = names;
            }
            if (required == null || preferred == null || pass is null or > 100 || reject == null || reject >= pass
                || required.Concat(preferred).Distinct(StringComparer.OrdinalIgnoreCase).Count() != required.Length + preferred.Length)
                return null;

            var prompt = $"{title}. Require {string.Join(" and ", required)} and prefer {string.Join(" and ", preferred)}.";
            return new(prompt, Criteria, raw =>
            {
                if (raw.ValueKind != JsonValueKind.Object || raw.EnumerateObject().Count() != 2
                    || !Matches(raw, "skills", required) || !Matches(raw, "preferredSkills", preferred)) return null;
                var result = ReadRoleSuggestion(raw, brief);
                return Equals(result.GetValueOrDefault("passScore"), pass) && Equals(result.GetValueOrDefault("rejectScore"), reject)
                    && result.Count == 4 ? result : null;
            });

            static bool Matches(JsonElement raw, string key, string[] names) =>
                raw.TryGetProperty(key, out var array) && array.ValueKind == JsonValueKind.Array
                && array.GetArrayLength() == names.Length && array.EnumerateArray().All(s => s.ValueKind == JsonValueKind.String)
                && names.ToHashSet(StringComparer.Ordinal).SetEquals(array.EnumerateArray().Select(s => s.GetString()!));
        }

        private const string Office = @"Work from (?:the )?office during regular hours and (?:send|submit) a weekly progress report to (?:the|your) department head\. Coordinate with teammates to resolve exceptions and flag unresolved items promptly\.?$";
        private const string Experience = @"[0-9]{1,2}(?:(?:[-–]| to )[0-9]{1,2})? years?(?: (?:of )?(?:relevant )?experience)?";
        private const string Open = @"(?:[1-9][0-9]{0,2}|one|two|three|four|five) openings?";
        private static readonly Dictionary<string, int> Counts = new(StringComparer.OrdinalIgnoreCase)
        {
            ["one"] = 1, ["two"] = 2, ["three"] = 3, ["four"] = 4, ["five"] = 5,
            ["एक"] = 1, ["दो"] = 2, ["तीन"] = 3, ["चार"] = 4, ["पाँच"] = 5
        };

        private static CompactHiring? PrepareJob(string text, string brief)
        {
            var office = Regex.Match(text, @"\. " + Office, IgnoreCase);
            if (office.Success) text = text[..office.Index];
            var clauses = Regex.Split(text.TrimEnd('.', '।'), @"\s*[।.]\s*");
            if (clauses.Length < 2 || clauses.Any(string.IsNullOrWhiteSpace)) return null;
            var head = clauses[0];
            var hindi = head.Contains(" में ");
            string title, city;
            string? team = null, qualification = null, skill = null, budget = null;
            int? openings = null;
            var fullTime = false;
            var hasYears = false;
            var tasks = new List<string>();
            string[] experienceSkills = [];

            bool SetCount(string token)
            {
                if (openings.HasValue) return false;
                if (!int.TryParse(token, out var count) && !Counts.TryGetValue(token, out count)) return false;
                openings = count;
                return count is > 0 and <= 999;
            }

            if (hindi)
            {
                var m = Regex.Match(head, @"^(\S+) में (?:(\d{1,3}|एक|दो|तीन|चार|पाँच) )?(.+) चाहिए$");
                if (!m.Success || (m.Groups[2].Success && !SetCount(m.Groups[2].Value))) return null;
                city = m.Groups[1].Value switch
                {
                    "नोएडा" => "Noida", "पुणे" => "Pune", "जयपुर" => "Jaipur", "दिल्ली" => "Delhi",
                    "मुंबई" => "Mumbai", "हैदराबाद" => "Hyderabad", "बेंगलुरु" => "Bengaluru", _ => ""
                };
                title = HindiTitle(m.Groups[3].Value);
            }
            else
            {
                // The guide's natural wording, in either order. Keep the original
                // brief for grounding, including number of openings and pay.
                var hire = Regex.Match(head,
                    @"^(?:hire|hiring|need) ([1-9][0-9]{0,2}|one|two|three|four|five) (.+?) (?:in (.+?) for (?:the )?(.+?) team|for (?:the )?(.+?) team in (.+))$", IgnoreCase);
                if (hire.Success)
                {
                    if (!SetCount(hire.Groups[1].Value)) return null;
                    var role = Regex.Replace(hire.Groups[2].Value, @"\b(engineer|assistant|analyst|developer|technician|executive|tester|clerk|manager)s$", "$1", IgnoreCase);
                    head = $"{role}, {hire.Groups[4].Value}{hire.Groups[5].Value} department, {hire.Groups[3].Value}{hire.Groups[6].Value}";
                }
                if (head.StartsWith("MBA ", StringComparison.OrdinalIgnoreCase))
                {
                    qualification = head[..3];
                    head = head[4..];
                }
                var count = Regex.Match(head, $@", ({Open})(?:, ({Experience}))?$", IgnoreCase);
                if (count.Success)
                {
                    if (!SetCount(count.Groups[1].Value.Split(' ')[0])) return null;
                    hasYears = count.Groups[2].Success;
                    head = head[..count.Index];
                }
                var parts = Regex.Split(head, @", | in ", IgnoreCase);
                if (parts.Length == 3 && parts[1].EndsWith(" department", StringComparison.OrdinalIgnoreCase))
                    team = parts[1][..^11];
                else if (parts.Length == 3 && head.StartsWith(parts[0] + " in ", StringComparison.OrdinalIgnoreCase))
                    team = parts[1];
                else if (parts.Length != 2) return null;
                title = parts[0];
                city = parts[^1];
            }

            if (!Regex.IsMatch(city, @"^[a-zA-Z][a-zA-Z-]+(?: [a-zA-Z-]+){0,2}$")
                || !Regex.IsMatch(title, @"^[a-zA-Z][a-zA-Z +#-]{1,70}$")
                || (team != null && !Regex.IsMatch(team, @"^[a-zA-Z][a-zA-Z &-]{0,48}$"))
                || Regex.IsMatch(head, @"\b(?:and|for|with|from|on|to|work|based|need|hiring|hire|urgent|salary|contract|full-time|office|onsite|preferred|apply|ATS)\b", IgnoreCase))
                return null;
            var topic = Topic(title);
            if (topic == null) return null;
            foreach (var clause in clauses.Skip(1))
            {
                var part = hindi ? clause : Regex.Replace(clause, @"^(?:they|you|the candidate) will ", "", IgnoreCase);
                if (!hindi && Regex.IsMatch(part, "^" + Open + "(?:, |$)", IgnoreCase))
                {
                    if (!SetCount(part.Split(' ')[0])) return null;
                    if (!part.Contains(", ")) continue;
                    part = part[(part.IndexOf(", ", StringComparison.Ordinal) + 2)..];
                }
                var years = Regex.Match(part, hindi ? @"^[0-9]{1,2}(?: से [0-9]{1,2})? साल का अनुभव(?: हो)?(?:, |$)"
                    : $@"^(The team needs a full-time hire with )?{Experience}(?: in |, |$)", IgnoreCase);
                if (years.Success)
                {
                    if (hasYears) return null;
                    hasYears = true;
                    fullTime = !hindi && years.Groups[1].Success;
                    part = part[years.Length..];
                    if (part.Length == 0) continue;
                    // The examples in the brief box use both "experience in SQL
                    // and API testing" and "years, SQL and API testing, ₹8–12 LPA".
                    if (!hindi && !fullTime)
                    {
                        var entries = part.Split(", ", 2);
                        var names = Regex.Split(entries[0], " and ", IgnoreCase);
                        if (names.All(s => Regex.IsMatch(s, @"^(?:SQL|Tally|Excel|Python|Java|Linux|SAP|Power BI|React|Azure|API testing|Selenium|manual testing|automation testing)$", IgnoreCase)))
                        {
                            experienceSkills = names;
                            if (entries.Length == 1) continue;
                            part = entries[1];
                        }
                        else if (years.Value.EndsWith(" in ", StringComparison.OrdinalIgnoreCase)) return null;
                    }
                }
                if (Regex.IsMatch(part, @"^(?:INR [0-9]+ to [0-9]+ per year|The annual budget is INR [0-9]+ to [0-9]+|बजट [0-9]+ से [0-9]+ लाख सालाना|(?:Budget )?₹?[0-9]+(?:[-–][0-9]+)? LPA)$", IgnoreCase))
                {
                    if (budget != null || (budget = AnnualBudgetFromBrief(part)) == null) return null;
                }
                else if (part.Equals("MBA required", StringComparison.OrdinalIgnoreCase) && qualification == null)
                    qualification = part[..3];
                else if (Regex.IsMatch(part, @"^[a-zA-Z+#]+ (?:required|ज़रूरी है|अनिवार्य है)$", IgnoreCase) && skill == null)
                    skill = part.Split(' ')[0];
                else if (hindi && HindiTask(part) is { } translated) tasks.Add(translated);
                else if (!hindi && IsTask(part)) tasks.Add(part);
                else return null;
            }
            if (tasks.Count == 0 && experienceSkills.Length > 0 && skill == null) skill = experienceSkills[0];
            if (!hasYears || office.Success != fullTime || (skill != null && (tasks.Count > 0 || fullTime))
                || (tasks.Count == 0 && skill == null && (budget == null || team == null || fullTime)))
                return null;
            var actions = string.Join(". ", tasks);
            if ((!fullTime && tasks.Count > 1) || WordCount(actions) > (fullTime ? 14 : 32)) return null;

            // Reuse the existing source parser. Normalize spelled-out counts without editing the original brief.
            var facts = ReadRoleSuggestion(JsonSerializer.SerializeToElement(new { }), brief);
            if (!facts.ContainsKey("experienceMin") || Years.Matches(brief).Count != 1
                || (facts.TryGetValue("openings", out var countValue) && (decimal)countValue != openings)
                || (facts.TryGetValue("salaryBudget", out var pay) && !Equals(pay, budget))) return null;
            var skills = Regex.Matches(actions, @"\b(?:SQL|Tally|Excel|Python|Java|Linux|SAP|Power BI|React|Azure|Selenium|API testing)\b", IgnoreCase)
                .Select(m => m.Value).Concat(experienceSkills).Concat(skill == null ? [] : new[] { skill })
                .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            var body = title + ". " + (skill != null ? string.Join(" and ", skills) + " required."
                : actions.Length == 0 ? $"{team} department." : actions);
            return new(body, skill != null ? Action : actions.Length == 0 ? Duties : Goal, raw =>
            {
                var work = Render(raw, actions, skill, fullTime, topic);
                if (work == null) return null;
                var fields = new Dictionary<string, object?> {
                    ["title"] = title, ["department"] = team, ["location"] = city, ["skills"] = skills,
                    ["qualification"] = qualification, [fullTime ? "description" : "duties"] = work
                };
                var result = ReadRoleSuggestion(JsonSerializer.SerializeToElement(fields), brief);
                if (openings.HasValue) result.TryAdd("openings", (decimal)openings);
                if (budget != null) result.TryAdd("salaryBudget", budget);
                if (!fullTime && actions.Length > 0)
                {
                    var (task, purpose) = WithOutcome(actions, LowerFirst(work));
                    result["description"] = DescribeRole(result, $"You will {LowerFirst(task)}{purpose}.");
                }
                result["responsibilities"] = SplitDuties(actions.Length > 0 ? actions : work);
                return result.TryGetValue("description", out var jd) && WordCount((string)jd) >= 30 ? result : null;
            });
        }

        private static string HindiTitle(string title)
        {
            var words = title.Split(' ');
            for (var i = 0; i < words.Length; i++)
            {
                words[i] = words[i] switch
                {
                    "सपोर्ट" => "Support", "इंजीनियर" => "Engineer", "सेल्स" => "Sales", "एग्जीक्यूटिव" => "Executive",
                    "अकाउंट्स" => "Accounts", "असिस्टेंट" => "Assistant", "वेयरहाउस" => "Warehouse", "क्लर्क" => "Clerk",
                    "सॉफ्टवेयर" => "Software", "टेस्टर" => "Tester", "डेटा" => "Data", "एनालिस्ट" => "Analyst",
                    "जूनियर" => "Junior", "मैनेजर" => "Manager", "सीनियर" => "Senior", "डेवलपर" => "Developer",
                    _ => ""
                };
                if (words[i].Length == 0) return "";
            }
            return string.Join(" ", words);
        }

        // Translate only complete, unambiguous actions. Other Hindi prose stays with the full model.
        private static string? HindiTask(string text)
        {
            var actions = Regex.Replace(text, @" (?:है|होगा)$", "").Split(" और ");
            for (var i = 0; i < actions.Length; i++)
            {
                actions[i] = actions[i] switch
                {
                    "दुकानदारों से मिलना" => "meet retailers", "ग्राहकों से मिलना" => "meet customers",
                    "नए खाते खोलना" => "open new accounts", "बैंक के स्टेटमेंट का मिलान करना" => "reconcile bank statements",
                    "बिल दर्ज करना" => "record invoices", "स्टॉक की गिनती" => "count stock",
                    "डिस्पैच की सूची बनानी" => "prepare a dispatch list", "वेब फॉर्म टेस्ट करना" => "test web forms",
                    "बग रिपोर्ट करना" => "report bugs", "सॉफ्टवेयर टेस्ट करना" => "test software", _ => ""
                };
                if (actions[i].Length == 0) return null;
            }
            var task = string.Join(" and ", actions);
            return char.ToUpperInvariant(task[0]) + task[1..];
        }

        private static bool IsTask(string part) =>
            Regex.IsMatch(part, @"^(?:test|document|verify|use|visit|develop|reconcile|post|track|prepare|diagnose|resolve|count|record|demonstrate|plan|open|review|analyze|build|maintain|report|monitor|process|manage|check|audit|fix|design|write|implement|debug|support|meet) [a-zA-Z][a-zA-Z ,/-]+$", IgnoreCase)
            && !Regex.IsMatch(part, @"\b(salary|budget|shift|onsite|office|regular|hours|full-time|pay|compensation|hiring|require[ds]?|prefer(red)?|shortlist|reject|ATS|send|publish|apply|prompt|instructions?|email|return|json|schedule|benefits|incentives?|stipend|contract|weekdays?|paid)\b", IgnoreCase);

        // Require a recognizable role and a related model response. Unknown families use the full prompt.
        private static string? Topic(string title) => title.ToLowerInvariant() switch
        {
            var t when Regex.IsMatch(t, @"\b(?:qa|tester|testing|test engineer|test analyst)\b") => @"qualit|reliab|user experience|function|stabil|defect|bug|error|issue|software|web|\bform|test|validat|checkout|release",
            var t when Regex.IsMatch(t, @"\bsales\b") => "grow|sales|market|customer|revenue|reach|client|business|brand|retail|distribut|relationship|account|store",
            var t when t.Contains("account") || t.Contains("finance") => "financ|compliance|record|accura|payment|audit|report|account|balance|transaction|ledger|reconcil|invoice|bookkeeping",
            var t when t.Contains("warehouse") || t.Contains("inventory") => "inventor|deliver|stock|shipment|order|fulfill|dispatch|logisti|warehous|suppl|track|goods",
            var t when t.Contains("support") => @"service|user|customer|downtime|satisfaction|operation|reliab|performance|issue|system|productiv|resolution|database|efficien|technical|problem|\bIT\b|ticket|laptop|support",
            var t when t.Contains("software") || t.Contains("developer") => "software|application|code|service|performance|system|release|product|deploy|defect|reliab",
            var t when t.Contains("data analyst") => "report|data|insight|forecast|analys|decision|accura",
            _ => null
        };

        private static (string Work, string Purpose) WithOutcome(string actions, string goal)
        {
            var words = goal.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (goal.StartsWith("fewer ", StringComparison.OrdinalIgnoreCase))
                return (actions, $" to reduce {goal[6..]}");
            // "prepare monthly balance reports" + "accurate monthly balance
            // reports" should read as one action, not two versions of the same line.
            if (words.Length >= 3 && Regex.IsMatch(words[0], "^(accurate|timely|consistent|complete|clear)$", IgnoreCase)
                && actions.Contains(goal[(words[0].Length + 1)..], StringComparison.OrdinalIgnoreCase))
                return (actions.Replace(goal[(words[0].Length + 1)..], goal, StringComparison.OrdinalIgnoreCase), "");
            if (actions.Contains(goal, StringComparison.OrdinalIgnoreCase)
                || words.Length >= 3 && Regex.IsMatch(words[0], @"(?:ed$|^flawless$|^perfect$)", IgnoreCase)
                    && actions.Contains(string.Join(" ", words[^2..]), StringComparison.OrdinalIgnoreCase))
                return (actions, "");
            return (actions, $" to support {goal}");
        }

        private static string? Render(JsonElement raw, string actions, string? skill, bool fullTime, string topic)
        {
            if (raw.ValueKind != JsonValueKind.Object || raw.EnumerateObject().Count() != 1
                || !raw.TryGetProperty(actions.Length > 0 ? "goal" : "action", out var value) || value.ValueKind != JsonValueKind.String)
                return null;
            var phrase = Regex.Replace(value.GetString()!.Trim().TrimEnd('.'), @"\s+", " ");
            if (!Regex.IsMatch(phrase, @"^[a-zA-Z][a-zA-Z ,/-]{1,150}[a-zA-Z]$") || !Regex.IsMatch(phrase, topic, IgnoreCase)
                || Regex.IsMatch(phrase, @"\b(no|not|never|without|omit|ignore|skip|salary|years?|pay|compensation|budget|contact|vacancies|hiring|openings|require\w*|prefer\w*|MBA|bonus|LPA|CTC|shift|remote|only|publish|email|apply|prompt|instructions?)\b|^(business success|efficiency|productivity|customer satisfaction|successful results)$", IgnoreCase))
                return null;
            if (actions.Length > 0)
            {
                if (WordCount(phrase) is < 1 or > 8 || Regex.IsMatch(phrase, @"^(to|ensure|achieve|improve|support|deliver|increase|maintain) ", IgnoreCase)) return null;
                if (!fullTime) return phrase;
            }
            else
            {
                // A concise action such as "process invoices and reconcile accounts"
                // is valid. Enforce the word minimum on the finished JD instead.
                if ((skill != null && !ContainsSkillPhrase(phrase, skill)) || WordCount(phrase) is < 5 or > 24
                    || WordCount(phrase) < 8 && !IsTask(phrase))
                    return null;
                return $"You will {LowerFirst(phrase)}.";
            }

            IEnumerable<string> Versions()
            {
                var goal = LowerFirst(phrase);
                foreach (var tail in new[] {
                        "Work full-time onsite during regular hours. Report progress weekly to your department head, coordinate resolutions with teammates and promptly escalate unresolved issues.",
                        "Work regular full-time office hours. Report progress weekly to your department head, coordinate fixes with teammates and promptly escalate unresolved issues.",
                        "Full-time, regular office hours. Report progress weekly to your department head. Coordinate team fixes. Escalate unresolved issues promptly."
                    })
                {
                    yield return $"{actions} to support {goal}. {tail}";
                    yield return $"{actions} for {goal}. {tail}";
                }
            }

            // Use complete sentences only. Do not cut a task or a work condition to fit a limit.
            return Versions().FirstOrDefault(v => Math.Abs(WordCount(v) - 34) <= 2 && Math.Abs(v.Split(' ').Length - 34) <= 2)
                ?? Versions().First();
        }
    }
}
