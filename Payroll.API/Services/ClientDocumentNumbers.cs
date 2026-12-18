using System.Text.Json;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

// The same document attribute can be bound to different fields in different forms.
internal static class ClientDocumentNumbers
{
    private const string Module = "recruitment.document-numbers";
    private sealed record Settings(int ClientId, Dictionary<long, string> Modes);

    internal static async Task<Dictionary<long, string>> ReadAsync(MySqlConnection db, MySqlTransaction? tx, int clientId, bool locked = false)
    {
        var stored = await ClientModuleSettings.ReadAsync(db, tx, clientId, Module, locked);
        return stored is { Enabled: true } ? JsonSerializer.Deserialize<Settings>(stored.Json)!.Modes : [];
    }

    internal static Task SaveAsync(MySqlConnection db, MySqlTransaction tx, int clientId, Dictionary<long, string> modes) =>
        ClientModuleSettings.WriteVerifiedAsync(db, tx, clientId, Module, JsonSerializer.Serialize(new Settings(clientId, modes)));

    internal static async Task ApplyAsync(MySqlConnection db, MySqlTransaction? tx, int clientId, IEnumerable<AttachmentFieldConfiguration> fields)
    {
        if (clientId <= 0) return;
        var modes = await ReadAsync(db, tx, clientId);
        if (modes.Count == 0) return;
        foreach (var field in fields)
        {
            if (field.ClientId != 0 && field.ClientId != clientId) continue;
            if (!modes.TryGetValue(field.AttachmentAttributeId, out var mode)) continue;
            field.ClientDocumentNumberMode = mode;
            field.RequiresDocumentNumber = mode == "Required";
        }
    }
}
