using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class RecruitmentPipelineConfigurationEndpoints
{
    // Client creation has already committed. An unavailable recruitment module
    // must not turn a successful save/import into a duplicate client retry.
    internal static async Task SeedNewClientsAsync(IServiceScopeFactory scopes, ILogger logger, AuthUser user, IReadOnlyList<int> clientIds)
    {
        foreach (var clientId in clientIds)
        {
            if (!RecruitmentQuickRepository.CanPrepareHiringDefaults(clientId, user)) continue;
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var repository = scope.ServiceProvider.GetRequiredService<RecruitmentQuickRepository>();
                await repository.EnsureHiringDefaultsAsync(clientId, user);
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "Could not finish hiring defaults for client {ClientId}. Missing offer setup can be retried in Offers.", clientId);
            }
        }
    }

    public static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        app.MapPost("/api/recruitment-orchestration/pipeline-configurations/ensure-default", async
            (RecruitmentQuickRepository repository, int clientId, HttpContext context) =>
        {
            try
            {
                return Results.Ok(new { created = await repository.EnsureHiringDefaultsAsync(clientId, currentUser(context)) });
            }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (MySqlConnector.MySqlException error) when (error.Number == 1062)
            {
                return Results.Conflict(new { error = "The hiring setup changed. Retry to load the saved configuration." });
            }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        });

        app.MapPost("/api/recruitment-orchestration/pipeline-configurations", async
            (RecruitmentPipelineRepository repository, SaveRecruitmentPipelineConfiguration request, HttpContext context) =>
        {
            try
            {
                var (result, error) = await repository.SavePipelineConfigurationAsync(request, currentUser(context));
                return result is null ? Results.BadRequest(new { error }) : Results.Ok(result);
            }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (RecruitmentPipelineConfigurationConflict error) { return Results.Conflict(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        });
    }
}
