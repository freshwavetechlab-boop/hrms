using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class AgenticEndpoints
{
    public static void MapAgenticSuggestions(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        app.MapPost("/api/agentic/transcribe", async (string purpose, string language, int? clientId,
            InternalInterviewSpeechService speech, HttpContext context, CancellationToken ct) =>
        {
            context.Response.Headers.CacheControl = "private, no-store";
            var actor = currentUser(context);
            if (!CanDictate(actor, purpose, clientId)) return Results.StatusCode(403);
            var mime = context.Request.ContentType?.Split(';')[0];
            if (language is not ("hi" or "en") || mime is not ("audio/webm" or "audio/ogg" or "audio/wav" or "audio/mp4"))
                return Results.BadRequest(new { error = "Select Hindi or English and record a supported audio clip." });
            const int limit = 4 * 1024 * 1024;
            if (context.Request.ContentLength is not (> 0 and <= limit)) return Results.StatusCode(413);
            try
            {
                var bytes = await InternalInterviewSpeechService.ReadBoundedAsync(context.Request.Body, limit, ct);
                using var content = new ByteArrayContent(bytes);
                content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue(mime);
                // Negative IDs form a separate per-user rate bucket. Never attach prompt audio to an interview.
                var response = await speech.SendAsync(-actor.Id, "transcribe", content, language, ct);
                return Results.Ok(new { text = InternalInterviewSpeechService.ParseTranscript(response) });
            }
            catch (InternalInterviewException error) { return Results.Json(new { error = error.Message }, statusCode: error.StatusCode); }
        });
        app.MapPost("/api/agentic/suggestions", async (AgenticSuggestionRequest request, AgenticSuggestionService service, HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "private, no-store";
            try { return Results.Ok(await service.SuggestAsync(request, currentUser(context), context.RequestAborted)); }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        });
    }

    internal static bool CanDictate(AuthUser user, string purpose, int? clientId)
    {
        if (user.Id <= 0 || !user.IsActive || user.MustChangePassword) return false;
        if (purpose == "hiring")
        {
            try { RecruitmentQuickRepository.RequireAccess(clientId ?? 0, user); return true; }
            catch (UnauthorizedAccessException) { return false; }
        }
        if (purpose == "analytics") return FrevoPilotAnalyticsService.CanUse(user);
        return purpose == "assistant" && (FrevoPilotAnalyticsService.CanUse(user)
            || user.Permissions.Any(p => p.StartsWith("recruitment.", StringComparison.OrdinalIgnoreCase)
                || p.StartsWith("payroll.", StringComparison.OrdinalIgnoreCase) || p == "settings.manage"));
    }
}
