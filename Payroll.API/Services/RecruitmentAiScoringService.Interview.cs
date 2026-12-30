using System.Text.Json;
using System.Text.Json.Nodes;
using Payroll.API.Models;

namespace Payroll.API.Services;

public sealed partial class RecruitmentAiScoringService
{
    // Resolve the global ACTIVE selection for each turn. The pool's automatic
    // failover must never forward interview evidence to a different provider.
    internal Task<JsonElement?> GenerateInterviewJsonAsync(long? legacyLocalId, string prompt, string instruction, CancellationToken ct)
    {
        async Task<RecruitmentAiScoringSecretRow?> Load(long? id)
        {
            var (models, _) = await LoadProviderCandidatesAsync(GlobalClientId, id, ct, force: true, localOnly: id.HasValue);
            return models.FirstOrDefault();
        }
        return RunInterviewProviderAsync(legacyLocalId, prompt, instruction, Load,
            (model, body, success, message) => RecordProviderUsageAsync(model, body, success, true, message, ct), ct);
    }

    internal async Task<JsonElement?> RunInterviewProviderAsync(long? legacyLocalId, string prompt, string instruction,
        Func<long?, Task<RecruitmentAiScoringSecretRow?>> load,
        Func<RecruitmentAiScoringSecretRow, string, bool, string, Task> recordUsage, CancellationToken ct)
    {
        var model = await load(null);
        if (model?.IsPrimary != true)
        {
            if (legacyLocalId is not > 0) return null;
            model = await load(legacyLocalId);
            if (model is null || model.Id != legacyLocalId || !LocalLlmProtocol.IsLocal(model.ProviderCode))
                throw new InternalInterviewException(503, "Check the saved local interview model or activate a model in Security → Integrations.");
        }
        if (model.ClientId != GlobalClientId || !model.IsActive || !model.EnableAiScoring ||
            !SupportedProviders.ContainsKey(model.ProviderCode) || string.IsNullOrWhiteSpace(model.ModelName) ||
            NormalizeProvider(model.ProviderCode) == "OpenAICompatible" && !IsValidProviderEndpoint(model.EndpointUrl))
            throw new InternalInterviewException(503, "Check the active FrevoPilot model in Security → Integrations.");
        if (MonthlyLimitReached(model)) throw new InternalInterviewException(429, "The selected model's monthly request limit has been reached.");
        var key = TryUnprotect(model.ApiKeyCipherText);
        if (string.IsNullOrWhiteSpace(key)) throw new InternalInterviewException(503, "Check the saved FrevoPilot credential in Security → Integrations.");

        var local = LocalLlmProtocol.IsLocal(model.ProviderCode);
        var response = await SendProviderAsync(model, key, local ? prompt : RedactInterviewContacts(prompt),
            instruction, 4096, null, "", ct);
        var valid = false;
        try
        {
            if (!response.Success)
            {
                // Cloud error bodies can echo credentials or candidate text. The
                // local adapter already produces safe, actionable cooldown errors.
                if (local) throw new InternalInterviewException(502, response.Error);
                throw (response.Status, response.HttpStatus) switch
                {
                    ("TimedOut", _) or (_, 504) => new InternalInterviewException(504, "The selected interview model timed out. Retry later."),
                    (_, 429) => new InternalInterviewException(429, "The selected interview model is rate limited. Retry later."),
                    (_, 401 or 403) => new InternalInterviewException(503, "Check the selected model's credentials in Security → Integrations."),
                    _ => new InternalInterviewException(502, "The selected interview model is unavailable. Check Security → Integrations.")
                };
            }
            using var json = JsonDocument.Parse(ExtractResponseJson(response.Body, model.ProviderCode, requireComplete: true));
            if (json.RootElement.ValueKind != JsonValueKind.Object || !json.RootElement.EnumerateObject().Any())
                throw new JsonException();
            valid = true;
            return json.RootElement.Clone();
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or IndexOutOfRangeException or LocalLlmException)
        {
            throw new InternalInterviewException(502, "FrevoPilot returned an incomplete or invalid interview response. No draft was applied.");
        }
        finally
        {
            if (ProviderRequestWasSent(response.Status))
                await recordUsage(model, response.Body, valid, valid ? "" : response.HttpStatus == 429
                    ? "Interview provider rate limited (429)." : "Interview inference failed.");
        }
    }

    private static readonly JsonSerializerOptions InterviewContactJson = new(JsonSerializerOptions.Default)
    {
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping
    };

    private static string RedactInterviewContacts(string prompt)
    {
        // Redact string values only. Event identifiers must remain JSON numbers
        // even when they happen to be as long as phone numbers.
        var root = JsonNode.Parse(prompt) as JsonObject ?? throw new InternalInterviewException(422, "Invalid interview input.");
        Redact(root);
        return root.ToJsonString(InterviewContactJson);

        static void Redact(JsonNode? node)
        {
            if (node is JsonValue value && value.TryGetValue<string>(out var text))
            {
                var redacted = RedactPersonalData(text);
                if (redacted != text) value.ReplaceWith(redacted);
            }
            else if (node is JsonObject obj)
                foreach (var child in obj.ToArray()) Redact(child.Value);
            else if (node is JsonArray array)
                foreach (var child in array.ToArray()) Redact(child);
        }
    }
}
