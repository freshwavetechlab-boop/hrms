using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.RegularExpressions;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public sealed class WhatsAppProblem(string message) : Exception(message);
public sealed record WhatsAppConnection(string Status, string? Phone = null, string? Qr = null);
public sealed record WhatsAppSession(string Path, string Phone);
public sealed record WhatsAppFile(string Name, string Mime, byte[] Data, string Mode);
public sealed record WhatsAppMedia(string Kind, string Mimetype, string Filename, bool IsViewOnce);
public sealed record WhatsAppEntry(string Id, string Direction, string Text, DateTimeOffset? Time, string Status, WhatsAppMedia? Media);

/// <summary>Server-to-server client for the dedicated HRMS WhatsApp gateway.</summary>
public sealed partial class OpenWaGateway(IHttpClientFactory clients, IConfiguration configuration, AttachmentRepository? storage = null)
    : ICommunicationChannelSender
{
    public const string Code = "OpenWA";
    public const string DefaultOrigin = "http://hrms-openwa:2785";
    public const int FileLimit = 50 * 1024 * 1024;
    public string Channel => CommunicationChannels.WhatsApp;
    public string ProviderCode => Code;
    public static bool Matches(CommunicationProviderAccount account) =>
        account.ProviderCode.Equals(Code, StringComparison.OrdinalIgnoreCase) && account.Channel == CommunicationChannels.WhatsApp;

    private static string? Field(JsonElement item, string key) =>
        item.ValueKind == JsonValueKind.Object && item.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() : null;
    private static JsonElement Child(JsonElement item, string key) =>
        item.ValueKind == JsonValueKind.Object && item.TryGetProperty(key, out var value) ? value : default;
    private static bool Flag(JsonElement item, string key) => Child(item, key).ValueKind == JsonValueKind.True;
    private static string SafeId(string id) =>
        Regex.IsMatch(id, @"^[a-zA-Z0-9_:@.-]{1,300}$") && !id.Contains("..") && id != "."
            ? Uri.EscapeDataString(id) : throw new WhatsAppProblem("WhatsApp returned an invalid reference. Refresh the chat.");

    private async Task<HttpResponseMessage> Request(CommunicationProviderContext ctx, string path, object? body,
        CancellationToken ct, string? requestId = null, bool large = false)
    {
        if (!Matches(ctx.Account)) throw new WhatsAppProblem("Choose the OpenWA connection for WhatsApp.");
        // Never forward an encrypted key to an arbitrary URL supplied by an API caller.
        var origin = (configuration["OpenWA:BaseUrl"] ?? DefaultOrigin).TrimEnd('/');
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var baseUri) || baseUri.Scheme is not ("https" or "http")
            || baseUri.IsLoopback || (baseUri.Scheme == "http" && !origin.Equals(DefaultOrigin, StringComparison.OrdinalIgnoreCase))
            || !string.IsNullOrEmpty(baseUri.UserInfo) || baseUri.AbsolutePath != "/" || baseUri.Query != "" || baseUri.Fragment != "")
            throw new WhatsAppProblem("Check the HRMS WhatsApp gateway address on the API server.");
        var key = configuration["OpenWA:ApiKey"];
        if (string.IsNullOrWhiteSpace(key) || key.Length < 32 || key.Any(char.IsWhiteSpace))
            throw new WhatsAppProblem("Ask the administrator to configure the HRMS WhatsApp key on the API server.");
        using var client = clients.CreateClient(Code);
        client.Timeout = TimeSpan.FromSeconds(large || path.EndsWith("/start") ? 100 : 30);
        client.MaxResponseContentBufferSize = large ? 75 * 1024 * 1024 : 4 * 1024 * 1024;
        using var request = new HttpRequestMessage(body is null ? HttpMethod.Get : HttpMethod.Post, new Uri(baseUri, path));
        request.Headers.Add("X-API-Key", key);
        if (requestId != null) request.Headers.Add("Idempotency-Key", requestId);
        if (body != null) request.Content = JsonContent.Create(body);
        var response = await client.SendAsync(request, ct);
        if (response.IsSuccessStatusCode) return response;
        response.Dispose();
        var error = new WhatsAppProblem(response.StatusCode switch
        {
            HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden => "The HRMS API and WhatsApp gateway keys do not match. Ask the administrator to check the server settings.",
            HttpStatusCode.TooManyRequests => "WhatsApp is busy. Wait a moment and refresh the conversation.",
            HttpStatusCode.NotFound => "This WhatsApp session, message or feature is unavailable. Check the connection.",
            _ => "WhatsApp did not confirm the request. Check the conversation before trying again."
        });
        error.Data["status"] = (int)response.StatusCode;
        throw error;
    }

    private async Task<JsonElement> Json(CommunicationProviderContext ctx, string path, CancellationToken ct,
        object? body = null, string? requestId = null, bool large = false)
    {
        using var response = await Request(ctx, path, body, ct, requestId, large);
        return await response.Content.ReadFromJsonAsync<JsonElement>(ct);
    }

    private async Task<string?> SessionPath(CommunicationProviderContext ctx, bool create, CancellationToken ct)
    {
        var prefix = configuration["OpenWA:SessionPrefix"] ?? "frevo-hrms";
        if (!Regex.IsMatch(prefix, @"^[\w-]{1,36}$")) throw new WhatsAppProblem("Check the WhatsApp session prefix.");
        var name = $"{prefix}-{ctx.Account.ClientId ?? 0}-{ctx.Account.Id}";
        var list = await Json(ctx, "/api/sessions?name=" + Uri.EscapeDataString(name), ct);
        var matches = list.EnumerateArray().Where(s => Field(s, "name") == name).ToArray();
        if (matches.Length > 1) throw new WhatsAppProblem("Multiple connections have the same name. Check the gateway.");
        if (matches.Length == 0 && !create) return null;
        var item = matches.Length == 1 ? matches[0] : await Json(ctx, "/api/sessions", ct, new { name }, "create-" + name);
        if (Field(item, "name") != name || Field(item, "id") is not string id)
            throw new WhatsAppProblem("WhatsApp could not confirm this connection.");
        return "/api/sessions/" + SafeId(id);
    }

    private static WhatsAppConnection State(CommunicationProviderContext ctx, JsonElement state)
    {
        var status = Field(state, "status") ?? "offline";
        var phone = Field(state, "phone")?.TrimStart('+');
        if (status == "ready" && (string.IsNullOrEmpty(phone) || phone != ctx.Account.PhoneNumberId.TrimStart('+')))
            throw new WhatsAppProblem("The linked number differs from the saved business number. Check WhatsApp settings.");
        return new(status, phone);
    }

    public async Task<WhatsAppConnection> Connect(CommunicationProviderContext ctx, string action, CancellationToken ct)
    {
        var path = await SessionPath(ctx, action == "pair", ct);
        if (path == null) return new("disconnected");
        if (action == "stop")
        {
            using var stopped = await Request(ctx, path + "/stop", new {}, ct);
            return new("stopped");
        }
        var state = State(ctx, await Json(ctx, path, ct));
        if (action == "pair" && state.Status is not ("ready" or "qr_ready" or "initializing" or "authenticating" or "restricted"))
        {
            using var started = await Request(ctx, path + "/start", new {}, ct);
            state = State(ctx, await Json(ctx, path, ct));
        }
        if (state.Status != "qr_ready") return state;
        var qr = Field(await Json(ctx, path + "/qr", ct), "qrCode");
        if (qr == null || qr.Length > 300000 || !Regex.IsMatch(qr, "^data:image/png;base64,[A-Za-z0-9+/=]+$"))
            throw new WhatsAppProblem("The QR code expired. Refresh the connection.");
        return state with { Qr = qr };
    }

    public async Task<WhatsAppSession> Ready(CommunicationProviderContext ctx, CancellationToken ct)
    {
        var path = await SessionPath(ctx, false, ct);
        if (path != null && State(ctx, await Json(ctx, path, ct)) is { Status: "ready", Phone: string phone })
            return new(path, phone);
        throw new WhatsAppProblem("WhatsApp is disconnected. Ask an administrator to link the business number in Notifications.");
    }

    public async Task<CommunicationProviderTestResult> TestAsync(CommunicationProviderContext context, CancellationToken cancellationToken)
    {
        var session = await Ready(context, cancellationToken);
        return new() { Success = true, Status = "Healthy", Message = $"WhatsApp connected to +{session.Phone}." };
    }

    public static string Chat(string phone) => Regex.IsMatch(phone, @"^\+[1-9][0-9]{7,14}$")
        ? phone[1..] + "@c.us" : throw new WhatsAppProblem("Check this employee’s mobile number, including the country code.");

    public async Task<string> Send(CommunicationProviderContext ctx, WhatsAppSession session, string phone,
        string text, WhatsAppFile? file, string requestId, CancellationToken ct)
    {
        if (configuration.GetValue<bool>("OutboundDelivery:Suppressed")) throw new WhatsAppProblem("Delivery is disabled on this server.");
        var chatId = Chat(phone);
        if (text.Length > (file == null ? 4096 : 1024)) throw new WhatsAppProblem("Shorten the message or attachment caption.");
        var route = "text";
        object body = new { chatId, text, linkPreview = false };
        if (file == null && string.IsNullOrWhiteSpace(text)) throw new WhatsAppProblem("Write a message or attach a file.");
        if (file != null)
        {
            if (file.Data.Length is 0 or > FileLimit) throw new WhatsAppProblem("Choose a file up to 50 MB.");
            string mimetype = file.Mime.Split(';')[0].Trim().ToLowerInvariant();
            var filename = Path.GetFileName(file.Name.Replace('\\', '/'));
            if (filename.Length is 0 or > 220 || filename.Any(char.IsControl) || !Regex.IsMatch(mimetype, @"^[\w.+-]+/[\w.+-]+$"))
                throw new WhatsAppProblem("Check the file name and type.");
            bool voice = file.Mode == "voice";
            route = file.Mode switch
            {
                "voice" => "audio",
                "sticker" when mimetype == "image/webp" => "sticker",
                "sticker" => throw new WhatsAppProblem("Choose a WebP sticker."),
                "document" => "document",
                _ when mimetype is "image/png" or "image/jpeg" or "image/webp" => "image",
                _ when mimetype.StartsWith("audio/") => "audio",
                _ when mimetype.StartsWith("video/") => "video",
                _ => "document"
            };
            var base64 = Convert.ToBase64String(file.Data);
            if (voice)
            {
                var converted = await Json(ctx, session.Path + "/media/convert/voice", ct, new { base64 }, large: true);
                base64 = Field(converted, "base64") ?? "";
                var bytes = Convert.FromBase64String(base64);
                if (bytes.Length > FileLimit || !bytes.AsSpan().StartsWith("OggS"u8) ||
                    bytes.AsSpan(0, Math.Min(bytes.Length, 256)).IndexOf("OpusHead"u8) < 0)
                    throw new WhatsAppProblem("WhatsApp could not prepare this voice note.");
                mimetype = "audio/ogg; codecs=opus";
                filename = "voice-note.ogg";
            }
            var upload = new Dictionary<string, object> { ["chatId"] = chatId, ["base64"] = base64, ["mimetype"] = mimetype, ["filename"] = filename };
            if (voice) upload["ptt"] = true;
            if (text.Length > 0) upload["caption"] = text;
            body = upload;
        }
        var result = await Json(ctx, session.Path + "/messages/send-" + route, ct, body, requestId, file != null);
        var id = Field(result, "messageId");
        return !string.IsNullOrEmpty(id) && id.Length <= 300 ? id :
            throw new WhatsAppProblem("WhatsApp did not confirm sending. Refresh the chat before sending again.");
    }

    public async Task<CommunicationSendResult> SendAsync(CommunicationProviderContext context, CommunicationSendCommand command, CancellationToken cancellationToken)
    {
        var key = "hrms-queue-" + command.MessageId;
        try
        {
            if (command.MessageId <= 0) throw new WhatsAppProblem("Missing message reference.");
            var session = await Ready(context, cancellationToken);
            var text = command.Body;
            var id = "";
            // Each gateway operation has its own stable key, including multipart campaign replies.
            if (!string.IsNullOrWhiteSpace(text))
                id = await Send(context, session, command.Destination, text, null, key, cancellationToken);
            foreach (long attachmentId in command.AttachmentIds)
            {
                var (attachment, handle) = await storage!.OpenForSystemDeliveryAsync(attachmentId, cancellationToken);
                await using var opened = handle;
                if (opened == null || attachment == null || attachment.ClientId != command.ClientId)
                    throw new WhatsAppProblem("The attachment is no longer available for this client.");
                var file = new WhatsAppFile(attachment.OriginalFileName, attachment.DetectedMimeType ?? "application/octet-stream",
                    await ReadFile(opened.Stream, cancellationToken), "document");
                id = await Send(context, session, command.Destination, "", file, $"{key}-{attachmentId}", cancellationToken);
            }
            if (id == "") throw new WhatsAppProblem("Write a message or attach a file.");
            return new(true, id, key, 200, "", "");
        }
        catch (WhatsAppProblem e) { return new(false, "", key, null, "OpenWA", e.Message); }
        catch (Exception) when (!cancellationToken.IsCancellationRequested)
        {
            return new(false, "", key, null, "Unconfirmed", "Check the WhatsApp chat before sending again. Delivery was not confirmed.");
        }
    }

    public static async Task<byte[]> ReadFile(Stream source, CancellationToken ct)
    {
        using var buffer = new MemoryStream();
        byte[] chunk = new byte[81920];
        int read;
        while ((read = await source.ReadAsync(chunk, ct)) > 0)
        {
            if (buffer.Length + read > FileLimit) throw new WhatsAppProblem("Choose a file up to 50 MB.");
            buffer.Write(chunk, 0, read);
        }
        return buffer.ToArray();
    }
}
