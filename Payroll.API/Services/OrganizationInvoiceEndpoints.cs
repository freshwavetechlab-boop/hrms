using System.Net.Mail;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Mvc;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class OrganizationInvoiceEndpoints
{
    public static void MapOrganizationInvoiceSettings(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        var settings = app.MapGroup("/api/organization/invoice-details");
        settings.AddEndpointFilter(async (context, next) =>
        {
            var user = currentUser(context.HttpContext);
            context.HttpContext.Response.Headers.CacheControl = "private, no-store";
            if (!SelectedClientAccess.IsUnrestrictedAdministrator(user) ||
                !user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase))
                return Results.StatusCode(StatusCodes.Status403Forbidden);
            return await next(context);
        });
        settings.MapGet("", async (OrganizationRepository repository) =>
        {
            var details = await repository.GetInvoiceIssuerAsync();
            return details is null ? Results.NotFound(new { error = "Save Organization basic details first." }) : Results.Ok(details);
        });
        settings.MapGet("/seal", async (OrganizationRepository repository) =>
        {
            var issuer = await repository.GetInvoiceIssuerAsync(includeSeal: true);
            return issuer?.SealBytes is { Length: > 0 } image && issuer.SealContentType is "image/png" or "image/jpeg"
                ? Results.File(image, issuer.SealContentType) : Results.NotFound();
        });
        settings.MapPut("", async (OrganizationRepository repository, OrganizationInvoiceSettingsEdit edit) =>
        {
            edit.BankName = edit.BankName?.Trim() ?? "";
            edit.AccountNumber = edit.AccountNumber?.Trim() ?? "";
            edit.IfscCode = edit.IfscCode?.Trim().ToUpperInvariant() ?? "";
            edit.BankBranchAddress = edit.BankBranchAddress?.Trim() ?? "";
            edit.BillingEmail = edit.BillingEmail?.Trim() ?? "";
            edit.SecondaryBillingEmail = edit.SecondaryBillingEmail?.Trim() ?? "";
            if (edit.BankName.Length > 200 || edit.AccountNumber.Length > 100 || edit.BankBranchAddress.Length > 1000)
                return Results.BadRequest(new { error = "Bank name, account number or branch address is too long." });
            if (edit.IfscCode.Length > 0 && !Regex.IsMatch(edit.IfscCode, @"^[A-Z]{4}0[A-Z0-9]{6}$"))
                return Results.BadRequest(new { error = "Enter a valid 11-character IFSC code." });
            if (!ValidEmail(edit.BillingEmail) || !ValidEmail(edit.SecondaryBillingEmail))
                return Results.BadRequest(new { error = "Enter a valid address in each billing email field." });
            if (edit.RemoveSeal && edit.NewSeal is not null)
                return Results.BadRequest(new { error = "Choose either a replacement image or removal." });
            DocumentSigningImageData? seal;
            try { seal = edit.NewSeal is null ? null : DocumentSigningImage.Validate(edit.NewSeal); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
            try { return Results.Ok(await repository.SaveInvoiceDetailsAsync(edit, seal)); }
            catch (KeyNotFoundException error) { return Results.NotFound(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.Conflict(new { error = error.Message }); }
        }).WithMetadata(new RequestSizeLimitAttribute(3 * 1024 * 1024));
    }

    private static bool ValidEmail(string value) => value.Length == 0 || value.Length <= 254
        && MailAddress.TryCreate(value, out var address) && address.Address.Equals(value, StringComparison.OrdinalIgnoreCase);
}
