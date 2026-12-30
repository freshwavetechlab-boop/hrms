using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using Xunit;

namespace Payroll.API.Tests.Services;

public sealed class OpenWaGatewayTests
{
    private const string Number = "+919990000001";
    private static readonly CommunicationProviderContext Account = new()
    {
        Account = new() { Id = 7, ClientId = 42, Channel = "WhatsApp", ProviderCode = "OpenWA", PhoneNumberId = "+919990000002" },
        ApiKey = "obsolete-account-secret-that-must-not-be-used"
    };

    private sealed class Fake : HttpMessageHandler, IHttpClientFactory
    {
        public const string ServerKey = "unit-test-hrms-only-key-0000000000000";
        public string? Key = ServerKey;
        public string? BaseUrl;
        public int Requests;
        public Func<string, JsonElement, HttpResponseMessage>? Handle;
        public string Phone = "919990000002";
        public bool Paired = true;
        public List<string> Keys = [];
        public HttpClient CreateClient(string name) => new(this, false);
        public OpenWaGateway Gateway(bool suppressed = false) => new(this, new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> {
                ["OutboundDelivery:Suppressed"] = suppressed.ToString(),
                ["OpenWA:ApiKey"] = Key,
                ["OpenWA:BaseUrl"] = BaseUrl
            }).Build());
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Requests++;
            Assert.Equal("hrms-openwa", request.RequestUri!.Host);
            Assert.Equal(2785, request.RequestUri.Port);
            Assert.Equal(ServerKey, request.Headers.GetValues("X-API-Key").Single());
            if (request.Headers.TryGetValues("Idempotency-Key", out var keys)) Keys.Add(keys.Single());
            var path = Uri.UnescapeDataString(request.RequestUri.PathAndQuery);
            var body = request.Content == null ? default : await request.Content.ReadFromJsonAsync<JsonElement>(cancellationToken);
            if (path == "/api/sessions?name=frevo-hrms-42-7") return Ok(new[] { new { id = "other", name = "sales" }, new { id = "session", name = "frevo-hrms-42-7" } });
            if (path == "/api/sessions/session") return Ok(new { status = Paired ? "ready" : "qr_ready", phone = Phone });
            Assert.StartsWith("/api/sessions/session/", path);
            return Handle!(path, body);
        }
    }
    private static HttpResponseMessage Ok(object value) => new(HttpStatusCode.OK) { Content = JsonContent.Create(value) };

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("test-only")]
    public async Task MissingServerKeyNeverFallsBackToProviderSecrets(string? key)
    {
        var fake = new Fake { Key = key };
        await Assert.ThrowsAsync<WhatsAppProblem>(() => fake.Gateway().Connect(Account, "pair", default));
        Assert.Equal(0, fake.Requests);
    }

    [Theory]
    [InlineData("http://127.0.0.1:2785")]
    [InlineData("http://localhost:2785")]
    [InlineData("http://sales:2785")]
    [InlineData("https://example.org/gateway")]
    public async Task LocalAndUntrustedHttpOriginsAreRejectedBeforeContact(string origin)
    {
        var fake = new Fake { BaseUrl = origin };
        await Assert.ThrowsAsync<WhatsAppProblem>(() => fake.Gateway().Ready(Account, default));
        Assert.Equal(0, fake.Requests);
    }

    [Theory]
    [InlineData("09990000001", Number)]
    [InlineData("99900 00001", Number)]
    [InlineData("+44 7700 900123", "+447700900123")]
    [InlineData("00919990000001", Number)]
    [InlineData("99900/00001", "")]
    [InlineData("invalid", "")]
    [InlineData("", "")]
    public void NormalizesEmployeeNumbers(string given, string expected) =>
        Assert.Equal(expected, CommunicationRepository.WhatsAppNumber(given, "+91"));

    [Fact]
    public async Task PairingUsesOnlyTheNamedClientSessionAndChecksSender()
    {
        var fake = new Fake { Paired = false, Handle = (path, _) =>
        {
            Assert.EndsWith("/qr",path);
            return Ok(new { qrCode = "data:image/png;base64,YWJj" });
        }};
        var gateway = fake.Gateway();
        Assert.NotNull((await gateway.Connect(Account, "pair", default)).Qr);
        fake.Phone = "919990000003";
        fake.Paired = true;
        await Assert.ThrowsAsync<WhatsAppProblem>(() => gateway.Ready(Account, default));
    }

    [Fact]
    public async Task FirstChatDoesNotRequireHistoryAndRetryUsesSameKey()
    {
        var fake = new Fake { Handle = (path, body) =>
        {
            Assert.EndsWith("/messages/send-text", path);
            Assert.Equal("919990000001@c.us", body.GetProperty("chatId").GetString());
            Assert.Equal("Hello", body.GetProperty("text").GetString());
            return Ok(new { messageId = "first" });
        }};
        var gateway = fake.Gateway();
        var command = new CommunicationSendCommand(Number, "", "Hello", null, "en") { MessageId = 2 };
        Assert.True((await gateway.SendAsync(Account, command, default)).Success);
        Assert.True((await gateway.SendAsync(Account, command, default)).Success);
        Assert.False((await fake.Gateway(true).SendAsync(Account, command, default)).Success);
        Assert.Equal(2, fake.Keys.Count);
        Assert.Equal(fake.Keys.First(), fake.Keys.Last());
    }

    [Fact]
    public async Task HistoryMergesReceiptsAndDoesNotAllowForeignOrViewOnceDownloads()
    {
        var fake = new Fake { Handle = (path, _) =>
        {
            Assert.Contains("919990000001@c.us", path);
            if (path.Contains("history")) return Ok(new object[] {
                new { id = "one", fromMe = true, body = "OK" },
                new { id = "two", fromMe = false, type = "image", isViewOnce = true },
                new { id = "other", chatId = "group@g.us", body = "private" } });
            return Ok(new { messages = new[] { new { waMessageId = "one", direction = "outgoing", status = "read", body = "OK" } } });
        }};
        var gateway = fake.Gateway();
        var session = await gateway.Ready(Account, default);
        var rows = await gateway.History(Account, session, Number, 50, default);
        Assert.Equal(2, rows.Length);
        Assert.Equal("read", rows.Single(r => r.Id == "one").Status);
        await Assert.ThrowsAsync<WhatsAppProblem>(() => gateway.Media(Account, session, Number, "two", default));
        await Assert.ThrowsAsync<WhatsAppProblem>(() => gateway.Media(Account, session, Number, "other", default));
        await Assert.ThrowsAsync<WhatsAppProblem>(() => gateway.Control(Account, session, "+919990000005",
            new("delete", "req", "one", null), "key", default));
    }

    [Theory]
    [InlineData("image/jpeg", "file", "image")]
    [InlineData("video/mp4", "file", "video")]
    [InlineData("image/webp", "sticker", "sticker")]
    [InlineData("application/pdf", "document", "document")]
    [InlineData("audio/webm", "voice", "audio")]
    public async Task RoutesMediaAndConvertsVoice(string mime, string mode, string route)
    {
        var fake = new Fake { Handle = (path, body) =>
        {
            if (path.EndsWith("/convert/voice")) return Ok(new { base64 = Convert.ToBase64String("OggSOpusHead"u8) });
            Assert.EndsWith("/send-" + route, path);
            Assert.Equal("919990000001@c.us", body.GetProperty("chatId").GetString());
            if (mode == "voice") Assert.True(body.GetProperty("ptt").GetBoolean());
            return Ok(new { messageId = "media" });
        }};
        var gateway = fake.Gateway();
        var session = await gateway.Ready(Account, default);
        Assert.Equal("media", await gateway.Send(Account, session, Number, "", new("test", mime, [1], mode), "key", default));
    }

    [Theory]
    [InlineData("audio", "voice")]
    [InlineData("video", "video")]
    public async Task CallLinkMustMatchWhatsAppAndCallType(string type, string pathPart)
    {
        var link = "https://call.whatsapp.com/" + pathPart + "/abcdefgh";
        var fake = new Fake { Handle = (path, body) =>
        {
            Assert.EndsWith("/calls/link", path);
            Assert.Equal(type, body.GetProperty("type").GetString());
            return Ok(new { link });
        }};
        var gateway = fake.Gateway();
        var session = await gateway.Ready(Account, default);
        var action = new WhatsAppAction("call", "req", null, null, Type:type, StartTime:100L);
        Assert.Equal(link, await gateway.Control(Account, session, Number, action, "key", default));
        link = "https://example.org/voice/abcdefgh";
        await Assert.ThrowsAsync<WhatsAppProblem>(() => gateway.Control(Account, session, Number, action, "key", default));
    }
}
