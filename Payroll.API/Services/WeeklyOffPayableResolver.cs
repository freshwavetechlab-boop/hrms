using System.Text.Json;
using Payroll.API.Models;

namespace Payroll.API.Services;

public sealed record WeeklyOffAttendanceDay(int EmployeeId, DateTime Date, string Status, decimal PayableValue);
public sealed record WeeklyOffResolvedDay(int EmployeeId, DateTime Date, string Status, decimal PayableValue,
    string? RuleVersionId, int? RuleVersionNumber, string Reason, bool Pending, string WorkWeek)
{
    public DateTime? PreviousWorkingDate { get; init; }
    public DateTime? NextWorkingDate { get; init; }
    public string WorkWeekConfig { get; init; } = "";
}

/// <summary>Pure date-based entitlement calculation. No punches/statuses or historical definitions are rewritten.</summary>
public static class WeeklyOffPayableResolver
{
    public static readonly IReadOnlySet<string> Modes = new HashSet<string>(StringComparer.Ordinal)
        { "Paid", "Unpaid", "BothAdjacentAbsent", "EitherAdjacentAbsent" };

    public static string? ValidatePublication(IReadOnlyList<WeeklyOffRuleVersion> versions, PublishWeeklyOffRuleRequest request)
    {
        var latest = versions.OrderByDescending(v => v.VersionNumber).FirstOrDefault();
        if (request.ExpectedLatestVersion != (latest?.VersionNumber ?? 0)) return "Weekly-off rules changed. Refresh the history before saving a new version.";
        if (latest is not null && request.EffectiveFrom.Date <= latest.EffectiveFrom.Date)
            return "A new version must start after the latest published effective date. Published history cannot be edited.";
        return null;
    }

    public static WeeklyOffRuleVersion? ResolveVersion(IEnumerable<WeeklyOffRuleVersion> versions, DateTime date) =>
        versions.Where(v => v.EffectiveFrom.Date <= date.Date).OrderByDescending(v => v.EffectiveFrom).ThenByDescending(v => v.VersionNumber).FirstOrDefault();

    internal static bool IsAffectedByChange(WeeklyOffResolvedDay day, DateTime from, DateTime to)
    {
        bool Changed(DateTime? date) => date is not null && date.Value.Date >= from.Date && date.Value.Date <= to.Date;
        return day.RuleVersionId is not null && day.Status.Equals("WO", StringComparison.OrdinalIgnoreCase)
            && (Changed(day.Date) || Changed(day.PreviousWorkingDate) || Changed(day.NextWorkingDate));
    }

    public static IReadOnlyList<WeeklyOffResolvedDay> Resolve(IEnumerable<WeeklyOffAttendanceDay> source,
        IReadOnlyList<WeeklyOffRuleVersion> versions, string workWeek, string? workWeekConfig,
        IReadOnlySet<string> unpaidLeaveCodes, DateTime from, DateTime to)
    {
        var days = source.GroupBy(d => d.Date.Date).ToDictionary(g => g.Key, g => g.Last());
        var orderedVersions = versions.OrderByDescending(v => v.EffectiveFrom).ThenByDescending(v => v.VersionNumber).ToArray();
        var calendars = new Dictionary<string, AttendanceWorkWeek>(StringComparer.Ordinal);
        return days.Values.Where(d => d.Date.Date >= from.Date && d.Date.Date <= to.Date).OrderBy(d => d.Date)
            .Select(day => ResolveDay(day)).ToArray();

        WeeklyOffResolvedDay ResolveDay(WeeklyOffAttendanceDay day)
        {
            var date = day.Date.Date;
            var version = orderedVersions.FirstOrDefault(v => v.EffectiveFrom.Date <= date);
            var config = version is not null && version.WorkWeekConfigs.TryGetValue(workWeek, out var frozen) ? frozen : workWeekConfig;
            DateTime? before = null, after = null;
            WeeklyOffResolvedDay Result(decimal value, string reason, bool pending = false) =>
                new(day.EmployeeId, date, day.Status, value, version?.VersionId, version?.VersionNumber, reason, pending, workWeek)
                { PreviousWorkingDate = before, NextWorkingDate = after, WorkWeekConfig = config ?? "" };
            if (day.Status.Equals("H", StringComparison.OrdinalIgnoreCase)) return Result(1, "Holiday: existing paid treatment");
            if (!day.Status.Equals("WO", StringComparison.OrdinalIgnoreCase)) return Result(day.PayableValue, "Recorded attendance");
            if (version is null || version.Mode == "Paid") return Result(1, version is null ? "Legacy paid weekly off" : "Paid weekly off");
            if (version.Mode == "Unpaid") return Result(0, "Unpaid weekly-off rule");
            var calendarKey = config ?? "";
            if (!calendars.TryGetValue(calendarKey, out var calendar)) calendars[calendarKey] = calendar = new AttendanceWorkWeek(workWeek, config);
            if (!calendar.IsConfigured || calendar.IsWorking(date)) return Result(1, "Weekly-off calendar does not identify this date; review required", true);
            before = Neighbor(-1);
            after = Neighbor(1);
            var left = Absent(before);
            var right = Absent(after);
            var denies = version.Mode == "BothAdjacentAbsent" ? left == true && right == true : left == true || right == true;
            if (denies) return Result(0, $"{version.Mode}: {before:yyyy-MM-dd} / {after:yyyy-MM-dd}");
            var unresolved = version.Mode == "BothAdjacentAbsent" ? left != false && right != false : left is null || right is null;
            return Result(1, unresolved ? "Adjacent attendance is missing; absence was not assumed" : "Weekly off remains payable", unresolved);

            DateTime? Neighbor(int direction)
            {
                for (var offset = 1; offset <= 31; offset++)
                {
                    var candidate = date.AddDays(direction * offset);
                    if (calendar.IsWorking(candidate)) return candidate;
                }
                return null;
            }
            bool? Absent(DateTime? neighbor)
            {
                if (neighbor is null || !days.TryGetValue(neighbor.Value, out var row)) return null;
                if (row.Status.Equals("A", StringComparison.OrdinalIgnoreCase) || row.Status.Equals("Absent", StringComparison.OrdinalIgnoreCase)) return true;
                if (unpaidLeaveCodes.Contains(row.Status) || row.Status.Equals("LWP", StringComparison.OrdinalIgnoreCase) || row.Status.Equals("LOP", StringComparison.OrdinalIgnoreCase)) return row.PayableValue <= 0;
                // Unknown status/missing punches are not evidence of an absence. Paid leave and half days are not absent.
                return string.IsNullOrWhiteSpace(row.Status) ? null : false;
            }
        }
    }
}

public sealed class AttendanceWorkWeek
{
    private readonly HashSet<int>? _workingDays;
    private readonly HashSet<int> _offSaturdays = [];
    private readonly string _label;
    public bool IsConfigured => _workingDays is not null || IsStandardWorking(DayOfWeek.Sunday, 1) is not null;
    public AttendanceWorkWeek(string label, string? configJson)
    {
        _label = string.Join(" ", (label ?? "").Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)).ToLowerInvariant();
        if (string.IsNullOrWhiteSpace(configJson)) return;
        try
        {
            using var json = JsonDocument.Parse(configJson);
            if (json.RootElement.ValueKind != JsonValueKind.Object) return;
            if (json.RootElement.TryGetProperty("workingDays", out var working) && working.ValueKind == JsonValueKind.Array)
            {
                var entries = working.EnumerateArray().ToArray();
                if (entries.All(x => x.ValueKind == JsonValueKind.Number && x.TryGetInt32(out var value) && value is >= 0 and <= 6))
                    _workingDays = entries.Select(x => x.GetInt32()).ToHashSet();
            }
            if (json.RootElement.TryGetProperty("offSaturdays", out var off) && off.ValueKind == JsonValueKind.Array)
                _offSaturdays = off.EnumerateArray().Where(x => x.ValueKind == JsonValueKind.Number && x.TryGetInt32(out _)).Select(x => x.GetInt32()).Where(x => x is >= 1 and <= 5).ToHashSet();
        }
        catch (JsonException) { }
    }
    public bool IsWorking(DateTime date)
    {
        var saturday = (date.Day + 6) / 7;
        return _workingDays is not null
            ? _workingDays.Contains((int)date.DayOfWeek) && (date.DayOfWeek != DayOfWeek.Saturday || !_offSaturdays.Contains(saturday))
            : IsStandardWorking(date.DayOfWeek, saturday) ?? true;
    }

    private bool? IsStandardWorking(DayOfWeek day, int saturday) => _label switch
    {
        "all days" or "no fixed weekly off" => true,
        "monday - saturday" or "sunday off" => day != DayOfWeek.Sunday,
        "monday off" => day != DayOfWeek.Monday,
        "tuesday off" => day != DayOfWeek.Tuesday,
        "wednesday off" => day != DayOfWeek.Wednesday,
        "thursday off" => day != DayOfWeek.Thursday,
        "friday off" => day != DayOfWeek.Friday,
        "saturday off" => day != DayOfWeek.Saturday,
        "monday - friday" or "saturday-sunday off" or "sun, sat off" or "sat, sun off" => day is not (DayOfWeek.Saturday or DayOfWeek.Sunday),
        "friday-saturday off" => day is not (DayOfWeek.Friday or DayOfWeek.Saturday),
        "thursday-friday off" => day is not (DayOfWeek.Thursday or DayOfWeek.Friday),
        "sunday-monday off" => day is not (DayOfWeek.Sunday or DayOfWeek.Monday),
        "only 2nd saturday off" => day != DayOfWeek.Saturday || saturday != 2,
        "first saturday + sunday off" => WorkingWithSaturdayOff(day, saturday == 1),
        "second saturday + sunday off" or "sunday + 2nd saturday off" => WorkingWithSaturdayOff(day, saturday == 2),
        "third saturday + sunday off" => WorkingWithSaturdayOff(day, saturday == 3),
        "fourth saturday + sunday off" => WorkingWithSaturdayOff(day, saturday == 4),
        "fifth saturday + sunday off" => WorkingWithSaturdayOff(day, saturday == 5),
        "first & third saturday + sunday off" => WorkingWithSaturdayOff(day, saturday is 1 or 3),
        "alternate saturday + sunday off" or "second & fourth saturday + sunday off" or "sunday + 2nd/4th saturday off" => WorkingWithSaturdayOff(day, saturday is 2 or 4),
        "first, third & fifth saturday + sunday off" => WorkingWithSaturdayOff(day, saturday is 1 or 3 or 5),
        "first to fourth saturday + sunday off" => WorkingWithSaturdayOff(day, saturday is >= 1 and <= 4),
        _ => null
    };

    private static bool WorkingWithSaturdayOff(DayOfWeek day, bool saturdayOff) =>
        day != DayOfWeek.Sunday && (day != DayOfWeek.Saturday || !saturdayOff);
}
