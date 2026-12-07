using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class DirectoryPasswordEndpoints
{
    public sealed class ResetRequest
    {
        public string NewPassword { get; set; } = "";
    }

    public static void MapDirectoryPasswordReset(this WebApplication app, Func<HttpContext, AuthUser> currentUser,
        Func<HttpContext, bool> isSuperAdmin)
    {
        app.MapPost("/api/employees/{id:int:min(1)}/reset-password",
            (int id, int clientId, ResetRequest request, HttpContext context, AuthRepository auth) =>
                ResetAsync(id, clientId, request, context, auth, reportingManager: false));
        app.MapPost("/api/workflows/reporting-managers/{id:int:min(1)}/reset-password",
            (int id, int clientId, ResetRequest request, HttpContext context, AuthRepository auth) =>
                ResetAsync(id, clientId, request, context, auth, reportingManager: true));

        async Task<IResult> ResetAsync(int id, int clientId, ResetRequest request, HttpContext context, AuthRepository auth, bool reportingManager)
        {
            var actor = currentUser(context);
            if (!isSuperAdmin(context) || actor.Id <= 0 || !actor.IsActive || actor.MustChangePassword
                || !SelectedClientAccess.Allows(actor, clientId) || (actor.ClientId.HasValue && actor.ClientId != clientId)
                || !actor.Permissions.Contains("employees.manage", StringComparer.OrdinalIgnoreCase)
                || (reportingManager && !ReportingManagerEndpoints.CanUseDirectory(actor, clientId)))
                return Results.StatusCode(StatusCodes.Status403Forbidden);
            if (request.NewPassword is null || request.NewPassword.Length is < 8 or > 256 || request.NewPassword != request.NewPassword.Trim())
                return Results.BadRequest(new { error = "Enter 8 to 256 characters with no leading or trailing spaces." });

            try
            {
                var error = await auth.ResetDirectoryPasswordAsync(clientId, id, actor.Id, reportingManager, request.NewPassword);
                return error is null ? Results.Ok(new { updated = true }) : Results.Conflict(new { error });
            }
            catch (MySqlException exception) when (exception.Number is 1205 or 1213)
            {
                return Results.Conflict(new { error = "Another update is in progress. Refresh the account and try again." });
            }
        }
    }
}
