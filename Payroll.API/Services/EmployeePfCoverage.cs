using System.Text.Json;
using System.Text.Json.Nodes;

namespace Payroll.API.Services;

internal static class EmployeePfCoverage
{
    private const string Key = "pfApplicable";
    private const string LegacyHistoryKey = "pfApplicabilityHistory";
    internal const string ExclusionSource = "PF Applicable is off in Employee Master";

    internal static bool IsExcluded(string? personalJson)
    {
        if (personalJson is null || (!personalJson.Contains(Key, StringComparison.Ordinal)
            && !personalJson.Contains(LegacyHistoryKey, StringComparison.Ordinal))) return false;
        try
        {
            if (JsonNode.Parse(personalJson) is not JsonObject root) return false;
            var applicable = ReadBoolean(root[Key]);
            if (applicable.HasValue) return !applicable.Value;
            // Previous saves kept this array ordered by payroll month. Its last
            // choice carries over to the single employee-wide setting.
            return root[LegacyHistoryKey] is JsonArray history && history.LastOrDefault() is JsonObject latest
                && ReadBoolean(latest["applicable"]) == false;
        }
        catch (JsonException) { return false; }
    }

    internal static void Copy(JsonObject destination, JsonObject saved, bool? change = null)
    {
        var applicable = change ?? ReadBoolean(saved[Key]);
        if (applicable.HasValue) destination[Key] = applicable.Value;
        else destination.Remove(Key);

        if (saved[LegacyHistoryKey] is JsonArray history) destination[LegacyHistoryKey] = history.DeepClone();
        else destination.Remove(LegacyHistoryKey);
    }

    private static bool? ReadBoolean(JsonNode? node) =>
        node is JsonValue value && value.TryGetValue<bool>(out var boolean) ? boolean : null;
}
