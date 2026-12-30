using System.Text.Json;
using System.Text.Json.Serialization;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.WebUtilities;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal sealed record RelayGrant(
    [property: JsonPropertyName("url")] string Url,
    [property: JsonPropertyName("ticket")] string Ticket)
{
    [JsonPropertyName("transport")] public string Transport => DevSetuRelay.Name;
    public override string ToString() => "DevSetu voice grant";
}

internal sealed record DevSetuRelay(string WebSocketUrl, string TicketEndpoint)
{
    internal const string Name = "devsetu-websocket";
    internal const string LegacyName = "DevSetu WebSocket Relay";
    internal const string DefaultOrigin = "https://tserver2.eeslindia.org";
    internal const string DefaultTicket = DefaultOrigin + "/devsetu/v1/voice-relay/ticket";
    internal const string DefaultSocket = "wss://tserver2.eeslindia.org/devsetu/v1/voice-relay/ws";

    internal static string Origin(IConfiguration config) =>
        config["InternalInterviews:DevSetuTicketOrigin"]?.TrimEnd('/') ?? DefaultOrigin;

    internal static DevSetuRelay Defaults(IConfiguration config, bool meeting = false)
    {
        var origin = Origin(config);
        if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri) || uri.Scheme != "https"
            || uri.UserInfo != "" || !uri.GetLeftPart(UriPartial.Authority).Equals(origin, StringComparison.OrdinalIgnoreCase))
            return new("", "");
        var path = meeting ? "/devsetu/v1/frevmeet/" : "/devsetu/v1/voice-relay/";
        return new("wss://" + uri.Authority + path + "ws", origin + path + (meeting ? "control" : "ticket"));
    }

    // A portal URL edit must never send the issuer credential to an untrusted host.
    internal void ValidateEndpoints(IConfiguration configuration)
    {
        var trusted = Origin(configuration);
        if (!Uri.TryCreate(TicketEndpoint, UriKind.Absolute, out var ticket) || ticket.Scheme != "https"
            || !ticket.GetLeftPart(UriPartial.Authority).Equals(trusted, StringComparison.OrdinalIgnoreCase)
            || !Uri.TryCreate(WebSocketUrl, UriKind.Absolute, out var ws) || ws.Scheme != "wss"
            || ws.Authority != ticket.Authority || ws.UserInfo != "" || ticket.UserInfo != "")
            throw new InternalInterviewException(400, "Use HTTPS and WSS endpoints on the trusted DevSetu server.");
    }

    internal static string BrowserOrigin(string? origin)
    {
        if (origin is not { Length: > 0 and <= 240 } || !Uri.TryCreate(origin, UriKind.Absolute, out var url)
            || url.Scheme != "https" || url.UserInfo != "" || origin != url.GetLeftPart(UriPartial.Authority))
            throw new InternalInterviewException(400, "DevSetu voice requires an HTTPS portal. Open FrevOne over HTTPS.");
        return origin;
    }

    internal async Task<RelayGrant> IssueAsync(IHttpClientFactory clients, string secret, string roomId,
        string participantId, string origin, CancellationToken ct)
    {
        BrowserOrigin(origin);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(8));
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, TicketEndpoint) {
                Content = JsonContent.Create(new { roomId, participantId, origin })
            };
            request.Headers.Authorization = Authorization(secret);
            using var response = await clients.CreateClient("InternalInterview")
                .SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            if (response.StatusCode == System.Net.HttpStatusCode.Unauthorized)
                throw new InternalInterviewException(502, "DevSetu declined the issuer credential. Check the FrevOne relay signing secret.");
            response.EnsureSuccessStatusCode();
            await using var body = await response.Content.ReadAsStreamAsync(timeout.Token);
            var bytes = await InternalInterviewSpeechService.ReadBoundedAsync(body, 16384, timeout.Token);
            using var json = JsonDocument.Parse(bytes);
            if (json.RootElement.ValueKind == JsonValueKind.Object && json.RootElement.TryGetProperty("ticket", out var value)
                && value.ValueKind == JsonValueKind.String && value.GetString() is { Length: 43 } ticket
                && ticket.All(ch => char.IsAsciiLetterOrDigit(ch) || ch is '_' or '-'))
                return new(WebSocketUrl, ticket);
        }
        catch (Exception e) when (e is HttpRequestException or IOException or JsonException or InternalInterviewException { StatusCode: 413 }
            || e is OperationCanceledException && !ct.IsCancellationRequested)
        {
            throw new InternalInterviewException(502, "Could not obtain a voice ticket. Check the DevSetu ticket endpoint.");
        }
        throw new InternalInterviewException(502, "DevSetu did not return a valid voice ticket.");
    }

    internal static AuthenticationHeaderValue Authorization(string secret) => new("Bearer",
        WebEncoders.Base64UrlEncode(HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), "devsetu-frevone-voice-ticket-v1"u8)));
}
