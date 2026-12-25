using System.Net;
using System.Net.Http.Json;
using Dapper;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class LiveKitSettingsTests
{
    private static AuthUser Admin() => new() { Id = 1, IsActive = true, Permissions = ["settings.manage"] };

    [Theory]
    [InlineData("")]
    [InlineData("null")]
    [InlineData("http://localhost:5173")]
    [InlineData("https://portal.invalid/path")]
    [InlineData("https://portal.invalid, https://ess.invalid")]
    public void Relay_requires_a_single_https_browser_origin(string origin) =>
        Assert.Throws<InternalInterviewException>(() => DevSetuRelay.BrowserOrigin(origin));

    [Fact]
    public void Relay_credentials_are_only_sent_to_the_trusted_server()
    {
        var config = new ConfigurationBuilder().Build();
        new DevSetuRelay(DevSetuRelay.DefaultSocket, DevSetuRelay.DefaultTicket).ValidateEndpoints(config);
        Assert.Throws<InternalInterviewException>(() =>
            new DevSetuRelay("wss://other.invalid/ws", "https://other.invalid/ticket").ValidateEndpoints(config));
    }

    [Fact]
    public void Only_global_settings_admins_can_manage_the_shared_connection()
    {
        var user = Admin();
        Assert.True(LiveKitSettingsStore.CanManage(user));
        user.ClientId = 7;
        Assert.False(LiveKitSettingsStore.CanManage(user));
        user.ClientId = null;
        user.ClientAccessMode = "Selected";
        Assert.False(LiveKitSettingsStore.CanManage(user));
        Assert.False(LiveKitSettingsStore.CanManage(new AuthUser { IsActive = true, Permissions = ["ess.self"] }));
    }

    private sealed class LiveKitDbFactAttribute : FactAttribute
    {
        public LiveKitDbFactAttribute()
        {
            if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("FREVO_LIVEKIT_TEST_DB")))
                Skip = "Requires the isolated LiveKit settings database.";
        }
    }

    [LiveKitDbFact]
    public async Task Connection_changes_are_versioned_encrypted_and_reversible_without_restarting_the_transport()
    {
        var connection = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("FREVO_LIVEKIT_TEST_DB")!);
        Assert.Equal("127.0.0.1", connection.Server);
        Assert.Equal("livekit_test", connection.Database);
        await using var db = new MySqlConnection(connection.ConnectionString);
        await db.OpenAsync();
        await db.ExecuteAsync("""
            CREATE TABLE IF NOT EXISTS modulesettings(client_id INT,ModuleCode VARCHAR(80),IsEnabled BOOLEAN,
                SettingsJson JSON,UpdatedAt DATETIME,PRIMARY KEY(client_id,ModuleCode));
            CREATE TABLE IF NOT EXISTS auditlogs(UserId INT,UserEmail VARCHAR(190),Action VARCHAR(120),Resource VARCHAR(190),
                Method VARCHAR(20),Path VARCHAR(500),StatusCode INT,DetailsJson JSON);
            """);
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> {
            ["ConnectionStrings:Default"] = connection.ConnectionString,
            ["IntegrationCredentialEncryption:MasterKey"] = "synthetic-test-master",
            ["InternalInterviews:LiveKitUrl"] = "wss://default.invalid/LiveKit",
            ["InternalInterviews:LiveKitApiUrl"] = "https://default.invalid/LiveKit",
            ["InternalInterviews:LiveKitApiKey"] = "server-key",
            ["InternalInterviews:LiveKitApiSecret"] = new string('a', 40),
            ["InternalInterviews:DevSetuTicketOrigin"] = "https://relay.invalid",
        }).Build();
        var store = new LiveKitSettingsStore(config, new PortableIntegrationCredentialProtector(config,
            new EphemeralDataProtectionProvider(), NullLogger<PortableIntegrationCredentialProtector>.Instance));
        var http = new RoomHandler();
        var transport = new InternalInterviewTransport(config, http, TimeProvider.System, store);
        var server = await store.GetAsync(default);
        Assert.Empty(server.Version);
        var admin = Admin();
        var builder = WebApplication.CreateSlimBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Services.AddSingleton(store);
        await using var app = builder.Build();
        app.Use(async (context, next) =>
        {
            if (context.Request.Headers.ContainsKey("X-Test-Admin")) context.Items["User"] = admin;
            await next();
        });
        app.MapLiveKitSettings();
        await app.StartAsync();
        using var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()) };
        const string path = "/api/integrations/livekit";
        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync(path)).StatusCode);
        client.DefaultRequestHeaders.Add("X-Test-Admin", "true");
        Assert.Equal(server, await client.GetFromJsonAsync<LiveKitSettingsView>(path));
        var input = new LiveKitSettingsInput("wss://custom.invalid/LiveKit", "https://custom.invalid/LiveKit/", "", "", "");
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsJsonAsync(path, input with { ApiUrl = "http://example.invalid" })).StatusCode);
        using var create = await client.PostAsJsonAsync(path, input);
        var created = (await create.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<LiveKitSettingsView>())!;
        Assert.False(created.SavedCredentials);
        var original = await transport.SupportOptionsAsync(default);
        Assert.Equal("server-key", original.LiveKitApiKey);
        var key = "new-test-key";
        var secret = new string('s', 48);
        using var update = await client.PutAsJsonAsync(path, input with { Version = created.Version, ApiKey = key, ApiSecret = secret });
        var changed = (await update.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<LiveKitSettingsView>())!;
        Assert.Equal(HttpStatusCode.Conflict, (await client.DeleteAsync(path + "?version=" + created.Version)).StatusCode);
        using var edit = await client.PutAsJsonAsync(path, input with { Version = changed.Version, ApiUrl = "https://custom.invalid/new-path" });
        var edited = (await edit.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<LiveKitSettingsView>())!;
        Assert.True(edited.SavedCredentials);
        Assert.Equal("LiveKit", edited.Transport);
        var relay = new LiveKitSettingsInput("wss://relay.invalid/media", null, null, null,
            edited.Version, DevSetuRelay.Name, "https://relay.invalid/voice/tickets");
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync(path, relay with { TicketEndpoint = "" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PutAsJsonAsync(path, relay with { Transport = "unknown" })).StatusCode);
        using var activate = await client.PutAsJsonAsync(path, relay);
        var active = (await activate.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<LiveKitSettingsView>())!;
        Assert.Equal(DevSetuRelay.Name, active.Transport);
        Assert.Equal(relay.WebSocketUrl, active.RelayWebSocketUrl);
        Assert.Equal(relay.TicketEndpoint, active.TicketEndpoint);
        Assert.Equal(edited.WebSocketUrl, active.WebSocketUrl);
        Assert.True(active.SavedCredentials);
        await CheckVoiceAsync(transport, http);
        using var revert = await client.PutAsJsonAsync(path, input with { Version = active.Version, ApiUrl = edited.ApiUrl });
        edited = (await revert.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<LiveKitSettingsView>())!;
        Assert.Equal(relay.TicketEndpoint, edited.TicketEndpoint);
        var current = await transport.SupportOptionsAsync(default);
        Assert.Null(current.SupportRelay);
        Assert.Equal(key, current.LiveKitApiKey);
        Assert.Equal(secret, current.LiveKitApiSecret);
        var room = Guid.NewGuid().ToString("N");
        await transport.CreateSupportRoomAsync(room, default);
        Assert.Equal("https://custom.invalid/new-path/twirp/livekit.RoomService/CreateRoom", http.Url);
        await transport.CloseRoomAsync(room, default, original);
        Assert.Equal("https://custom.invalid/LiveKit/twirp/livekit.RoomService/DeleteRoom", http.Url);
        using var read = await client.GetAsync(path);
        Assert.True(read.Headers.CacheControl?.NoStore);
        var views = await read.Content.ReadAsStringAsync() + string.Join("", await db.QueryAsync<string>("SELECT DetailsJson FROM auditlogs"));
        Assert.DoesNotContain("livekit-credentials:", views);
        var data = views + await db.ExecuteScalarAsync<string>("SELECT SettingsJson FROM modulesettings WHERE ModuleCode='livekit:0'");
        Assert.DoesNotContain(secret, data);
        Assert.DoesNotContain(key, data);
        using var remove = await client.DeleteAsync(path + "?version=" + edited.Version);
        Assert.Equal(server, await remove.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<LiveKitSettingsView>());
        Assert.Equal(server.WebSocketUrl, (await transport.SupportOptionsAsync(default)).LiveKitUrl);
        config["InternalInterviews:LiveKitApiSecret"] = "";
        using var relayOnly = await client.PostAsJsonAsync(path, relay with { Version = "" });
        var withoutKeys = (await relayOnly.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<LiveKitSettingsView>())!;
        Assert.False(withoutKeys.CredentialsReady);
        await Assert.ThrowsAsync<InternalInterviewException>(() => transport.SupportOptionsAsync(default));
        (await client.DeleteAsync(path + "?version=" + withoutKeys.Version)).EnsureSuccessStatusCode();
    }

    private static async Task CheckVoiceAsync(InternalInterviewTransport transport, RoomHandler http)
    {
        static JsonElement Data(IResult result) => JsonSerializer.SerializeToElement(((IValueHttpResult)result).Value);
        using var calls = new SupportCalls((_, _, _, id, _) => Task.FromResult<SupportCallTicket?>(new(id, "FVO-1", 2)),
            transport, TimeProvider.System, NullLogger<SupportCalls>.Instance);
        var agent = Admin();
        var employee = new AuthUser { Id = 2, IsActive = true, Permissions = ["ess.self"] };
        const string adminOrigin = "https://admin.invalid";
        const string essOrigin = "https://ess.invalid:8443";
        var id = Data(await calls.StartAsync(agent, null, 21, default, adminOrigin)).GetProperty("id").GetGuid();
        Assert.Equal(404, ((IStatusCodeHttpResult)await calls.ActAsync(agent, null, true, id, "ticket", default, adminOrigin)).StatusCode);
        var accepted = Data(await calls.ActAsync(employee, null, false, id, "accept", default, essOrigin)).GetProperty("grant");
        Assert.False(accepted.TryGetProperty("ticket", out _));
        Assert.Equal(404, ((IStatusCodeHttpResult)await calls.ActAsync(agent, null, false, id, "ticket", default, essOrigin)).StatusCode);
        await Assert.ThrowsAsync<InternalInterviewException>(() => calls.ActAsync(agent, null, true, id, "ticket", default, ""));
        Assert.Empty(http.Tickets);
        var owner = Data(await calls.ActAsync(employee, null, false, id, "ticket", default, essOrigin)).GetProperty("grant");
        var admin = Data(await calls.ActAsync(agent, null, true, id, "ticket", default, adminOrigin)).GetProperty("grant");
        var retry = Data(await calls.ActAsync(agent, null, true, id, "ticket", default, adminOrigin)).GetProperty("grant");
        Assert.NotEqual(owner.GetProperty("ticket").GetString(), admin.GetProperty("ticket").GetString());
        Assert.NotEqual(admin.GetProperty("ticket").GetString(), retry.GetProperty("ticket").GetString());
        Assert.Equal(3, admin.EnumerateObject().Count());
        Assert.Equal("wss://relay.invalid/media", admin.GetProperty("url").GetString());
        Assert.Equal(DevSetuRelay.Name, admin.GetProperty("transport").GetString());
        Assert.False(admin.TryGetProperty("token", out _));
        await calls.ActAsync(agent, null, true, id, "joined", default);
        await calls.ActAsync(agent, null, true, id, "end", default);
        Assert.Equal(404, ((IStatusCodeHttpResult)await calls.ActAsync(agent, null, true, id, "ticket", default, adminOrigin)).StatusCode);
        Assert.Equal(3, http.Tickets.Count);
        Assert.All(http.Tickets, room => Assert.Equal(id.ToString("N"), room));
        Assert.Equal("https://relay.invalid/voice/tickets", http.Url);
    }

    private sealed class RoomHandler : HttpMessageHandler, IHttpClientFactory
    {
        public string? Url { get; private set; }
        public readonly System.Collections.Concurrent.ConcurrentBag<string> Tickets = [];
        public HttpClient CreateClient(string name) => new(this, false);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Url = request.RequestUri?.AbsoluteUri;
            if (Url == "https://relay.invalid/voice/tickets")
            {
                Assert.Equal("Bearer QXnsBum4ZQyVl0wergdtkbDKE2QM0Ro2ynZ93TKLFy8", request.Headers.Authorization?.ToString());
                var body = await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
                var participant = body.GetProperty("participantId").GetString();
                Assert.Equal(Tickets.IsEmpty ? "employee" : "admin", participant);
                Assert.Equal(participant == "employee" ? "https://ess.invalid:8443" : "https://admin.invalid",
                    body.GetProperty("origin").GetString());
                Assert.Equal(3, body.EnumerateObject().Count());
                Tickets.Add(body.GetProperty("roomId").GetString()!);
                return new HttpResponseMessage { Content = JsonContent.Create(new { ticket = new string((char)('a' + Tickets.Count), 43) }) };
            }
            return new HttpResponseMessage { Content = new StringContent("{}") };
        }
    }
}
