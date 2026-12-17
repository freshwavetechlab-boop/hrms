using System.Text.Json;
using System.Text.Json.Nodes;

namespace Payroll.API.Services;

internal static class EmployeeStatutorySelections
{
    internal const string Key = "statutoryDeductions";
    internal const string ExclusionSource = "Statutory deduction is off in Employee Master";

    internal static IReadOnlySet<string> Excluded(string? personalJson)
    {
        if (personalJson is null || !personalJson.Contains(Key, StringComparison.Ordinal)) return new HashSet<string>();
        try
        {
            return JsonNode.Parse(personalJson) is JsonObject root && root[Key] is JsonObject selections
                ? selections.Where(entry => entry.Value is JsonValue value && value.TryGetValue<bool>(out var included) && !included)
                    .Select(entry => entry.Key).ToHashSet(StringComparer.Ordinal)
                : new HashSet<string>();
        }
        catch (JsonException) { return new HashSet<string>(); }
    }

    internal static void Copy(JsonObject destination, JsonObject saved, IReadOnlyDictionary<string, bool>? changes = null)
    {
        var updated = saved[Key]?.DeepClone() as JsonObject ?? new JsonObject();
        if (changes is not null)
            foreach (var (componentId, included) in changes)
                updated[componentId] = included;
        if (updated.Count > 0) destination[Key] = updated;
        else destination.Remove(Key);
        const string optionalKey = "optionalStatutoryDeductions";
        if (saved[optionalKey] is JsonArray optional) destination[optionalKey] = optional.DeepClone();
        else destination.Remove(optionalKey);
    }

    internal static string? EmployerType(string employeeType) => employeeType switch
    {
        "PF Employee" => "PF Employer",
        "ESI Employee" => "ESI Employer",
        "LWF Employee" => "LWF Employer",
        "NPS Employee" => "NPS Employer",
        _ => null
    };
}
