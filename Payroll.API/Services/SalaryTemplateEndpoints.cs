using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.DataProtection;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class SalaryTemplateEndpoints
{
    private const string TemplateRoute = "/api/clients/{clientId:int}/salary-templates/{templateId:long}";

    public static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser, Func<HttpContext, int, bool> canAccessClient)
    {
        app.MapPost("/api/clients/{clientId:int}/salary-templates", async (int clientId, SalaryTemplateCreateRequest request, SettingsRepository repository, HttpContext context) =>
        {
            if (clientId <= 0) return Results.BadRequest(new { error = "Select a client." });
            if (!canAccessClient(context, clientId) || !PayrollAdvisorService.CanAccess(currentUser(context), clientId)) return Results.StatusCode(403);
            try
            {
                var saved = await repository.CreateClientSalaryTemplateAsync(clientId, request);
                return Results.Created($"/api/clients/{clientId}/salary-templates/{saved["id"]}", saved);
            }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        }).WithName("CreateClientSalaryTemplate").WithOpenApi();

        app.MapPost("/api/clients/{clientId:int}/salary-templates/bulk-delete", async (int clientId,
            SalaryTemplateBulkDeleteRequest request, SettingsRepository repository, HttpContext context) =>
        {
            var actor = currentUser(context);
            if (!canAccessClient(context, clientId) || !SelectedClientAccess.IsUnrestrictedAdministrator(actor))
                return Results.StatusCode(403);
            try
            {
                return Results.Ok(await repository.BulkDeleteSalaryTemplatesAsync(clientId, request, actor.Email));
            }
            catch (System.Data.DBConcurrencyException error) { return Results.Conflict(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        }).AddEndpointFilter(HandleMappingRead).WithName("BulkDeleteClientSalaryTemplates").WithOpenApi();

        app.MapPut(TemplateRoute, async (int clientId, long templateId, SalaryTemplateUpdateRequest request,
            SettingsRepository repository, IDataProtectionProvider protection, HttpContext context) =>
        {
            var actor = currentUser(context);
            if (!canAccessClient(context, clientId) || !PayrollAdvisorService.CanAccess(actor, clientId)
                || request.Revision is not null && !SettingsRepository.CanReviewSalaryImpact(actor, clientId)) return Results.StatusCode(403);
            try
            {
                var saved = await repository.UpdateClientSalaryTemplateAsync(clientId, templateId, request, actor,
                    protection.CreateProtector("HRMS.SalaryTemplate.CTCImpact.v1"));
                return saved is null ? Results.NotFound() : Results.Ok(saved);
            }
            catch (System.Data.DBConcurrencyException error) { return Results.Conflict(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        }).WithName("UpdateClientSalaryTemplate").WithOpenApi();

        app.MapGet("/api/clients/{clientId:int}/salary-templates/drafts", async (int clientId,
            SettingsRepository repository, HttpContext context) =>
        {
            if (clientId <= 0 || !canAccessClient(context, clientId) || !SettingsRepository.CanReviewSalaryImpact(currentUser(context), clientId))
                return Results.StatusCode(403);
            context.Response.Headers.CacheControl = "no-store";
            return Results.Ok(await repository.ListSalaryTemplateDraftsAsync(clientId));
        }).WithName("ListClientSalaryTemplateDrafts").WithOpenApi();

        app.MapGet(TemplateRoute + "/draft", async (int clientId, long templateId, SettingsRepository repository, HttpContext context) =>
        {
            if (!canAccessClient(context, clientId) || !PayrollAdvisorService.CanAccess(currentUser(context), clientId))
                return Results.StatusCode(403);
            context.Response.Headers.CacheControl = "no-store";
            var draft = await repository.GetSalaryTemplateDraftAsync(clientId, templateId);
            return draft is null ? Results.NotFound() : Results.Ok(draft);
        }).WithName("GetClientSalaryTemplateDraft").WithOpenApi();

        app.MapGet(TemplateRoute + "/revision-date", async (int clientId, long templateId, SettingsRepository repository, HttpContext context) =>
        {
            if (!canAccessClient(context, clientId) || !PayrollAdvisorService.CanAccess(currentUser(context), clientId))
                return Results.StatusCode(403);
            context.Response.Headers.CacheControl = "no-store";
            var date = await repository.GetSalaryTemplateRevisionDateAsync(clientId, templateId);
            return date is null ? Results.NotFound() : Results.Ok(date);
        }).WithName("GetSalaryTemplateRevisionDate").WithOpenApi();

        app.MapPut(TemplateRoute + "/revision-date", async (int clientId, long templateId, SalaryTemplateRevisionDateChange change,
            SettingsRepository repository, HttpContext context) =>
        {
            if (!canAccessClient(context, clientId) || !SettingsRepository.CanReviewSalaryImpact(currentUser(context), clientId))
                return Results.StatusCode(403);
            try
            {
                var date = await repository.UpdateSalaryTemplateRevisionDateAsync(clientId, templateId, change);
                return date is null ? Results.NotFound() : Results.Ok(date);
            }
            catch (System.Data.DBConcurrencyException error) { return Results.Conflict(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        }).WithName("UpdateSalaryTemplateRevisionDate").WithOpenApi();

        app.MapPost(TemplateRoute + "/ctc-impact", async (int clientId, long templateId, SalaryTemplateCtcImpactRequest request,
            SettingsRepository repository, IDataProtectionProvider protection, HttpContext context) =>
        {
            var actor = currentUser(context);
            if (!canAccessClient(context, clientId) || !SettingsRepository.CanReviewSalaryImpact(actor, clientId)) return Results.StatusCode(403);
            try
            {
                var impact = await repository.PreviewSalaryTemplateCtcImpactAsync(clientId, templateId, request, actor,
                    protection.CreateProtector("HRMS.SalaryTemplate.CTCImpact.v1"));
                return impact is null ? Results.NotFound() : Results.Ok(impact);
            }
            catch (System.Data.DBConcurrencyException error) { return Results.Conflict(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        }).WithName("PreviewClientSalaryTemplateCtcImpact").WithOpenApi();

        app.MapGet(TemplateRoute + "/deletion-preview", async (int clientId, long templateId, SettingsRepository repository, [FromServices] PayslipDesignRepository designs, HttpContext context) =>
        {
            if (!canAccessClient(context, clientId) || !PayrollAdvisorService.CanAccess(currentUser(context), clientId)) return Results.StatusCode(403);
            var (preview, _) = await repository.ReviewSalaryTemplateDeletionAsync(clientId, templateId, designs);
            return preview is null ? Results.NotFound() : Results.Ok(preview);
        }).AddEndpointFilter(HandleMappingRead).WithName("PreviewClientSalaryTemplateDeletion").WithOpenApi();

        app.MapGet(TemplateRoute + "/editable-mappings", async (int clientId, long templateId, int? offset, int? limit, SettingsRepository repository, HttpContext context) =>
        {
            var actor = currentUser(context);
            if (!canAccessClient(context, clientId) || !PayrollAdvisorService.CanAccess(actor, clientId)) return Results.StatusCode(403);
            if (offset is < 0 || limit is < 1 or > 100) return Results.BadRequest(new { error = "Select a valid mapping page." });
            var page = await repository.GetEditableSalaryTemplateMappingsAsync(clientId, templateId, offset ?? 0, limit ?? 25, actor);
            return page is null ? Results.NotFound() : Results.Ok(page);
        }).AddEndpointFilter(HandleMappingRead).WithName("EditableSalaryTemplateMappings").WithOpenApi();

        app.MapPost(TemplateRoute + "/unlink", async (int clientId, long templateId, SalaryTemplateUnlinkRequest request, SettingsRepository repository, HttpContext context) =>
        {
            var actor = currentUser(context);
            if (!canAccessClient(context, clientId) || !SettingsRepository.CanUnlinkMapping(actor, clientId, request.Kind)) return Results.StatusCode(403);
            if (string.IsNullOrWhiteSpace(request.Key) || request.Key.Length > 300 || request.Version is not { Length: 64 } || !request.Version.All(Uri.IsHexDigit))
                return Results.BadRequest(new { error = "Review one current mapping before unlinking." });
            try
            {
                var found = await repository.UnlinkSalaryTemplateMappingAsync(clientId, templateId, request, actor);
                return found ? Results.NoContent() : Results.NotFound();
            }
            catch (InvalidOperationException e) { return Results.Conflict(new { error = e.Message }); }
        }).WithName("UnlinkSalaryTemplateMapping").WithOpenApi();

        app.MapDelete(TemplateRoute, async (int clientId, long templateId, string? version, SettingsRepository repository, [FromServices] PayslipDesignRepository designs, HttpContext context) =>
        {
            if (!canAccessClient(context, clientId) || !PayrollAdvisorService.CanAccess(currentUser(context), clientId)) return Results.StatusCode(403);
            if (version is not { Length: 64 } || !version.All(Uri.IsHexDigit)) return Results.BadRequest(new { error = "Review the template and its mappings before deleting." });
            var (preview, deleted) = await repository.ReviewSalaryTemplateDeletionAsync(clientId, templateId, designs, version);
            if (preview is null) return Results.NotFound();
            if (deleted) return Results.NoContent();
            var error = preview.Mappings.Count > 0 ? "This salary template is in use. Review the listed mappings." : "The salary template has changed. Review its current configuration before deleting.";
            return Results.Conflict(new { error, preview });
        }).WithName("DeleteClientSalaryTemplate").WithOpenApi();
    }

    internal static async ValueTask<object?> HandleMappingRead(EndpointFilterInvocationContext invocation, EndpointFilterDelegate next)
    {
        var context = invocation.HttpContext;
        if (!context.Response.HasStarted) context.Response.Headers.CacheControl = "no-store";
        try
        {
            return await next(invocation);
        }
        catch (Exception error) when (!context.RequestAborted.IsCancellationRequested && !context.Response.HasStarted)
        {
            var requestId = context.TraceIdentifier;
            var logger = context.RequestServices.GetRequiredService<ILoggerFactory>().CreateLogger("SalaryTemplateMappings");
            logger.LogError(error, "Unable to read salary template mappings for client {ClientId}, template {TemplateId}. Request {RequestId}",
                context.Request.RouteValues["clientId"], context.Request.RouteValues["templateId"], requestId);
            context.Response.Headers["X-Request-ID"] = requestId;
            var status = error is TimeoutException or MySqlConnector.MySqlException { IsTransient: true }
                ? StatusCodes.Status503ServiceUnavailable : StatusCodes.Status500InternalServerError;
            return Results.Json(new { error = $"Unable to check salary template mappings. Reference {requestId}.", requestId }, statusCode: status);
        }
    }
}
