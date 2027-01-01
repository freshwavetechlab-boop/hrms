using System.Net;
using System.Net.WebSockets;
using System.Text.Json;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal sealed record IntegrationCheck(string State, string Detail);
internal sealed record RuntimeVariable(string Name, string Value, string Source, bool Secret = false);
internal sealed record IntegrationReport(string Version, DateTimeOffset CheckedAt,
    Dictionary<string, IntegrationCheck> Checks, List<RuntimeVariable> Variables);

// Only the global settings endpoint can initiate this suite. No supplied test URLs,
// rooms, grants, participant data, paid inference or speech samples.
internal sealed class IntegrationHealth(IConfiguration config, IHttpClientFactory clients,
    InternalInterviewMediaStore media, TimeProvider clock)
{
    private readonly SemaphoreSlim gate = new(1, 1);
    private IntegrationReport? last;
    private string? lastOrigin;

    internal async Task<IntegrationReport> GetAsync(FrevMeetSettingsStore store, string? origin, CancellationToken ct)
    {
        await gate.WaitAsync(ct);
        try
        {
            var (view, options) = await store.SnapshotAsync(ct);
            var portal = PortalOrigin(config["InternalInterviews:PublicPortalBaseUrl"] ?? config["PublicPortal:BaseUrl"] ?? "", origin);
            if (last != null && last.Version == view.Version && lastOrigin == portal
                && clock.GetUtcNow() - last.CheckedAt < TimeSpan.FromSeconds(20)) return last;
            var report = await ProbeAsync(view, options, portal, ct);
            lastOrigin = portal;
            return last = report;
        }
        finally { gate.Release(); }
    }

    private static string? PortalOrigin(string configured, string? request)
    {
        var value = string.IsNullOrWhiteSpace(configured) ? request : configured;
        return value is { Length: <= 240 } && Uri.TryCreate(value, UriKind.Absolute, out var uri)
            && uri.Scheme == "https" && uri.UserInfo == "" ? uri.GetLeftPart(UriPartial.Authority) : null;
    }

    private static IntegrationCheck Ok(string message) => new("active", message);
    private static IntegrationCheck Off(string message) => new("off", message);
    private static IntegrationCheck Bad(string message) => new("error", message);
    private static IntegrationCheck Unknown(string message) => new("unknown", message);

    internal async Task<IntegrationReport> ProbeAsync(FrevMeetSettingsView view, InternalInterviewOptions options,
        string? portal, CancellationToken ct)
    {
        var probes = new Dictionary<string, Task<IntegrationCheck>>();
        void Set(string name, IntegrationCheck result) => probes[name] = Task.FromResult(result);
        void Run(string name, Func<CancellationToken, Task<IntegrationCheck>> action) => probes[name] = Timed(action, ct);
        var meet = view.Meeting;
        var gateway = DevSetuRelay.Origin(config);
        if (DevSetuRelay.Defaults(config).TicketEndpoint == "")
            Set("gateway", Bad("Invalid trusted gateway origin."));
        else if (options.SupportRelay != null || meet.Scope != "off" || config["InternalInterviews:DevSetuTicketOrigin"] != null)
            Run("gateway", token => GatewayAsync(gateway, token));
        else Set("gateway", Off("No relay configured."));

        var direct = config["InternalInterviews:RelayHealthUrl"];
        if (string.IsNullOrWhiteSpace(direct)) Set("origin", Unknown("No independent health URL. The gateway alone cannot confirm the host."));
        else if (SafeUrl(direct) && new Uri(direct).GetLeftPart(UriPartial.Authority) != gateway)
            Run("origin", token => HealthAsync(direct, false, token));
        else Set("origin", Bad("Use a separate trusted HTTPS health endpoint."));

        var desk = options.SupportRelay;
        if (desk == null || options.DrainMode || options.Paused is { Admin: true, Ess: true })
            Set("desk", Off(desk == null ? "FrevDesk relay disabled." : "New calls paused."));
        else if (!view.CredentialsReady) Set("desk", Bad("Signing secret missing or invalid."));
        else
        {
            try
            {
                desk.ValidateEndpoints(config);
                Run("desk", token => TicketAsync(desk, options.RelaySecret, token));
                Run("deskWs", token => SocketAsync(desk.WebSocketUrl, portal, token));
            }
            catch (InternalInterviewException ex) { Set("desk", Bad(ex.Message)); }
        }

        if (!options.Enabled || options.DrainMode || meet.Scope == "off")
            Set("meet", Off(!options.Enabled ? "Internal interviews disabled on API." :
                options.DrainMode ? "Maintenance drain enabled." : "New rooms disabled."));
        else
        {
            try
            {
                meet.Validate(config, options.RelaySecret);
                Run("meet", async token =>
                {
                    var result = await meet.ControlAsync(clients, config, options.RelaySecret,
                        Guid.NewGuid().ToString("N"), "list", token);
                    return result.TryGetProperty("participants", out var members) && members.ValueKind == JsonValueKind.Array
                        ? Ok("Signed control request accepted.") : Bad("Unexpected control response.");
                });
                Run("meetWs", token => SocketAsync(meet.WebSocketUrl, portal, token));
                if (meet.Scope == "all")
                {
                    // The relay allows one readiness check at a time. Concurrent
                    // recording and transcript probes would report a spurious 429.
                    async Task<IntegrationCheck> CaptureProbe(bool recording, Task? after = null)
                    {
                        if (recording ? options.Paused.Recording : options.Paused.Transcript)
                            return Off("Paused for new room configurations.");
                        if (after != null) await after;
                        return await Timed(async token =>
                        {
                            if (recording) media.CheckWritable();
                            await meet.ControlAsync(clients, config, options.RelaySecret, Guid.NewGuid().ToString("N"),
                                "capture-check", token, capture: new(1, recording, !recording, "en"));
                            return Ok(recording ? "Relay ready and storage writable." : "Relay supports room transcripts.");
                        }, ct);
                    }
                    probes["recording"] = CaptureProbe(true);
                    probes["transcript"] = CaptureProbe(false, probes["recording"]);
                }
            }
            catch (InternalInterviewException ex) { Set("meet", Bad(ex.Message)); }
        }

        if (!options.SpeechEnabled || options.Paused.Speech)
            Set("speech", Off(options.Paused.Speech ? "Paused in portal." : "Speech disabled on API."));
        else if (!InternalInterviewSpeechService.Configured(config) || !SafeUrl(options.SpeechBaseUrl))
            Set("speech", Bad("Check the HTTPS speech URL and API key configuration."));
        else Run("speech", token => HealthAsync(options.SpeechBaseUrl.TrimEnd('/') + "/health", true, token));
        await Task.WhenAll(probes.Values);
        return new(view.Version, clock.GetUtcNow(), probes.ToDictionary(x => x.Key, x => x.Value.Result), Variables());
    }

    private static async Task<IntegrationCheck> Timed(Func<CancellationToken, Task<IntegrationCheck>> action, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(5));
        try { return await action(timeout.Token); }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { return Bad("Timed out after 5 seconds."); }
        catch (InternalInterviewException ex) { return Bad(ex.Message); }
        catch (WebSocketException) { return Bad("WebSocket upgrade failed. Check the proxy, TLS and allowed portal origins."); }
        catch (HttpRequestException ex) { return Bad(ex.HttpRequestError switch {
            HttpRequestError.NameResolutionError => "DNS lookup failed.",
            HttpRequestError.SecureConnectionError => "TLS connection failed.",
            _ => "Endpoint unreachable from Payroll.API."
        }); }
        catch (Exception ex) when (ex is JsonException or IOException or InvalidOperationException or ArgumentException or UnauthorizedAccessException)
        { return Bad("Check failed. Verify the endpoint and server configuration."); }
    }

    private async Task<IntegrationCheck> GatewayAsync(string gateway, CancellationToken ct)
    {
        using var client = clients.CreateClient("InternalInterview");
        using var request = new HttpRequestMessage(HttpMethod.Head, gateway);
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        var status = (int)response.StatusCode;
        return status >= 500 ? Bad($"Gateway returned HTTP {status}. Check upstream routes.")
            : Ok($"HTTPS responded with {status}. Service checks are separate.");
    }

    private async Task<IntegrationCheck> SocketAsync(string url, string? origin, CancellationToken ct)
    {
        if (origin == null) return Unknown("Set an HTTPS public portal URL to verify the WebSocket.");
        using var client = clients.CreateClient("InternalInterview");
        using var socket = new ClientWebSocket();
        socket.Options.SetRequestHeader("Origin", origin);
        await socket.ConnectAsync(new Uri(url), client, ct);
        await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", ct);
        return Ok("WebSocket upgrade succeeded. Media not tested.");
    }

    private static async Task<JsonElement> BodyAsync(HttpResponseMessage response, CancellationToken ct)
    {
        await using var body = await response.Content.ReadAsStreamAsync(ct);
        var bytes = await InternalInterviewSpeechService.ReadBoundedAsync(body, 16384, ct);
        using var doc = JsonDocument.Parse(bytes);
        return doc.RootElement.Clone();
    }

    private async Task<IntegrationCheck> TicketAsync(DevSetuRelay relay, string secret, CancellationToken ct)
    {
        // An empty object cannot create a ticket. This exact response follows successful issuer authentication.
        using var client = clients.CreateClient("InternalInterview");
        using var request = new HttpRequestMessage(HttpMethod.Post, relay.TicketEndpoint) { Content = JsonContent.Create(new { }) };
        request.Headers.Authorization = DevSetuRelay.Authorization(secret);
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        if (response.StatusCode == HttpStatusCode.BadRequest &&
            (await BodyAsync(response, ct)).TryGetProperty("error", out var error) && error.GetString() == "invalid-ticket-request")
            return Ok("Ticket service accepted the signing credential.");
        return Bad($"Unexpected ticket response (HTTP {(int)response.StatusCode}). Check the gateway and signing secret.");
    }

    private async Task<IntegrationCheck> HealthAsync(string url, bool speech, CancellationToken ct)
    {
        using var client = clients.CreateClient("InternalInterview");
        using var response = await client.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!response.IsSuccessStatusCode) return Bad($"Health endpoint returned HTTP {(int)response.StatusCode}.");
        var json = await BodyAsync(response, ct);
        if (speech) return json.TryGetProperty("ready", out var ready) && ready.ValueKind == JsonValueKind.True
            && json.TryGetProperty("voices", out var voices) && voices.ValueKind == JsonValueKind.Array && voices.GetArrayLength() > 0
            ? Ok("Speech engine and voices ready. No audio sent.") : Bad("Speech engine or voices not ready.");
        return (json.TryGetProperty("ok", out var ok) && ok.ValueKind == JsonValueKind.True)
            || (json.TryGetProperty("status", out var status) && status.GetString() == "ok")
            ? Ok("Direct health check succeeded.") : Bad("Unexpected health response.");
    }

    private static bool SafeUrl(string value) => Uri.TryCreate(value, UriKind.Absolute, out var uri)
        && uri.Scheme == "https" && uri.UserInfo == "" && uri.Query == "" && uri.Fragment == "";

    private List<RuntimeVariable> Variables()
    {
        var list = new List<RuntimeVariable>();
        var options = InternalInterviewOptions.Read(config);
        void Add(string key, string value, bool secret = false)
        {
            var path = key.Contains(':') ? key : "InternalInterviews:" + key;
            var source = config[path] == null ? "Default" : Environment.GetEnvironmentVariable(path.Replace(":", "__")) != null
                ? "Environment" : "Server";
            list.Add(new(path.Replace(":", "__"), value, source, secret));
        }
        void Url(string key, string? value) => Add(key, string.IsNullOrEmpty(value) ? "" : SafeUrl(value) ? value : "Check configuration");
        void Flag(string key, bool value) => Add(key, value ? "true" : "false");
        void Secret(string key) => Add(key, string.IsNullOrWhiteSpace(config[key.Contains(':') ? key : "InternalInterviews:" + key])
            ? "Not set" : "Set", true);
        Flag("Enabled", options.Enabled);
        Flag("DrainMode", options.DrainMode);
        Flag("MaintenanceEnabled", options.MaintenanceEnabled);
        Url("PublicPortalBaseUrl", options.PublicPortalBaseUrl);
        if (config["PublicPortal:BaseUrl"] != null) Url("PublicPortal:BaseUrl", config["PublicPortal:BaseUrl"]);
        Url("DevSetuTicketOrigin", DevSetuRelay.Origin(config));
        Url("RelayHealthUrl", config["InternalInterviews:RelayHealthUrl"]);
        Flag("FrevDeskRelayEnabled", options.SupportRelay != null);
        Add("FrevMeetScope", options.MeetingRelay?.Scope ?? "off");
        Secret("RelaySecret");
        if (string.IsNullOrEmpty(config["InternalInterviews:RelaySecret"]) && options.RelaySecret.Length > 0) Secret("LiveKitApiSecret");
        Flag("SpeechEnabled", options.SpeechEnabled);
        Url("SpeechBaseUrl", options.SpeechBaseUrl);
        Secret("SpeechApiKey");
        Add("RecordingDirectory", options.RecordingDirectory);
        Add("MaxRecordingBytes", options.MaxRecordingBytes.ToString());
        Add("RetentionDays", options.RetentionDays.ToString());
        Add("ProviderTimeoutSeconds", options.ProviderTimeoutSeconds.ToString());
        Flag("LocalLlmRecovery:Enabled", config.GetValue<bool>("LocalLlmRecovery:Enabled"));
        Url("LocalLlmRecovery:ControlEndpointUrl", config["LocalLlmRecovery:ControlEndpointUrl"]);
        Url("LocalLlmRecovery:InferenceEndpointUrl", config["LocalLlmRecovery:InferenceEndpointUrl"]);
        Secret("LocalLlmRecovery:ApiKey");
        Secret("IntegrationCredentialEncryption:MasterKey");
        return list;
    }
}
