using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

internal static class TalentDeletionEndpoints
{
    public static void MapTalentDeletion(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        const string path = "/api/security/delete-operations/talent-acquisition/{clientId:int}";
        app.MapGet(path + "/preview", async (TalentAcquisitionCleanup cleanup, HttpContext http, int clientId) =>
        {
            var actor = currentUser(http);
            http.Response.Headers.CacheControl = "no-store";
            if (!TalentAcquisitionCleanup.Authorized(actor)) return Results.StatusCode(403);
            try
            {
                var preview = await cleanup.PreviewAsync(clientId, actor, http.RequestAborted);
                return preview is null ? Results.NotFound() : Results.Ok(preview);
            }
            catch (MySqlException ex)
            {
                app.Logger.LogError(ex, "Recruitment deletion preview failed for {ClientId}", clientId);
                return Results.Conflict(new { error = "Could not review all recruitment records. Nothing was deleted. Refresh and try again." });
            }
        });
        app.MapPost(path, async (TalentAcquisitionCleanup cleanup, HttpContext http, int clientId, TalentDeletionRequest request) =>
        {
            var actor = currentUser(http);
            if (!TalentAcquisitionCleanup.Authorized(actor)) return Results.StatusCode(403);
            try { return Results.Ok(await cleanup.ApplyAsync(clientId, request, actor, http.RequestAborted)); }
            catch (InvalidOperationException ex) { return Results.Conflict(new { error = ex.Message }); }
            catch (MySqlException ex)
            {
                app.Logger.LogError(ex, "Recruitment deletion failed for {ClientId}", clientId);
                return Results.Conflict(new { error = "Could not finish deletion. Refresh the counts and check linked records." });
            }
        });
    }
}
