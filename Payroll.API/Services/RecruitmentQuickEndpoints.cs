using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class RecruitmentQuickEndpoints
{
    public static void MapQuickRecruitment(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        var quick = app.MapGroup("/api/recruitment/quick/roles");
        quick.MapPost("/skill-options", (int clientId, QuickRoleSkills request, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.SkillOptionsAsync(clientId, request, currentUser(context), context.RequestAborted)));
        quick.MapPost("/suggest", (int clientId, QuickRolePrompt request, RecruitmentAiScoringService ai, IConfiguration configuration, HttpContext context) =>
            RunAsync(() => RecruitmentQuickRepository.SuggestRoleAsync(clientId, request, currentUser(context), configuration,
                (prompt, instruction, ct) => ai.GenerateAgenticSuggestionsAsync(prompt, instruction, ct, localOnly: true),
                context.RequestAborted)));
        quick.MapPost("/guided", (int clientId, GuidedQuickRole request, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.SaveGuidedAsync(clientId, request, currentUser(context))));
        quick.MapPost("/{requisitionId:long}/launch", (int clientId, long requisitionId, QuickRolePublication publication, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.PublishAsync(clientId, requisitionId, currentUser(context), publication)));
        quick.MapPost("", (int clientId, SaveRecruitmentQuickRole request, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.SaveAsync(clientId, request, currentUser(context))));
        quick.MapPost("/{requisitionId:long}/publish", (int clientId, long requisitionId, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.PublishAsync(clientId, requisitionId, currentUser(context))));
        quick.MapPost("/bulk", (int clientId, bool confirm, RecruitmentQuickBulkRequest request, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.BulkRolesAsync(clientId, request, currentUser(context), confirm, context.RequestAborted)));
        quick.MapGet("/bulk/export", (int clientId, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.ExportBulkHiringAsync(clientId, currentUser(context), context.RequestAborted)));
        var candidates = app.MapGroup("/api/recruitment/quick/bulk-candidates");
        candidates.MapPost("/intake-job", (int clientId, RecruitmentQuickCandidateIntake intake, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.EnsureCandidateIntakeAsync(clientId, intake, currentUser(context))));
        candidates.MapGet("/replacement-employees", (int clientId, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.GetReplacementEmployeesAsync(clientId, currentUser(context))));
        candidates.MapPost("/replacement", (int clientId, RecruitmentQuickReplacement replacement,
            RecruitmentQuickRepository recruitment, EmployeeRepository employees, HttpContext context) =>
            RunAsync(() => recruitment.ApplyReplacementAsync(clientId, replacement, currentUser(context), employees)));
        candidates.MapGet("/choices", (int clientId, RecruitmentTalentRepository talent, RecruitmentPipelineRepository pipelines, HttpContext context) =>
            RunAsync(() => talent.GetBulkCandidateJobChoicesAsync(clientId, currentUser(context), pipelines, context.RequestAborted)));
        candidates.MapPost("/template", (int clientId, bool includeExisting, long[] postingIds,
            RecruitmentTalentRepository talent, RecruitmentPipelineRepository pipelines, HttpContext context) =>
            RunAsync(() => talent.GetBulkCandidateTemplateAsync(clientId, postingIds, includeExisting, currentUser(context), pipelines, context.RequestAborted)));
        candidates.MapPost("/jobs", (int clientId, long[] postingIds, RecruitmentTalentRepository talent, RecruitmentPipelineRepository pipelines, HttpContext context) =>
            RunAsync(() => talent.BulkCandidateJobsAsync(clientId, postingIds, currentUser(context), pipelines)));
        candidates.MapPost("/export", (int clientId, long[] postingIds, RecruitmentTalentRepository talent, RecruitmentPipelineRepository pipelines, HttpContext context) =>
            RunAsync(() => talent.ExportBulkCandidatesAsync(clientId, postingIds, currentUser(context), pipelines, context.RequestAborted)));
        candidates.MapPost("", (int clientId, bool confirm, RecruitmentTalentRepository talent, RecruitmentPipelineRepository pipelines,
            RecruitmentPipelineActionService actions, RecruitmentCandidateActionRepository candidateActions, RecruitmentCaseRepository hiringCases,
            RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(async () =>
            {
                IFormCollection? form = context.Request.HasFormContentType ? await context.Request.ReadFormAsync(context.RequestAborted) : null;
                var batch = form is null ? await context.Request.ReadFromJsonAsync<RecruitmentQuickCandidateBatch>(context.RequestAborted)
                    : JsonSerializer.Deserialize<RecruitmentQuickCandidateBatch>(form["batch"].ToString(), new JsonSerializerOptions(JsonSerializerDefaults.Web));
                if (batch is null) throw new InvalidOperationException("Select a completed candidate workbook.");
                return await talent.BulkCandidatesAsync(clientId, batch, currentUser(context), confirm, form?.Files,
                    pipelines, actions, candidateActions, hiringCases, recruitment, context.Connection.RemoteIpAddress?.ToString() ?? "",
                    context.Request.Headers.UserAgent.ToString(), context.RequestAborted);
            })).DisableAntiforgery();
        app.MapPost("/api/recruitment/quick/offers/preview", (int clientId, QuickOfferPreviewRequest request,
            RecruitmentLifecycleNotificationService mail, HttpContext context) =>
            RunAsync(() => mail.PreviewQuickOfferAsync(clientId, request, currentUser(context))));
        app.MapPost("/api/recruitment/quick/offers/{offerId:long}/retry-email", (long offerId, int clientId, RecruitmentTalentRepository talent, HttpContext context) =>
            RunAsync(async () =>
            {
                await talent.RetryQuickOfferMailAsync(offerId, clientId, currentUser(context));
                return new { status = "Queued" };
            }));
    }

    private static async Task<IResult> RunAsync<T>(Func<Task<T>> run)
    {
        try { return Results.Ok(await run()); }
        catch (UnauthorizedAccessException) { return Results.StatusCode(StatusCodes.Status403Forbidden); }
        catch (RecruitmentDocumentCollectionValidationException error) { return Results.BadRequest(new { error = error.Message }); }
        catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        catch (JsonException) { return Results.BadRequest(new { error = "The bulk request could not be read." }); }
    }
}
