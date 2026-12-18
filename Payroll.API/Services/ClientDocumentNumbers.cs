using System.Text.Json;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

// The same document attribute can be bound to different fields in different forms.
internal static class ClientDocumentNumbers
{
    private const string Module = "recruitment.document-numbers";
    internal sealed record Settings(int ClientId, Dictionary<long, string> Modes)
    {
        // Existing clients have only Modes. A missing upload rule keeps the form's original choice.
        public Dictionary<long, string> Files { get; init; } = [];
        public Dictionary<long, string> InputTypes { get; init; } = [];
    }

    internal static async Task<Settings> ReadAsync(MySqlConnection db, MySqlTransaction? tx, int clientId, bool locked = false)
    {
        var stored = await ClientModuleSettings.ReadAsync(db, tx, clientId, Module, locked);
        return stored is { Enabled: true } ? JsonSerializer.Deserialize<Settings>(stored.Json)! : new(clientId, []);
    }

    internal static Task SaveAsync(MySqlConnection db, MySqlTransaction tx, Settings settings) =>
        ClientModuleSettings.WriteVerifiedAsync(db, tx, settings.ClientId, Module, JsonSerializer.Serialize(settings));

    internal static async Task ApplyAsync(MySqlConnection db, MySqlTransaction? tx, int clientId,
        IEnumerable<AttachmentFieldConfiguration> fields, bool joiningRequest = false)
    {
        if (clientId <= 0) return;
        var settings = await ReadAsync(db, tx, clientId);
        if (settings.Modes.Count == 0 && settings.Files.Count == 0 && settings.InputTypes.Count == 0) return;
        foreach (var field in fields)
        {
            if (field.ClientId != 0 && field.ClientId != clientId) continue;
            field.DocumentInputType = settings.InputTypes.GetValueOrDefault(field.AttachmentAttributeId, "Text");
            if (settings.Files.TryGetValue(field.AttachmentAttributeId, out var upload))
            {
                field.ClientFileMode = upload;
                field.IsRequired = upload == "Required";
                field.MinimumFileCount = field.IsRequired ? Math.Max(1, field.MinimumFileCount) : 0;
            }
            if (!settings.Modes.TryGetValue(field.AttachmentAttributeId, out var mode))
            {
                // Joining requests already carry their own number mode. Other forms need to
                // display a typed optional field even if HR changed only its input type.
                if (!joiningRequest && !field.RequiresDocumentNumber && settings.InputTypes.ContainsKey(field.AttachmentAttributeId))
                    field.ClientDocumentNumberMode = "Optional";
                continue;
            }
            field.ClientDocumentNumberMode = mode;
            field.RequiresDocumentNumber = mode == "Required";
        }
    }

    internal static string? Validate(string type, string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        return type switch
        {
            "Number" when !value.All(char.IsAsciiDigit) => "Use digits only.",
            "Date" when !DateOnly.TryParseExact(value, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.None, out _) => "Choose a valid date.",
            _ => null
        };
    }
}
