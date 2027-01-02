using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class ClientBillingInvoiceEndpoints
{
    public static void MapClientBillingInvoices(this WebApplication app, Func<HttpContext, AuthUser> currentUser,
        Func<HttpContext, int, bool> canAccessClient)
    {
        const string templates = "/api/client-billing/invoice-template";
        const string invoice = "/api/client-billing/invoice";
        const string adjustments = "/api/client-billing/adjustments";
        bool CanManageBank(HttpContext context)
        {
            var user = currentUser(context);
            return SelectedClientAccess.IsUnrestrictedAdministrator(user)
                && user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase);
        }
        app.MapGet(adjustments, (int clientId, string month, int? regionId, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: false, manage: true, () =>
                repo.BillingAdjustmentsAsync(clientId, month, regionId, currentUser(context).Id)));
        app.MapPut(adjustments, (int clientId, string month, int? regionId, ReportingRepository.AdjustmentSheet sheet,
            ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: false, manage: true, () =>
                repo.BillingAdjustmentsAsync(clientId, month, regionId, currentUser(context).Id, sheet)));
        app.MapGet(templates + "/designer", (int clientId, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: false, manage: true, () => repo.GetInvoiceDesignerAsync(clientId, CanManageBank(context))));
        app.MapGet(templates, (int clientId, int? regionId, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: false, manage: true, () => repo.GetInvoiceTemplateAsync(clientId, regionId, CanManageBank(context))));
        app.MapPut(templates, (int clientId, int? regionId, bool? resetBankOverride, ClientInvoiceTemplate template, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: false, manage: true, () =>
                repo.SaveInvoiceTemplateAsync(clientId, template, regionId, CanManageBank(context), resetBankOverride == true)));
        app.MapGet(templates + "/contacts", (int clientId, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: false, manage: true, () => repo.ClientBillingContactsAsync(clientId)));
        app.MapPut(templates + "/contacts", (int clientId, ReportingRepository.BillingContacts settings, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: false, manage: true, () => repo.ClientBillingContactsAsync(clientId, settings)));
        app.MapGet(templates + "/scopes", (int clientId, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: false, manage: true, () => repo.GetBillingReportScopesAsync(clientId)));
        app.MapGet(invoice + "/scopes", (int clientId, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: true, manage: false, () => repo.GetBillingReportScopesAsync(clientId)));
        app.MapGet(invoice, (int clientId, string month, int? regionId, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: true, manage: false, () => repo.GetIssuedInvoiceAsync(clientId, month, regionId)));
        app.MapPost(invoice + "/preview", (int clientId, ClientInvoiceRequest request, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: true, manage: false, () => repo.PrepareInvoiceAsync(clientId, currentUser(context).Id, request, false)));
        app.MapPost(invoice + "/issue", (int clientId, ClientInvoiceRequest request, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: true, manage: true, () => repo.PrepareInvoiceAsync(clientId, currentUser(context).Id, request, true)));
        app.MapPost(invoice + "/export-copy", (int clientId, ClientInvoiceCopyRequest request, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: true, manage: false, () => repo.ExportInvoiceCopyAsync(clientId,
                currentUser(context).Id, WorkspacePermissions.CanManageBilling(currentUser(context)), request)));
        app.MapPost(invoice + "/pdf-copy", (int clientId, ClientInvoiceCopyRequest request, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: true, manage: false, () => repo.ExportInvoiceCopyAsync(clientId,
                currentUser(context).Id, WorkspacePermissions.CanManageBilling(currentUser(context)), request), result =>
            {
                var doc = result.Invoice ?? throw new InvalidOperationException("Issue the invoice before exporting it.");
                return Results.File(ClientBillingInvoicePdf.Render(doc), "application/pdf", ReportingRepository.InvoicePdfName(doc));
            }));
        app.MapGet(invoice + "/email", (int clientId, string month, int? regionId, bool? consolidated, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: true, manage: true, () => repo.GetInvoiceEmailOptionsAsync(clientId, month, regionId, consolidated == true)));
        app.MapPost(invoice + "/email", (int clientId, ClientInvoiceEmailRequest request, ReportingRepository repo, HttpContext context) =>
            Handle(context, clientId, readReport: true, manage: true, () => repo.QueueInvoiceEmailAsync(clientId, currentUser(context).Id, request)));

        async Task<IResult> Handle<T>(HttpContext context, int clientId, bool readReport, bool manage, Func<Task<T>> run, Func<T, IResult>? response = null)
        {
            context.Response.Headers.CacheControl = "private, no-store";
            var user = currentUser(context);
            if (user.Id <= 0 || !user.IsActive || user.MustChangePassword || !SelectedClientAccess.Allows(user, clientId) || !canAccessClient(context, clientId)
                || readReport && !WorkspacePermissions.CanReadReport(user, "client-billing-final-report")
                || manage && !WorkspacePermissions.CanManageBilling(user))
                return Results.StatusCode(StatusCodes.Status403Forbidden);
            try
            {
                var result = await run();
                return response is null ? Results.Ok(result) : response(result);
            }
            catch (ArgumentException e) { return Results.BadRequest(new { error = e.Message }); }
            catch (UnauthorizedAccessException e) { return Results.Json(new { error = e.Message }, statusCode: 403); }
            catch (KeyNotFoundException e) { return Results.NotFound(new { error = e.Message }); }
            catch (InvalidOperationException e) { return Results.Conflict(new { error = e.Message }); }
            catch (MySqlException e) when (e.Number is 1146 or 1054)
            { return Results.Json(new { error = "Apply the organization and client billing invoice database migrations before using invoices." }, statusCode: 503); }
            catch (MySqlException e) when (e.Number is 1205 or 1213)
            { return Results.Conflict(new { error = "A billing update is in progress. Reopen the invoice before trying again." }); }
        }
    }
}
