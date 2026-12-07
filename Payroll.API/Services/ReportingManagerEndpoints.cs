using System.Net.Mail;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class ReportingManagerEndpoints
{
    public static bool CanUseDirectory(AuthUser user, int clientId) =>
        user.Id > 0 && user.IsActive && !user.MustChangePassword && SelectedClientAccess.Allows(user, clientId)
        && (user.ClientId is null || user.ClientId == clientId)
        && user.Permissions.Contains("workflow.manage", StringComparer.OrdinalIgnoreCase)
        && user.Permissions.Contains("employees.manage", StringComparer.OrdinalIgnoreCase);

    public static void MapReportingManagerDirectory(this WebApplication app, Func<HttpContext, AuthUser> currentUser,
        Func<HttpContext, bool> canManageUsers)
    {
        const string directory = "/api/workflows/reporting-managers";
        app.MapGet(directory, async (int clientId, HttpContext context, EmployeeRepository employees) =>
        {
            var user = currentUser(context);
            if (!CanUseDirectory(user, clientId)) return Results.StatusCode(403);
            return Results.Ok(await employees.GetReportingManagersAsync(clientId, user.Id, canManageUsers(context)));
        });
        app.MapPost(directory, (int clientId, ReportingManagerContact contact, HttpContext context, EmployeeRepository employees) =>
            WriteAsync(clientId, 0, contact, context, employees));
        app.MapPut(directory + "/{id:int:min(1)}", (int clientId, int id, ReportingManagerContact contact, HttpContext context, EmployeeRepository employees) =>
            WriteAsync(clientId, id, contact, context, employees));
        app.MapDelete(directory + "/{id:int:min(1)}", (int clientId, int id, HttpContext context, EmployeeRepository employees) =>
            WriteAsync(clientId, id, null, context, employees));
        app.MapDelete(directory + "/{id:int:min(1)}/permanent", (int clientId, int id, HttpContext context, EmployeeRepository employees) =>
            WriteAsync(clientId, id, null, context, employees, permanent: true));

        async Task<IResult> WriteAsync(int clientId, int id, ReportingManagerContact? contact, HttpContext context, EmployeeRepository employees, bool permanent = false)
        {
            var user = currentUser(context);
            if (!CanUseDirectory(user, clientId) || !canManageUsers(context)) return Results.StatusCode(403);
            if (contact is not null && ValidateContact(contact) is string validation)
                return Results.BadRequest(new { error = validation });
            try
            {
                var row = id == 0 ? await employees.CreateReportingManagerAsync(clientId, contact!)
                    : await employees.ChangeReportingManagerAsync(clientId, id, user.Id, contact, permanent);
                if (row is null) return Results.NotFound(new { error = "The client or reporting manager is no longer available." });
                return contact is null ? Results.NoContent() : Results.Ok(row);
            }
            catch (MySqlException ex) when (ex.Number == 1062)
            {
                return Results.Conflict(new { error = "This email already belongs to a user. Choose their existing manager profile or another email." });
            }
            catch (MySqlException ex) when (permanent && ex.Number is 1451 or 1217)
            {
                return Results.Conflict(new { error = "A saved record still references this reporting manager. The account was kept." });
            }
            catch (InvalidOperationException ex)
            {
                return Results.Conflict(new { error = ex.Message });
            }
        }
    }

    internal static string? ValidateContact(ReportingManagerContact contact)
    {
        contact.DisplayName = contact.DisplayName?.Trim() ?? "";
        contact.Email = contact.Email?.Trim().ToLowerInvariant() ?? "";
        contact.Mobile = contact.Mobile?.Trim() ?? "";
        if (contact.DisplayName.Length is 0 or > 190) return "Enter a manager name of up to 190 characters.";
        if (contact.Email.Length > 190 || !MailAddress.TryCreate(contact.Email, out var address) || address.Address != contact.Email)
            return "Enter a valid work email of up to 190 characters.";
        return contact.Mobile.Length > 40 ? "Mobile must be at most 40 characters." : null;
    }
}
