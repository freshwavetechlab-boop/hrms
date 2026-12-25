using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class EmployeeProRata
{
    // Employee-wide, by stable component ID. Null marks a return to template inheritance.
    private const string Key = "earningProRata";

    internal static void Validate(IReadOnlyList<EmployeeProRataChange> changes)
    {
        if (changes.Count > 100) throw new InvalidOperationException("Too many pro rata changes.");
        var touched = new HashSet<(string, string)>();
        foreach (var change in changes)
            if (change is null || !long.TryParse(change.ComponentId, NumberStyles.None, CultureInfo.InvariantCulture, out var id)
                || id <= 0 || change.ComponentId != id.ToString(CultureInfo.InvariantCulture)
                || !DateOnly.TryParseExact(change.FromMonth + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _)
                || !touched.Add((change.ComponentId, change.FromMonth)))
                throw new InvalidOperationException("Choose a valid earning and effective payroll month once per change.");
    }

    internal static void Copy(JsonObject target, JsonObject saved, IReadOnlyList<EmployeeProRataChange>? changes = null)
    {
        var history = saved[Key]?.DeepClone() as JsonObject ?? new();
        target.Remove(Key);
        if (changes is not null)
        {
            Validate(changes);
            foreach (var change in changes)
            {
                if (history[change.ComponentId] is not JsonObject months)
                    history[change.ComponentId] = months = new JsonObject();
                months[change.FromMonth] = change.Enabled;
            }
        }
        if (history.Count > 0) target[Key] = history;
    }

    internal static Dictionary<string, bool>? Read(string? json, string month)
    {
        if (json?.Contains(Key, StringComparison.Ordinal) != true) return null;
        try
        {
            if (JsonNode.Parse(json)?[Key] is not JsonObject history) return null;
            Dictionary<string, bool>? result = null;
            foreach (var (id, timeline) in history)
            {
                if (timeline is not JsonObject months) continue;
                var from = months.Select(x => x.Key).Where(m => string.CompareOrdinal(m, month) <= 0).Max(StringComparer.Ordinal);
                if (from is not null && months[from] is JsonValue value && value.TryGetValue<bool>(out var enabled))
                    (result ??= new())[id] = enabled;
            }
            return result;
        }
        catch (JsonException) { throw new InvalidOperationException("Review the employee's saved pro rata settings."); }
    }
}
