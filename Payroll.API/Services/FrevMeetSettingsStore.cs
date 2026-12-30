using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

public sealed record IntegrationPauses(bool Ess = false, bool Admin = false, bool Guests = false,
    bool Speech = false, bool Recording = false, bool Transcript = false, bool Assisted = false);
public sealed record FrevMeetSettingsView(string Version, bool SavedCredentials, bool CredentialsReady,
    string RelayWebSocketUrl, string TicketEndpoint, FrevMeet Meeting, bool HasConnectionOverride,
    bool HasMeetingOverride, bool CallingConfigured, IntegrationPauses Paused);
public sealed record FrevMeetSettingsInput(string WebSocketUrl, string Version, string Transport,
    string? TicketEndpoint = null, FrevMeet? Meeting = null, IntegrationPauses? Paused = null);

public sealed class FrevMeetSettingsStore(IConfiguration configuration, PortableIntegrationCredentialProtector protector)
{
    // Keep the existing module row and encrypted credential purpose across upgrades.
    private const string Code = "livekit:0";
    private const string ReadSql = "SELECT SettingsJson FROM modulesettings WHERE client_id=0 AND ModuleCode=@Code";
    private sealed record Stored(string Credentials, string Version,
        string Transport = "", string RelayWebSocketUrl = "", string TicketEndpoint = "", FrevMeet? Meeting = null,
        IntegrationPauses? Paused = null);
    private sealed record Credentials(string Secret);

    // Interview views poll frequently. Share only the non-sensitive pause flags for a few seconds.
    private sealed record CachedFlags(IntegrationPauses Pauses, long Until);
    private volatile CachedFlags? recent;
    internal async Task<IntegrationPauses> PausesAsync(CancellationToken ct)
    {
        var cached = recent;
        if (cached != null && cached.Until > Environment.TickCount64) return cached.Pauses;
        var flags = (await ReadAsync(ct))?.Paused ?? new();
        Interlocked.CompareExchange(ref recent, new(flags, Environment.TickCount64 + 5000), cached);
        return recent!.Pauses;
    }

    private MySqlConnection Connection() => new(configuration.GetConnectionString("Default"));

    internal static bool CanManage(AuthUser user) => user.IsActive && !user.MustChangePassword
        && user.ClientId is null && !SelectedClientAccess.IsSelected(user)
        && user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase);

    private static bool ValidUrl(string? address, string scheme) =>
        address is { Length: > 0 and <= 2048 } && !address.Any(char.IsWhiteSpace)
        && Uri.TryCreate(address, UriKind.Absolute, out var url) && url.Host.Length > 0
        && url.UserInfo == "" && url.Query == "" && url.Fragment == ""
        && (url.Scheme == scheme || url.IsLoopback && url.Scheme == scheme.TrimEnd('s'));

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
        var options = InternalInterviewOptions.Read(configuration);
        if (saved is null) return options;
        options.MeetingRelay = saved.Meeting ?? options.MeetingRelay;
        options.Paused = saved.Paused ?? new();
        if (saved.Transport is DevSetuRelay.Name or DevSetuRelay.LegacyName)
            options.SupportRelay = new(saved.RelayWebSocketUrl, saved.TicketEndpoint);
        if (saved.Credentials.Length > 0)
        {
            var clear = protector.ReadLegacyRelayCredentials(saved.Credentials);
            var pair = clear is null ? null : JsonSerializer.Deserialize<Credentials>(clear);
            options.RelaySecret = pair?.Secret ?? "";
        }
        return options;
    }

    internal async Task<InternalInterviewOptions> RuntimeAsync(CancellationToken ct)
    {
        try { return Resolve(await ReadAsync(ct)); }
        catch (Exception ex) when (ex is MySqlException or JsonException or InvalidOperationException)
        {
            throw new InternalInterviewException(503, "FrevMeet settings are unavailable. Check Security → Integrations → AI Integration → FrevMeet.");
        }
    }

    private FrevMeetSettingsView View(Stored? saved)
    {
        var options = Resolve(saved);
        var desk = options.SupportRelay ?? DevSetuRelay.Defaults(configuration);
        return new(saved?.Version ?? "", saved?.Credentials.Length > 0,
            options.RelaySecret.Length >= 32, desk.WebSocketUrl, desk.TicketEndpoint,
            options.MeetingRelay ?? FrevMeet.Defaults(configuration),
            saved?.Transport is DevSetuRelay.Name or DevSetuRelay.LegacyName, saved?.Meeting != null,
            options.SupportRelay != null, options.Paused);
    }

    internal async Task<FrevMeetSettingsView> GetAsync(CancellationToken ct) => View(await ReadAsync(ct));

    internal async Task<(FrevMeetSettingsView, InternalInterviewOptions)> SnapshotAsync(CancellationToken ct)
    {
        var saved = await ReadAsync(ct);
        return (View(saved), Resolve(saved));
    }

    internal async Task<FrevMeetSettingsView> ChangeAsync(AuthUser user, string method, string version,
        FrevMeetSettingsInput? input, CancellationToken ct)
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
        if (method == "DELETE" && previous is { Meeting: null, Credentials.Length: 0, Paused: null })
        {
            await db.ExecuteAsync(new CommandDefinition("DELETE FROM modulesettings WHERE client_id=0 AND ModuleCode=@Code",
                new { Code }, tx, cancellationToken: ct));
        }
        else
        {
            // Removing the calling override must not also erase meeting routing.
            next = method == "DELETE"
                ? previous! with { Transport = "", RelayWebSocketUrl = "", TicketEndpoint = "", Version = Guid.NewGuid().ToString("N") }
                : BuildSettings(previous, input ?? throw new ArgumentNullException(nameof(input)));
            await db.ExecuteAsync(new CommandDefinition("""
                UPDATE modulesettings SET SettingsJson=@Json,IsEnabled=TRUE,UpdatedAt=UTC_TIMESTAMP()
                WHERE client_id=0 AND ModuleCode=@Code
                """, new { Code, Json = JsonSerializer.Serialize(next) }, tx, cancellationToken: ct));
        }
        var after = View(next);
        await db.ExecuteAsync(new CommandDefinition("""
            INSERT INTO auditlogs(UserId,UserEmail,Action,Resource,Method,Path,StatusCode,DetailsJson)
            VALUES(@Id,@Email,'frevmeet.configure','FrevMeet',@Method,'/api/integrations/frevmeet',200,@Details)
            """, new { user.Id, user.Email, Method = method, Details = JsonSerializer.Serialize(new {
                before = View(previous), after
            }) }, tx, cancellationToken: ct));
        await tx.CommitAsync(ct);
        recent = new(after.Paused, Environment.TickCount64 + 5000);
        return after;
    }

    private Stored BuildSettings(Stored? previous, FrevMeetSettingsInput input)
    {
        var row = (previous ?? new Stored("", "")) with { Version = Guid.NewGuid().ToString("N") };
        if (input.Transport == "pauses" && input.Paused != null)
            return row with { Paused = input.Paused == new IntegrationPauses() ? null : input.Paused };
        if (input.Transport == "meeting-defaults") return row with { Meeting = null };
        if (input.Transport == "gateway-defaults")
        {
            // Only the deployment can set the trusted origin. Move both overrides together.
            var desk = DevSetuRelay.Defaults(configuration);
            desk.ValidateEndpoints(configuration);
            if (row.Meeting != null) row = row with { Meeting = FrevMeet.Defaults(configuration, row.Meeting.Scope) };
            return row.Transport is DevSetuRelay.Name or DevSetuRelay.LegacyName
                ? row with { RelayWebSocketUrl = desk.WebSocketUrl, TicketEndpoint = desk.TicketEndpoint } : row;
        }
        if (input.Transport == FrevMeet.Name && input.Meeting is { } meeting)
        {
            meeting.Validate(configuration, Resolve(previous).RelaySecret);
            return row with { Meeting = meeting };
        }
        if (input.Transport != DevSetuRelay.Name)
            throw new InternalInterviewException(400, "Select the FrevDesk relay.");
        var socket = input.WebSocketUrl?.Trim() ?? "";
        var api = input.TicketEndpoint?.Trim() ?? "";
        if (!ValidUrl(socket, "wss") || !ValidUrl(api, "https"))
            throw new InternalInterviewException(400, "Enter WSS and HTTPS endpoints without credentials, query strings or fragments.");
        new DevSetuRelay(socket, api).ValidateEndpoints(configuration);
        return row with {
            Transport = DevSetuRelay.Name, RelayWebSocketUrl = socket, TicketEndpoint = api
        };
    }
}
