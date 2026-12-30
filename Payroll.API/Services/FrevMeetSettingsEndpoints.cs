using System.Text.Json;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class FrevMeetSettingsEndpoints
{
    internal static void MapFrevMeetSettings(this WebApplication app)
    {
        var routes = app.MapGroup("/api/integrations/frevmeet");
        routes.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            if (context.HttpContext.Items["User"] is not AuthUser user || !FrevMeetSettingsStore.CanManage(user))
                return Results.StatusCode(403);
            try { return await next(context); }
            catch (InternalInterviewException error)
            {
                return Results.Json(new { error = error.Message }, statusCode: error.StatusCode);
            }
            catch (Exception error) when (error is MySqlException or JsonException or InvalidOperationException)
            {
                return Results.Json(new { error = "Could not access FrevMeet settings. Check the database and integration encryption configuration." }, statusCode: 503);
            }
        });
        routes.MapGet("", (FrevMeetSettingsStore store, CancellationToken ct) => store.GetAsync(ct));
        routes.MapGet("/health", (FrevMeetSettingsStore store, HttpContext http, CancellationToken ct) =>
            http.RequestServices.GetRequiredService<IntegrationHealth>().GetAsync(store,
                http.Request.Headers.Origin.FirstOrDefault() ?? http.Request.Headers.Referer.FirstOrDefault(), ct));
        routes.MapPost("", Save);
        routes.MapPut("", Save);
        routes.MapDelete("", (FrevMeetSettingsStore store, HttpContext http, string version, CancellationToken ct) =>
            store.ChangeAsync((AuthUser)http.Items["User"]!, "DELETE", version, null, ct));
    }

    private static Task<FrevMeetSettingsView> Save(FrevMeetSettingsStore store, HttpContext http,
        FrevMeetSettingsInput input, CancellationToken ct) =>
        store.ChangeAsync((AuthUser)http.Items["User"]!, http.Request.Method, input.Version, input, ct);
}
