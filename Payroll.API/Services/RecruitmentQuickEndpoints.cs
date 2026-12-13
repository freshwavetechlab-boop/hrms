using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class RecruitmentQuickEndpoints
{
    public static void MapQuickRecruitment(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        var quick = app.MapGroup("/api/recruitment/quick/roles");
        quick.MapPost("", (int clientId, SaveRecruitmentQuickRole request, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.SaveAsync(clientId, request, currentUser(context))));
        quick.MapPost("/{requisitionId:long}/publish", (int clientId, long requisitionId, RecruitmentQuickRepository recruitment, HttpContext context) =>
            RunAsync(() => recruitment.PublishAsync(clientId, requisitionId, currentUser(context))));
    }

    private static async Task<IResult> RunAsync(Func<Task<RecruitmentQuickRoleResult>> run)
    {
        try { return Results.Ok(await run()); }
        catch (UnauthorizedAccessException) { return Results.StatusCode(StatusCodes.Status403Forbidden); }
        catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
    }
}
