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
        private const string Duties = "English job JSON. Only field: action. Three distinct hands-on duties in one string separated by semicolons. Verb + concrete work item, 5-7 words each. Use stated skills. No numbers or new tools.";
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
                    var role = Regex.Replace(hire.Groups[2].Value, @"\b(engineer|assistant|analyst|developer|technician|executive|tester|clerk|manager|coordinator|specialist|officer|recruiter|designer|accountant)s$", "$1", IgnoreCase);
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
            var profile = ProfileFor(title);
            if (profile == null) return null;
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
            if (WordCount(actions) > (fullTime ? 14 : 65)) return null;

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
            // Keep the system instruction stable across jobs. Send the role goal
            // as context only when no work was supplied, never as a requirement.
            if (actions.Length == 0 && team != null) body += $" Goal: {profile.Focus}.";
            var instruction = actions.Length > 0 ? Goal : Duties;
            return new(body, instruction, raw =>
            {
                var work = Render(raw, actions, skill, fullTime, profile.Topic);
                if (work == null) return null;
                var fields = new Dictionary<string, object?> {
                    ["title"] = title, ["department"] = team, ["location"] = city, ["skills"] = skills,
                    ["qualification"] = qualification
                };
                var result = ReadRoleSuggestion(JsonSerializer.SerializeToElement(fields), brief);
                if (openings.HasValue) result.TryAdd("openings", (decimal)openings);
                if (budget != null) result.TryAdd("salaryBudget", budget);
                var duties = actions.Length > 0 ? SplitDuties(actions)
                    : SplitDuties(work).Select(Imperative).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
                if (duties.Length == 0) return null;
                result["responsibilities"] = duties;
                if (fullTime) result["description"] = work;
                else if (actions.Length > 0)
                {
                    var source = tasks.Count == 1 ? actions : JoinTasks(tasks);
                    var (task, purpose) = WithOutcome(source, LowerFirst(work));
                    result["description"] = DescribeRole(result, $"You will {LowerFirst(task)}{purpose}.",
                        purpose.Length == 0 ? profile.Purpose : "");
                }
                else
                {
                    // The overview explains why the role exists. Keep the complete
                    // model-generated task list separately for the JD editor.
                    var overview = JoinTasks(duties.Take(WordCount(duties[0]) < 7 ? 2 : 1).ToArray());
                    result["description"] = DescribeRole(result, $"You will {overview}.", profile.Purpose);
                }
                return result.TryGetValue("description", out var jd) && WordCount((string)jd) >= 30 ? result : null;
            });
        }

        // The model sometimes uses "conducts interviews" after a singular title.
        // Change only known leading verbs, never product names or the user's text.
        private static string Imperative(string line)
        {
            int firstSpace = line.IndexOf(' ');
            if (firstSpace < 3 || IsAction(line)) return line;
            var word = line[..firstSpace];
            if (!word.EndsWith('s')) return line;
            foreach (var verb in new[] { word[..^1], word[..^2], word[..^3] + "y" })
                if (IsAction(verb + " ")) return verb + line[firstSpace..];
            return line;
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
            IsAction(part) && Regex.IsMatch(part, @"^[a-zA-Z][a-zA-Z ,/-]+$", IgnoreCase)
            && !Regex.IsMatch(part, @"\b(salary|budget|shift|onsite|office|regular|hours|full-time|pay|compensation|hiring|require[ds]?|prefer(red)?|shortlist|reject|ATS|send|publish|apply|prompt|instructions?|email|return|json|schedule|benefits|incentives?|stipend|contract|weekdays?|paid)\b", IgnoreCase);

        // Guide one short generation with the type of work. Never infer hiring
        // conditions, eligibility or ATS criteria from the occupational context.
        private sealed record RoleProfile(string Topic, string Focus, string Purpose);

        private static RoleProfile? ProfileFor(string title) => title.ToLowerInvariant() switch
        {
            var t when t.Contains("product data analyst") => new(
                "data|insight|metric|dashboard|report|analys|retention|conversion|activation|engagement|usage|adoption|churn|funnel",
                "product adoption",
                "Your analysis will help the product team see where people stop using a feature and which changes are worth testing."),
            var t when t.Contains("data analyst") || t.Contains("business intelligence") => new(
                "report|data|insight|forecast|analys|decision|accura|dashboard|trend|metric",
                "reliable business reporting",
                "Your findings will help colleagues distinguish a change in business performance from a gap in the underlying data."),
            var t when Regex.IsMatch(t, @"\b(?:qa|tester|testing|test engineer|test analyst)\b") => new(
                @"qualit|reliab|user experience|function|stabil|defect|bug|error|issue|software|web|\bform|test|validat|checkout|release|regression",
                "release quality",
                "Your findings will help developers reproduce failures and decide which issues need fixing before a release."),
            var t when Regex.IsMatch(t, @"\bsales\b|account manager|business development") => new(
                "grow|sales|market|customer|revenue|reach|client|business|brand|retail|distribut|relationship|account|store|lead|prospect|conversion|order|buyer|territor|quota",
                "territory growth",
                "Your conversations with buyers will help the team understand what each customer needs and agree on the next step for each opportunity."),
            var t when t.Contains("account") || t.Contains("financ") => new(
                "financ|compliance|record|accura|payment|audit|report|account|balance|transaction|ledger|reconcil|invoice|bookkeeping",
                "accurate financial records",
                "Your work will help the team trace balances back to source documents and resolve discrepancies before the books close."),
            var t when t.Contains("warehouse") || t.Contains("inventory") => new(
                "inventor|deliver|stock|shipment|order|fulfill|dispatch|logisti|warehous|suppl|track|goods",
                "stock accuracy",
                "The dispatch team will use your records to check what is available and spot shortages before orders leave the warehouse."),
            var t when t.Contains("customer support") || t.Contains("customer service") => new(
                "customer|client|service|ticket|resol|complaint|inquir|quer|satisf|response",
                "customer issue resolution",
                "Customers should know what happens next, and the team taking over an unresolved case should have a clear history."),
            var t when t.Contains("support") || t.Contains("help desk") => new(
                @"service|user|customer|downtime|satisfaction|operation|reliab|performance|issue|system|productiv|resolution|database|efficien|technical|problem|\bIT\b|ticket|laptop|support|network|hardware|troubleshoot|incident",
                "service reliability",
                "The goal is to get users back to work and give the team a clear record of what went wrong and how to fix it."),
            var t when t.Contains("software") || t.Contains("developer") => new(
                @"software|application|code|service|performance|system|release|product|deploy|defect|reliab|\bapi|test|debug|feature",
                "reliable releases",
                "Your work will help the team ship changes that solve user problems without breaking existing features."),
            var t when t.Contains("procurement") || t.Contains("purchasing") => new(
                "purchas|procure|suppl|vendor|contract|order|cost|deliver|quote|sourcing|saving",
                "supply continuity",
                "Your comparisons will help teams choose suppliers and spot potential delays before they affect planned work."),
            var t when t.Contains("marketing") => new(
                "market|audience|campaign|engagement|traffic|lead|conversion|reach|brand|social media|content|channel",
                "campaign performance",
                "Your findings will show which campaigns reach the right audience and where to focus the next round of outreach."),
            var t when Regex.IsMatch(t, @"\bhr\b|human resources|talent acquisition|recruit") => new(
                "candidate|employee|onboarding|recruit|interview|applicant|hire|personnel|resume|induction|workforce",
                "employee experience",
                "Your work will give candidates and employees a clear point of contact and help the team spot recurring issues in the employee experience."),
            _ => null
        };

        private static (string Work, string Purpose) WithOutcome(string actions, string goal)
        {
            var words = goal.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (goal.StartsWith("fewer ", StringComparison.OrdinalIgnoreCase))
                return (actions, $" to reduce {goal[6..]}");
            if (words.Length >= 3 && words[0] is "improved" or "increased")
                return (actions, $" to {words[0][..^1]} {string.Join(" ", words[1..])}");
            if (words.Length >= 3 && words[0] == "expanded")
                return (actions, $" to expand the {string.Join(" ", words[1..])}");
            // "prepare monthly balance reports" + "accurate monthly balance
            // reports" should read as one action, not two versions of the same line.
            if (words.Length >= 3 && Regex.IsMatch(words[0], "^(accurate|timely|consistent|complete|clear)$", IgnoreCase)
                && actions.Contains(goal[(words[0].Length + 1)..], StringComparison.OrdinalIgnoreCase))
                return (actions.Replace(goal[(words[0].Length + 1)..], goal, StringComparison.OrdinalIgnoreCase), "");
            if (actions.Contains(goal, StringComparison.OrdinalIgnoreCase)
                || words.Length >= 3 && Regex.IsMatch(words[0], @"(?:ed$|^flawless$|^perfect$)", IgnoreCase)
                    && actions.Contains(string.Join(" ", words[^2..]), StringComparison.OrdinalIgnoreCase))
                return (actions, "");
            // Avoid using a repeat of the task as its own reason, e.g.
            // "count stock ... inventory discrepancies ... accurate inventory counts".
            if (words.Length >= 3 && words[0] is "accurate" or "timely" or "consistent" or "clear"
                && words.Skip(1).All(w => Regex.IsMatch(actions, @"\b" + Regex.Escape(w.TrimEnd('s')) + @"s?\b", IgnoreCase)))
                return (actions, "");
            return (actions, $" to support {goal}");
        }

        // A useful outcome can be grounded in the supplied work even if the
        // job title is broader. Do not count verbs, boilerplate or substrings.
        private static bool SharesWorkTerm(string actions, string goal)
        {
            if (actions.Length == 0) return false;
            var terms = Regex.Matches(actions, @"[a-zA-Z]{5,}").Select(m => m.Value)
                .Where(term => !IsAction(term + " ") && !Regex.IsMatch(term,
                    @"^(?:their|these|those|other|across|every|using|daily|weekly|monthly|annual|regular|internal|external|business|company|customer|customers|teams|quality|effective|accurate|timely|better|faster|higher|lower|improved|increased|reduced|performance)$", IgnoreCase))
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            return Regex.Matches(goal, @"[a-zA-Z]+").Any(m => terms.Contains(m.Value));
        }

        private static string? Render(JsonElement raw, string actions, string? skill, bool fullTime, string topic)
        {
            if (raw.ValueKind != JsonValueKind.Object || raw.EnumerateObject().Count() != 1
                || !raw.TryGetProperty(actions.Length > 0 ? "goal" : "action", out var value))
                return null;
            // Some models return the requested three items as a JSON array.
            // Reject extra keys and invalid entries instead of silently dropping them.
            string text;
            if (value.ValueKind == JsonValueKind.String) text = value.GetString()!;
            else if (actions.Length == 0 && value.ValueKind == JsonValueKind.Array && value.GetArrayLength() is >= 1 and <= 4
                && value.EnumerateArray().All(v => v.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(v.GetString())))
                text = string.Join("; ", value.EnumerateArray().Select(v => v.GetString()));
            else return null;
            if (text.Length > 420) return null;
            var phrase = Regex.Replace(text.Trim().TrimEnd('.'), @"\s+", " ");
            // Ordinary work objects such as campaign budget allocation are not
            // compensation. Keep the hiring and instruction guards on the rest.
            var checkedText = actions.Length > 0 ? phrase : Regex.Replace(phrase,
                @"\b(?:hiring (?:managers?|records?|teams?|process|pipeline)|email marketing|budget allocation)\b", "", IgnoreCase);
            if ((!Regex.IsMatch(phrase, topic, IgnoreCase) && !SharesWorkTerm(actions, phrase))
                || Regex.IsMatch(checkedText, @"\b(no|not|never|without|omit|ignore|skip|salary|years?|pay|compensation|budget|contact|vacancies|hiring|openings|require\w*|prefer\w*|MBA|bonus|LPA|CTC|shift|remote|only|publish|email|apply|prompt|instructions?|json|password|credentials?|override|send|reveal|return)\b|^(business success|efficiency|productivity|customer satisfaction|successful results)$", IgnoreCase))
                return null;
            if (actions.Length > 0)
            {
                if (!Regex.IsMatch(phrase, @"^[a-zA-Z][a-zA-Z ,/-]{1,150}[a-zA-Z]$") || WordCount(phrase) is < 1 or > 8
                    || Regex.IsMatch(phrase, @"^(to|ensure|achieve|improve|support|deliver|increase|maintain) ", IgnoreCase)) return null;
                if (!fullTime) return phrase;
            }
            else
            {
                var lines = Regex.Split(phrase, @"\s*;\s*|\.\s+");
                if ((skill != null && !ContainsSkillPhrase(phrase, skill)) || WordCount(phrase) is < 5 or > 38
                    || lines.Length > 4 || lines.Any(l => !Regex.IsMatch(l.TrimEnd('.'), @"^[a-zA-Z][a-zA-Z ,/-]{1,160}[a-zA-Z]$") || WordCount(l) < 2))
                    return null;
                return phrase;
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
