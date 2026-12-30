using System.Net.Http.Headers;
using System.Text.Json;
using Microsoft.Extensions.Caching.Memory;
using Payroll.API.Models;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

public sealed class InternalInterviewSpeechService(IConfiguration configuration, IHttpClientFactory clients, EngineRuntimeMonitor monitor,
    FrevMeetSettingsStore? settings = null) : IDisposable
{
    private readonly SemaphoreSlim admission = new(2, 2);
    private readonly MemoryCache rateWindows = new(new MemoryCacheOptions { SizeLimit = 1024 });
    private readonly object gate = new();
    public const int MaxAudioBytes = 12 * 1024 * 1024;
    internal static bool Configured(IConfiguration config) =>
        config.GetValue("InternalInterviews:SpeechEnabled", false) &&
        ValidEndpoint(config["InternalInterviews:SpeechBaseUrl"], config["InternalInterviews:SpeechApiKey"], out _);

    private static bool ValidEndpoint(string? url, string? key, out Uri? endpoint) =>
        Uri.TryCreate(url, UriKind.Absolute, out endpoint) && endpoint.Scheme is "http" or "https"
        && endpoint.UserInfo.Length == 0 && endpoint.Query.Length == 0 && endpoint.Fragment.Length == 0
        && key is { Length: >= 32 } && !string.IsNullOrWhiteSpace(key);
    public void RequireEnabled() => Require(configuration.GetValue("InternalInterviews:SpeechEnabled", false),
        "STT/TTS is disabled. Video calls and consented typed answers remain available.", 503);

    private async Task RequireNotPausedAsync(CancellationToken ct)
    {
        Require(settings == null || !(await settings.PausesAsync(ct)).Speech,
            "FrevSpeech is paused. You can still type answers.", 503);
    }

    // Older FrevSpeech reads only text. Keep delivery hints separate from the
    // spoken words and derive them from the authorised turn, never from user input.
    internal static JsonContent SynthesisPrompt(InternalInterviewEvent turn, string language, string? clarification)
    {
        var delivery = clarification is not null ? "clarification"
            : turn.Kind == "introduction" ? "welcome"
            : turn.QuestionEventId.HasValue ? "follow-up" : "question";
        return JsonContent.Create(new
        {
            text = clarification ?? turn.Text,
            delivery,
            lipSync = "v1",
            locale = language == "hi" ? "hi-IN" : "en-IN",
            voice = "interviewer-female"
        });
    }

    // Coalesce retries and replays per room and question. A browser disconnect
    // stops its wait without cancelling inference for other live interviews.
    internal async Task<string> ClarificationAsync(InternalInterviewEvent turn, string language, InternalInterviewAiService? ai, CancellationToken ct)
    {
        RequireEnabled();
        await RequireNotPausedAsync(ct);
        var key = ("clarify", turn.InterviewId, turn.Id);
        Task<string> pending;
        lock (gate)
        {
            if (!rateWindows.TryGetValue<Task<string>>(key, out var existing) || existing is null)
            {
                if (ai is null) throw new InternalInterviewException(409, "Request a simpler version first.");
                pending = ai.ClarifyAsync(turn.Text, language, CancellationToken.None);
                rateWindows.Set(key, pending, new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5) });
                _ = pending.ContinueWith(t => { _ = t.Exception; }, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
            }
            else pending = existing;
        }
        try { return await pending.WaitAsync(TimeSpan.FromSeconds(12), ct); }
        catch (TimeoutException) { throw new InternalInterviewException(504, "Still preparing a simpler version. Try again shortly or ask the panel."); }
        catch (Exception ex) when (!ct.IsCancellationRequested && ex is InternalInterviewException or HttpRequestException or OperationCanceledException or JsonException)
        {
            throw new InternalInterviewException(503, "A simpler version is unavailable. Replay the original question or ask the panel.");
        }
    }
    public async Task<byte[]> SendAsync(long interviewId, string operation, HttpContent content, string language, CancellationToken ct)
    {
        RequireEnabled();
        await RequireNotPausedAsync(ct);
        Require(operation is "transcribe" or "synthesize" && language is "en" or "hi", "Unsupported speech request.");
        var options = configuration.GetSection("InternalInterviews").Get<InternalInterviewOptions>() ?? new();
        Require(ValidEndpoint(options.SpeechBaseUrl, options.SpeechApiKey, out var endpoint),
            "The private local speech service is not configured. Typed answers remain available.", 503);
        lock (gate)
        {
            var key = $"{interviewId}:{operation}";
            rateWindows.TryGetValue<(DateTime Start, int Count)>(key, out var window);
            if (window.Start < DateTime.UtcNow.AddMinutes(-1)) window = (DateTime.UtcNow, 0);
            Require(window.Count < 8, "Speech request limit reached. Wait a minute and retry.", 429);
            rateWindows.Set(key, (window.Start, window.Count + 1), new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(2) });
        }
        Require(await admission.WaitAsync(TimeSpan.FromSeconds(1), ct), "Local speech is busy. Retry shortly or type your answer.", 429);
        using var observation = interviewId > 0 ? monitor.Observe("internal-interview") : null;
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct); timeout.CancelAfter(TimeSpan.FromSeconds(90));
            using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(endpoint!.ToString().TrimEnd('/') + "/" + operation));
            request.Headers.Add("X-Speech-Key", options.SpeechApiKey); request.Headers.Add("X-Language", language); request.Content = content;
            using var response = await clients.CreateClient("InternalInterview").SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            Require(response.IsSuccessStatusCode, $"Local speech returned HTTP {(int)response.StatusCode}. No transcript was saved; retry or enter a typed answer.", 502);
            var bytes = await ReadBoundedAsync(await response.Content.ReadAsStreamAsync(timeout.Token), operation == "synthesize" ? MaxAudioBytes : 65536, timeout.Token);
            if (operation == "synthesize") Require(bytes.Length >= 12 && bytes.AsSpan(0, 4).SequenceEqual("RIFF"u8) && bytes.AsSpan(8, 4).SequenceEqual("WAVE"u8), "The local voice service returned invalid audio.", 502);
            if (observation != null) observation.Succeeded = true;
            return bytes;
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested) { throw new InternalInterviewException(504, "Local speech timed out. No answer was submitted; you can retry or type it."); }
        catch (HttpRequestException) { throw new InternalInterviewException(502, "The local speech service is unreachable. You can still type your answer."); }
        finally { admission.Release(); }
    }

    internal static async Task<byte[]> ReadBoundedAsync(Stream stream, int maximum, CancellationToken ct)
    {
        using var output = new MemoryStream(); var buffer = new byte[8192]; int read;
        while ((read = await stream.ReadAsync(buffer, ct)) > 0)
        { Require(output.Length + read <= maximum, "Speech payload exceeds the permitted size.", 413); output.Write(buffer, 0, read); }
        return output.ToArray();
    }
    public static string ParseTranscript(byte[] json)
    {
        try
        {
            using var data = JsonDocument.Parse(json);
            Require(data.RootElement.TryGetProperty("text", out var text) && text.ValueKind == JsonValueKind.String
                && text.GetString()!.Length is > 0 and <= 8000, "No usable speech transcript was detected. Type the answer or try recording again.", 422);
            return data.RootElement.GetProperty("text").GetString()!;
        }
        catch (JsonException) { throw new InternalInterviewException(502, "The local speech service returned invalid transcript JSON."); }
    }
    public void Dispose() { admission.Dispose(); rateWindows.Dispose(); }
}
