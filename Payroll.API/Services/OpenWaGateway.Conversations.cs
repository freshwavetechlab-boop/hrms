using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Caching.Memory;
using Payroll.API.Models;

namespace Payroll.API.Services;

public sealed record WhatsAppAction(string Action, string RequestId, string? MessageId, string? Text,
    bool ForEveryone = false, string? Emoji = null, string? Type = null, long? StartTime = null);

public sealed partial class OpenWaGateway
{
    // Short-lived references allow attachment controls only for messages returned by this exact thread.
    private readonly MemoryCache known = new(new MemoryCacheOptions { SizeLimit = 10000 });
    private static object Reference(WhatsAppSession session, string phone, string id) => (session, phone, id);

    private static WhatsAppEntry? ParseMessage(JsonElement row, bool live, string chat)
    {
        var id = (live ? null : Field(row, "waMessageId")) ?? Field(row, "id");
        if (string.IsNullOrEmpty(id) || id.Length > 300) return null;
        var thread = Field(row, "chatId");
        if (thread != null && thread != chat && !thread.EndsWith("@lid", StringComparison.Ordinal)
            && thread != chat.Replace("@c.us", "@s.whatsapp.net")) return null;
        var direction = live ? (Flag(row, "fromMe") ? "outbound" : "inbound")
            : Field(row, "direction") switch { "outgoing" => "outbound", "incoming" => "inbound", _ => "" };
        if (direction.Length == 0) return null;
        var type = Field(row, "type") ?? "text";
        var metadata = Child(row, "metadata");
        var raw = Child(row, "media");
        if (raw.ValueKind != JsonValueKind.Object) raw = Child(metadata, "media");
        var once = Flag(row, "isViewOnce") || Flag(row, "viewOnce") || Flag(metadata, "isViewOnce")
            || Flag(metadata, "viewOnce") || Flag(raw, "isViewOnce");
        WhatsAppMedia? media = null;
        if (type != "revoked" && (type is "audio" or "ptt" or "voice" or "image" or "video" or "sticker" or "document"
            || once || raw.ValueKind == JsonValueKind.Object || Flag(row, "hasMedia") || Field(row, "mediaPath") != null))
        {
            var mime = Field(raw, "mimetype") ?? Field(row, "mediaMimetype") ?? "application/octet-stream";
            var kind = type switch
            {
                "ptt" or "voice" or "audio" => "audio",
                "image" or "video" or "document" or "sticker" => type,
                _ => mime.Split('/')[0] is "audio" or "video" or "image" ? mime.Split('/')[0] : "document"
            };
            media = new(kind, mime, Field(raw, "filename") ?? Field(row, "filename") ?? $"WhatsApp {kind}", once);
        }
        DateTimeOffset? time = null;
        if (long.TryParse(Child(row, "timestamp").ToString(), out var ts) && ts is > 0 and < 253402300800000)
            time = DateTimeOffset.FromUnixTimeMilliseconds(ts < 100000000000 ? ts * 1000 : ts);
        else if (DateTimeOffset.TryParse(Field(row, "createdAt") ?? Field(row, "timestamp"), out var date)) time = date;
        var body = type == "revoked" ? "This message was deleted." : Field(row, "body") ?? "";
        if (body.Length > 10000) body = body[..10000];
        var status = type == "revoked" ? "deleted" : direction == "inbound" ? "received" : Field(row, "status") ?? "sent";
        return new(id, direction, body, time, status, media);
    }

    public async Task<WhatsAppEntry[]> History(CommunicationProviderContext ctx, WhatsAppSession session, string phone,
        int count, CancellationToken ct)
    {
        int limit = Math.Clamp(count, 1, 500);
        var chat = Chat(phone);
        var encoded = SafeId(chat);
        var history = new Dictionary<string, WhatsAppEntry>();
        void Merge(JsonElement rows, bool live)
        {
            foreach (var row in rows.EnumerateArray())
            {
                var item = ParseMessage(row, live, chat);
                if (item == null) continue;
                if (history.TryGetValue(item.Id, out var prior))
                {
                    if (prior.Status == "deleted") continue;
                    if (item.Status != "deleted" && (prior.Media?.IsViewOnce == true || item.Media == null))
                        item = item with { Media = prior.Media };
                }
                history[item.Id] = item;
            }
        }
        // A new number may not have a live chat yet. The exact-number stored query still works.
        try
        {
            var live = await Json(ctx, $"{session.Path}/messages/{encoded}/history?limit={limit}&includeMedia=false" +
                (limit > 100 ? "&deep=true" : ""), ct);
            Merge(live, true);
        }
        catch (WhatsAppProblem ex) when (ex.Data["status"] is 404) { }
        var stored = await Json(ctx, $"{session.Path}/messages?chatId={encoded}&limit={Math.Min(limit,100)}&inlineMedia=false&orderBy=timestamp", ct);
        Merge(Child(stored, "messages"), false);
        var entries = history.Values.OrderBy(x => x.Time).TakeLast(limit).ToArray();
        foreach (var entry in entries)
            known.Set(Reference(session, phone, entry.Id), entry, new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(3) });
        return entries;
    }

    private WhatsAppEntry Known(WhatsAppSession session, string phone, string? id)
    {
        if (id == null || !known.TryGetValue<WhatsAppEntry>(Reference(session, phone, id), out var entry)
            || entry == null || entry.Status == "deleted")
            throw new WhatsAppProblem("Refresh the chat to use this message.");
        return entry;
    }

    public async Task<(byte[] Bytes, string Mime)> Media(CommunicationProviderContext ctx, WhatsAppSession session, string phone, string id, CancellationToken ct)
    {
        var item = Known(session, phone, id);
        if (item.Media is not { IsViewOnce: false }) throw new WhatsAppProblem("This file cannot be opened here.");
        using var result = await Request(ctx, $"{session.Path}/messages/{SafeId(Chat(phone))}/{SafeId(id)}/media", null, ct, large: true);
        var mime = result.Content.Headers.ContentType?.MediaType ?? item.Media.Mimetype;
        if (!Regex.IsMatch(mime, @"^(image/(png|jpe?g|gif|webp|avif|bmp)|audio/[\w.+-]+|video/[\w.+-]+|application/pdf)$"))
            mime = "application/octet-stream";
        var data = await ReadFile(await result.Content.ReadAsStreamAsync(ct), ct);
        if (await Ready(ctx, ct) != session) throw new WhatsAppProblem("WhatsApp changed accounts. Refresh the chat.");
        return (data, mime);
    }

    public async Task<string?> Control(CommunicationProviderContext ctx, WhatsAppSession session, string phone,
        WhatsAppAction action, string key, CancellationToken ct)
    {
        if (action.Action == "call")
        {
            if (action.Type is not ("audio" or "video") || action.StartTime == null)
                throw new WhatsAppProblem("Choose a voice or video call.");
            var result = await Json(ctx, session.Path + "/calls/link", ct, new { type = action.Type, startTime = action.StartTime }, key);
            var link = Field(result, "link") ?? "";
            var kind = action.Type == "audio" ? "voice" : "video";
            if (!Regex.IsMatch(link, @"\Ahttps://call\.whatsapp\.com/" + kind + @"/[A-Za-z0-9_-]{8,200}\z"))
                throw new WhatsAppProblem("WhatsApp did not return a valid call link.");
            return link;
        }
        var item = Known(session, phone, action.MessageId);
        var chatId = Chat(phone);
        var messageId = item.Id;
        object payload = action.Action switch
        {
            "react" when action.Emoji is { Length: <= 32 } => new { chatId, messageId, emoji = action.Emoji },
            "edit" when item.Direction == "outbound" && !string.IsNullOrWhiteSpace(action.Text) && action.Text.Length <= 4096
                => new { chatId, messageId, body = action.Text },
            "delete" when !action.ForEveryone || item.Direction == "outbound" => new { chatId, messageId, forEveryone = action.ForEveryone },
            _ => throw new WhatsAppProblem("This action is unavailable for this message.")
        };
        await Json(ctx, $"{session.Path}/messages/{action.Action}", ct, payload, key);
        known.Remove(Reference(session, phone, messageId));
        return null;
    }
}
