using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

public sealed record LiveKitSettingsView(string WebSocketUrl, string ApiUrl, string Version,
    bool SavedCredentials, bool CredentialsReady, string Transport, string RelayWebSocketUrl, string TicketEndpoint,
    FrevMeet? Meeting = null, bool HasConnectionOverride = false);
public sealed record LiveKitSettingsInput(string WebSocketUrl, string? ApiUrl, string? ApiKey, string? ApiSecret,
    string Version, string Transport = "LiveKit", string? TicketEndpoint = null, FrevMeet? Meeting = null);

public sealed class LiveKitSettingsStore(IConfiguration configuration, PortableIntegrationCredentialProtector protector)
{
    private const string Code = "livekit:0";
    private const string ReadSql = "SELECT SettingsJson FROM modulesettings WHERE client_id=0 AND ModuleCode=@Code";
    private sealed record Stored(string WebSocketUrl, string ApiUrl, string Credentials, string Version,
        string Transport = "LiveKit", string RelayWebSocketUrl = "", string TicketEndpoint = "", FrevMeet? Meeting = null);
    private sealed record Credentials(string Key, string Secret);

    private MySqlConnection Connection() => new(configuration.GetConnectionString("Default"));

    internal static bool CanManage(AuthUser user) => user.IsActive && !user.MustChangePassword
        && user.ClientId is null && !SelectedClientAccess.IsSelected(user)
        && user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase);

    private static bool ValidUrl(string? address, string scheme) =>
        address is { Length: > 0 and <= 2048 } && !address.Any(char.IsWhiteSpace)
        && Uri.TryCreate(address, UriKind.Absolute, out var url) && url.Host.Length > 0
        && url.UserInfo == "" && url.Query == "" && url.Fragment == ""
        && (url.Scheme == scheme || url.IsLoopback && url.Scheme == scheme.TrimEnd('s'));

    private static bool ValidCredentials(string? key, string? secret) =>
        !string.IsNullOrWhiteSpace(key) && key.Length <= 256 && secret is { Length: >= 32 and <= 4096 }
        && !key.Any(char.IsWhiteSpace) && !secret.Any(char.IsWhiteSpace);

    private async Task<Stored?> ReadAsync(CancellationToken ct)
    {
        await using var db = Connection();
        var json = await db.QuerySingleOrDefaultAsync<string>(new CommandDefinition(ReadSql, new { Code }, cancellationToken: ct));
        return json is null ? null : Parse(json);
    }

    private static Stored Parse(string json) => JsonSerializer.Deserialize<Stored>(json) is { Version.Length: > 0, Credentials: not null } stored
        ? stored : throw new JsonException();

    private InternalInterviewOptions Resolve(Stored? saved)
    {
        var options = configuration.GetSection("InternalInterviews").Get<InternalInterviewOptions>() ?? new();
        if (saved is null) return options;
        options.MeetingRelay = saved.Meeting;
        if (saved.Transport is DevSetuRelay.Name or DevSetuRelay.LegacyName)
            options.SupportRelay = new(saved.RelayWebSocketUrl, saved.TicketEndpoint);
        if (saved.WebSocketUrl.Length > 0)
        {
            options.LiveKitUrl = saved.WebSocketUrl;
            options.LiveKitApiUrl = saved.ApiUrl;
        }
        if (saved.Credentials.Length > 0)
        {
            var clear = protector.UnprotectLiveKit(saved.Credentials);
            var pair = clear is null ? null : JsonSerializer.Deserialize<Credentials>(clear);
            options.LiveKitApiKey = pair?.Key ?? "";
            options.LiveKitApiSecret = pair?.Secret ?? "";
        }
        return options;
    }

    internal async Task<InternalInterviewOptions> RuntimeAsync(CancellationToken ct)
    {
        try { return Resolve(await ReadAsync(ct)); }
        catch (Exception ex) when (ex is MySqlException or JsonException or InvalidOperationException)
        {
            throw new InternalInterviewException(503, "FrevMeet settings are unavailable. Check Security → Integrations → FrevMeet.");
        }
    }

    private LiveKitSettingsView View(Stored? saved)
    {
        var options = Resolve(saved);
        // A misconfigured server URL could contain credentials. Keep those out of responses and audit logs.
        return new(VisibleUrl(options.LiveKitUrl), VisibleUrl(options.LiveKitApiUrl), saved?.Version ?? "", saved?.Credentials.Length > 0,
            ValidCredentials(options.LiveKitApiKey, options.LiveKitApiSecret),
            options.SupportRelay is null ? "LiveKit" : DevSetuRelay.Name,
            string.IsNullOrEmpty(saved?.RelayWebSocketUrl) ? DevSetuRelay.DefaultSocket : saved.RelayWebSocketUrl,
            string.IsNullOrEmpty(saved?.TicketEndpoint) ? DevSetuRelay.DefaultTicket : saved.TicketEndpoint, saved?.Meeting ?? new(),
            saved is { WebSocketUrl.Length: > 0 } or { RelayWebSocketUrl.Length: > 0 });
    }

    private static string VisibleUrl(string address) =>
        Uri.TryCreate(address, UriKind.Absolute, out var url) && url.Host.Length > 0
        && url.UserInfo == "" && url.Query == "" && url.Fragment == "" ? address : "";

    internal async Task<LiveKitSettingsView> GetAsync(CancellationToken ct) => View(await ReadAsync(ct));

    internal async Task<LiveKitSettingsView> ChangeAsync(AuthUser user, string method, string version,
        LiveKitSettingsInput? input, CancellationToken ct)
    {
        if (!CanManage(user)) throw new UnauthorizedAccessException();
        await using var db = Connection();
        await db.OpenAsync(ct);
        await using var tx = await db.BeginTransactionAsync(ct);
        var inserted = await db.ExecuteAsync(new CommandDefinition(
            "INSERT IGNORE INTO modulesettings(client_id,ModuleCode,IsEnabled,SettingsJson) VALUES(0,@Code,TRUE,'{}')",
            new { Code }, tx, cancellationToken: ct));
        var json = await db.QuerySingleAsync<string>(new CommandDefinition(ReadSql + " FOR UPDATE", new { Code }, tx, cancellationToken: ct));
        var previous = inserted == 1 ? null : Parse(json);
        if ((previous is null) != (method == "POST") || version != (previous?.Version ?? ""))
            throw new InternalInterviewException(409, "FrevMeet settings changed. Refresh before saving again.");

        Stored? next = null;
        if (method == "DELETE" && previous?.Meeting is null)
        {
            await db.ExecuteAsync(new CommandDefinition("DELETE FROM modulesettings WHERE client_id=0 AND ModuleCode=@Code",
                new { Code }, tx, cancellationToken: ct));
        }
        else
        {
            // Removing the calling override must not also erase meeting routing.
            next = method == "DELETE"
                ? new Stored("", "", "", Guid.NewGuid().ToString("N"), Meeting: previous!.Meeting)
                : BuildSettings(previous, input ?? throw new ArgumentNullException(nameof(input)));
            if (previous?.Meeting is { Scope: "test" or "all" } && input?.Transport != FrevMeet.Name
                && Resolve(previous).LiveKitApiSecret != Resolve(next).LiveKitApiSecret)
                throw new InternalInterviewException(409, "Turn off the FrevMeet relay and finish active rooms before changing the shared signing secret.");
            await db.ExecuteAsync(new CommandDefinition("""
                UPDATE modulesettings SET SettingsJson=@Json,IsEnabled=TRUE,UpdatedAt=UTC_TIMESTAMP()
                WHERE client_id=0 AND ModuleCode=@Code
                """, new { Code, Json = JsonSerializer.Serialize(next) }, tx, cancellationToken: ct));
        }
        var after = View(next);
        await db.ExecuteAsync(new CommandDefinition("""
            INSERT INTO auditlogs(UserId,UserEmail,Action,Resource,Method,Path,StatusCode,DetailsJson)
            VALUES(@Id,@Email,'livekit.configure','LiveKit',@Method,'/api/integrations/livekit',200,@Details)
            """, new { user.Id, user.Email, Method = method, Details = JsonSerializer.Serialize(new {
                before = View(previous), after, credentialsReplaced = !string.IsNullOrWhiteSpace(input?.ApiKey)
            }) }, tx, cancellationToken: ct));
        await tx.CommitAsync(ct);
        return after;
    }

    private Stored BuildSettings(Stored? previous, LiveKitSettingsInput input)
    {
        if (input.Transport == FrevMeet.Name && input.Meeting is { } meeting)
        {
            meeting.Validate(configuration, Resolve(previous).LiveKitApiSecret);
            return (previous ?? new Stored("", "", "", "")) with { Meeting = meeting, Version = Guid.NewGuid().ToString("N") };
        }
        if (input.Transport is not ("LiveKit" or DevSetuRelay.Name or DevSetuRelay.LegacyName))
            throw new InternalInterviewException(400, "Select a supported calling transport.");
        var relay = input.Transport != "LiveKit";
        var socket = input.WebSocketUrl?.Trim() ?? "";
        var api = (relay ? input.TicketEndpoint : input.ApiUrl)?.Trim() ?? "";
        if (!ValidUrl(socket, "wss") || !ValidUrl(api, "https"))
            throw new InternalInterviewException(400, "Enter WSS and HTTPS endpoints without credentials, query strings or fragments. Localhost also supports WS and HTTP.");
        var stored = (previous ?? new Stored("", "", "", "")) with {
            Transport = input.Transport, Version = Guid.NewGuid().ToString("N")
        };
        if (relay)
        {
            if (!string.IsNullOrEmpty(input.ApiKey) || !string.IsNullOrEmpty(input.ApiSecret))
                throw new InternalInterviewException(400, "Media credentials cannot be set in relay mode.");
            new DevSetuRelay(socket, api).ValidateEndpoints(configuration);
            return stored with { Transport = DevSetuRelay.Name, RelayWebSocketUrl = socket, TicketEndpoint = api };
        }
        var key = input.ApiKey?.Trim() ?? "";
        var secret = input.ApiSecret?.Trim() ?? "";
        if (key.Length > 0 || secret.Length > 0)
        {
            if (!ValidCredentials(key, secret))
                throw new InternalInterviewException(400, "Enter both an API key and a secret of at least 32 characters without spaces.");
            stored = stored with { Credentials = protector.ProtectLiveKit(JsonSerializer.Serialize(new Credentials(key, secret))) };
        }
        stored = stored with { WebSocketUrl = socket, ApiUrl = api };
        if (!View(stored).CredentialsReady)
            throw new InternalInterviewException(400, "Enter a valid media API key and secret to save this connection.");
        return stored;
    }
}
