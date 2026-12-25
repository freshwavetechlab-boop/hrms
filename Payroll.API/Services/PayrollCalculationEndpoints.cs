using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class PayrollCalculationEndpoints
{
    private const string BasicPayPreviewPath = "/basic-pay-preview";

    public static bool CanAccess(AuthUser user, int? clientId = null, bool employee = false) => user.IsActive && user.Id > 0 && !user.MustChangePassword
        && (!clientId.HasValue || SelectedClientAccess.Allows(user, clientId.Value))
        && (user.Permissions.Contains("payroll.run", StringComparer.OrdinalIgnoreCase) || user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase)
            || !employee && user.ClientId is > 0 && user.Permissions.Contains("client.settings.manage", StringComparer.OrdinalIgnoreCase));

    private static bool CanPreviewBasicPay(AuthUser user, int? clientId = null) => CanAccess(user, clientId)
        || user.IsActive && user.Id > 0 && !user.MustChangePassword && user.Permissions.Contains("employees.manage", StringComparer.OrdinalIgnoreCase)
            && (!clientId.HasValue || SelectedClientAccess.Allows(user, clientId.Value));

    public static void MapPayrollCalculation(this WebApplication app)
    {
        var group = app.MapGroup("/api/payroll-calculation").WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(300000));
        group.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            var basicPay = context.HttpContext.Request.Path.Value?.TrimEnd('/').Equals("/api/payroll-calculation" + BasicPayPreviewPath, StringComparison.OrdinalIgnoreCase) == true;
            if (context.HttpContext.Items["User"] is not AuthUser user || !(basicPay ? CanPreviewBasicPay(user) : CanAccess(user))) return Results.StatusCode(403);
            try { return await next(context); }
            catch (InvalidOperationException e) { return Results.BadRequest(new { error = e.Message }); }
            catch (MySqlConnector.MySqlException) { return Results.Json(new { error = "Simulation data is unavailable. Check database connectivity and schema. No payroll has been created." }, statusCode: 503); }
        });
        group.MapPost("/catalogue", async (PayrollCatalogueRequest request, HttpContext context) =>
        {
            if (context.Items["User"] is not AuthUser actor || request.ClientId.HasValue && !LocationSalaryRules.CanRead(actor, request.ClientId.Value)) return Results.StatusCode(403);
            if (request.ClientId is null)
            {
                if (!string.IsNullOrWhiteSpace(request.TemplateId)) throw new InvalidOperationException("Select the client before loading template location operands.");
                return Results.Ok(PayrollValueCatalogue.Build(request));
            }
            return Results.Ok(await context.RequestServices.GetRequiredService<LocationSalaryRulesRepository>().BuildCatalogueAsync(request, actor));
        });
        group.MapGet("/employees", async (int clientId, string? search, string? templateId, string? payPeriod, string? scope, HttpContext context, PayRunRepository repository) =>
            context.Items["User"] is AuthUser user && CanAccess(user, clientId, true)
                ? scope == "Client" ? Results.Ok(await repository.SimulationClientEmployeesAsync(clientId, search?.Length > 100 ? search[..100] : search, context.RequestAborted))
                    : Results.Ok(await repository.SimulationEmployeesAsync(clientId, search?.Length > 100 ? search[..100] : search, templateId, payPeriod, context.RequestAborted)) : Results.StatusCode(403));
        group.MapGet("/template-snapshots",async (int clientId,HttpContext context,PayRunRepository repository) =>
            context.Items["User"] is AuthUser user && CanAccess(user,clientId)
                ? Results.Ok(await repository.SimulationTemplatesAsync(clientId,context.RequestAborted)) : Results.StatusCode(403));
        group.MapPost("/simulate", async (PayrollSimulationRequest request, HttpContext context, PayRunRepository repository) =>
        {
            if (context.Items["User"] is not AuthUser user || !CanAccess(user, request.ClientId, request.Mode is "Employee" or "EmployeeTemplate")) return Results.StatusCode(403);
            return Results.Ok(request.Mode == "Employee" ? await repository.SimulateEmployeeAsync(request, context.RequestAborted)
                : request.Mode == "EmployeeTemplate" ? await repository.SimulateEmployeeTemplateAsync(request, context.RequestAborted)
                : request.WorkLocationId.HasValue || request.LocationInputs is not null || request.LocationBindings is not null
                    || request.Snapshot?.Lines?.Any(l=>l is not null&&LocationSalaryRules.ReferencedOperands([l.Formula,l.Value]).Count>0)==true
                    ? await repository.SimulateTemplateWithLocationsAsync(request,context.RequestAborted) : await repository.SimulateInteractiveTemplateAsync(request, context.RequestAborted));
        });
        group.MapPost(BasicPayPreviewPath, async (BasicPayPreviewRequest request, HttpContext context, PayRunRepository repository) =>
        {
            if (context.Items["User"] is not AuthUser user || !CanPreviewBasicPay(user, request.ClientId)) return Results.StatusCode(403);
            if (!MonthlyPayrollCalendar.TryGetDays(request.PayPeriod, out _)) throw new InvalidOperationException("Select a valid preview month.");
            var scenario = new PayrollSimulationRequest
            {
                ClientId = request.ClientId, TemplateId = request.TemplateId, Snapshot = request.Snapshot, PayPeriod = request.PayPeriod,
                PayrollDays = request.PayrollDays, PresentDays = request.PayableDays, PayableDays = request.PayableDays,
                AnnualCtc = request.AnnualCtc, AmountOverrides = request.AmountOverrides, WorkLocationId = request.WorkLocationId, SkillCategory = request.SkillCategory, Designation = request.Designation, EmploymentType = request.EmploymentType,
                PreviewProRataChanges = request.ProRataChanges, PreviewPfApplicable = request.PfApplicable, PreviewPfCappingChange = request.PfCappingChange,
                PreviewDeductionChanges = request.DeductionChanges, PreviewSingleProfile = request.SingleProfile
            };
            return Results.Ok(request.WorkLocationId.HasValue
                ? await repository.SimulateTemplateWithLocationsAsync(scenario, context.RequestAborted, request.EmployeeId, basicPayPreview: true)
                : await repository.SimulateInteractiveTemplateAsync(scenario, context.RequestAborted, request.EmployeeId, basicPayPreview: true));
        }).WithMetadata(new CalculationOnlyPayrollReview());
        group.MapPost("/extract-template", async (SalaryTemplateExcelExtractionRequest request, HttpContext context, SettingsRepository settings) =>
        {
            if (context.Items["User"] is not AuthUser user || !SalaryTemplateExcelExtractionService.CanAccess(user, request.ClientId)) return Results.StatusCode(403);
            var masters = SalaryTemplateExcelExtractionService.ReadMasterCatalogue(await settings.GetForClientAsync(request.ClientId));
            return Results.Ok(SalaryTemplateExcelExtractionService.Extract(request, masters));
        })
            .WithMetadata(new CalculationOnlyPayrollReview(), new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(30_000_000));
        group.MapPost("/formula-workbook",async (PayrollFormulaWorkbookRequest request,HttpContext context,PayRunRepository repository)=>
            context.Items["User"] is AuthUser user && CanAccess(user,request.ClientId,true)
                ? Results.Ok(await repository.FormulaWorkbookAsync(request,context.RequestAborted)) : Results.StatusCode(403));
    }

    private sealed record BasicPayPreviewRequest(int ClientId, string TemplateId, PayrollReviewSnapshot Snapshot, string PayPeriod,
        int PayrollDays, decimal? PayableDays, decimal AnnualCtc, Dictionary<string, decimal> AmountOverrides,
        int? WorkLocationId = null, int? EmployeeId = null, string? SkillCategory = null,
        List<EmployeeProRataChange>? ProRataChanges = null, bool? PfApplicable = null, Dictionary<string, bool>? DeductionChanges = null, EmployeePfCappingChange? PfCappingChange = null,
        bool SingleProfile = false, string? Designation = null, string? EmploymentType = null);
}
