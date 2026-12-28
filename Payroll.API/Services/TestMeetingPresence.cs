using System.Text.Json;
using System.Text.Json.Nodes;
using Payroll.API.Models;

namespace Payroll.API.Services;

// Only an authoritative roster can start the clock. Scheduling, a lobby visit or a failed
// connection may issue a ticket without anyone ever entering the media room.
internal readonly record struct TestMeetingPresence(bool Close, string Configuration)
{
    private const string Marker = "testMeetingPresence";
    private static readonly TimeSpan Grace = TimeSpan.FromMinutes(2);

    internal static TestMeetingPresence Observe(string configuration, JsonElement roster, DateTime now, bool interrupted)
    {
        if (roster.ValueKind != JsonValueKind.Object || !roster.TryGetProperty("participants", out var participants)
            || participants.ValueKind != JsonValueKind.Array)
            throw new InternalInterviewException(502, "Could not verify meeting attendance. Room cleanup will retry.");

        var empty = participants.GetArrayLength() == 0;
        // Relays with an atomic last-socket timer report closure even for a short call between scans.
        if (empty && roster.TryGetProperty("closed", out var closed) && closed.ValueKind == JsonValueKind.True)
            return new(true, configuration);
        if (roster.TryGetProperty("idleTimeoutSeconds", out var seconds) && seconds.ValueKind == JsonValueKind.Number
            && seconds.TryGetInt32(out var delay) && delay == (int)Grace.TotalSeconds)
            return new(false, configuration);

        var state = JsonNode.Parse(configuration)!.AsObject();
        var marker = state[Marker]?.GetValue<string>();
        if (empty && marker is null) return new(false, configuration);
        if (!empty)
        {
            if (marker == "occupied") return new(false, configuration);
            state[Marker] = "occupied";
        }
        else if (!interrupted && DateTime.TryParseExact(marker, "O", System.Globalization.CultureInfo.InvariantCulture,
            System.Globalization.DateTimeStyles.RoundtripKind, out var since) && since <= now)
            return new(now - since >= Grace, configuration);
        else state[Marker] = now.ToString("O", System.Globalization.CultureInfo.InvariantCulture);
        return new(false, state.ToJsonString());
    }
}
