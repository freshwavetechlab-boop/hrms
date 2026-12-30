using System.Text.Json;

namespace Payroll.API.Services;

public sealed partial class RecruitmentAiScoringService
{
    // Reuse the active global provider, quotas, credential protection, CPU admission
    // and usage ledger. This task is not analytics SQL planning or a business write.
    internal async Task<(JsonElement Payload, string Model)> GenerateAgenticSuggestionsAsync(
        string prompt, string instruction, CancellationToken ct, bool localOnly = false)
    {
        var (models, autoSwitch) = await LoadProviderCandidatesAsync(GlobalClientId, null, ct, localOnly: localOnly);
        if (models.Count == 0 || !await EnterInferenceAsync(models, ct))
        {
            if (!localOnly) throw new InvalidOperationException("FrevoPilot suggestions are unavailable.");
            if (models.Count == 0) throw new LocalLlmException("ConfigurationError", "No active FrevoPilot model is configured.");
            throw new LocalLlmException("LocalBusy", "FrevoPilot is busy. No request was sent. Retry when the current request finishes.");
        }
        try
        {
            LocalLlmException? failure = null;
            foreach (var model in models)
            {
                var key = TryUnprotect(model.ApiKeyCipherText);
                if (MonthlyLimitReached(model) || string.IsNullOrWhiteSpace(key))
                {
                    if (localOnly) failure ??= MonthlyLimitReached(model)
                        ? new("UsageLimitReached", "The FrevoPilot model has reached its monthly limit.")
                        : new("ConfigurationError", "Check the FrevoPilot model credential in AI Integrations.");
                    if (autoSwitch) continue;
                    break;
                }
                using var attempt = CancellationTokenSource.CreateLinkedTokenSource(ct);
                // Hiring uses the local transport's configured deadline, which starts after CPU admission.
                if (!localOnly) attempt.CancelAfter(TimeSpan.FromSeconds(12));
                try
                {
                    var sent = localOnly && LocalLlmProtocol.IsLocal(model.ProviderCode)
                        ? await SendLocalWithQueueAsync(model, key, prompt, instruction, null, attempt.Token, queueSeconds: 3)
                        : await SendProviderAsync(model, key, prompt, instruction, 2200, null, "", attempt.Token);
                    if (ProviderRequestWasSent(sent.Status))
                        await RecordProviderUsageAsync(model, sent.Body, sent.Success, true,
                            sent.Success ? "" : "Agentic setup suggestions unavailable.", ct);
                    if (sent.Success)
                    {
                        using var json = JsonDocument.Parse(ExtractResponseJson(sent.Body, model.ProviderCode));
                        if (json.RootElement.ValueKind == JsonValueKind.Object)
                            return (json.RootElement.Clone(), model.ModelName);
                    }
                    else if (localOnly)
                    {
                        failure = new(sent.Status, LocalSuggestionError(sent.Status, sent.HttpStatus, sent.Error));
                        // All local models share the same CPU gate and recovery window.
                        if (sent.Status is "LocalBusy" or "TimedOut" || sent.HttpStatus is 429 or 504) break;
                    }
                }
                catch (JsonException) { }
                catch (OperationCanceledException) when (!ct.IsCancellationRequested) { }
                if (!autoSwitch) break;
            }
            if (failure is not null) throw failure;
            throw new InvalidOperationException("FrevoPilot suggestions are unavailable.");
        }
        finally { inferenceGate.Release(); }
    }

    internal static string LocalSuggestionError(string status, int? http, string detail) => (status, http) switch
    {
        // LocalBusy is generated at admission, before sending any HTTP request.
        ("LocalBusy", _) => detail,
        (_, 504) => "The FrevoPilot gateway timed out (HTTP 504). Retry in 90 seconds or fill the card manually.",
        ("TimedOut", _) => "FrevoPilot reached the configured model timeout. Retry in 90 seconds or fill the card manually.",
        (_, 429) => "FrevoPilot is busy. Wait for the current request to finish and retry.",
        (_, 401 or 403) or ("ConfigurationError", _) => "Check the FrevoPilot model settings and credentials in AI Integrations.",
        ("InputTooLarge", _) or (_, 413) => "Shorten the hiring brief and try again.",
        ("InvalidResponse" or "OutputTruncated", _) => "FrevoPilot returned an incomplete draft. Try a shorter brief or fill the card manually.",
        _ => "FrevoPilot could not reach the configured model. Retry or fill the card manually."
    };
}
