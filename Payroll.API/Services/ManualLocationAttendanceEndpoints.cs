using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class ManualLocationAttendanceEndpoints
{
    public static void MapManualLocationAttendance(this WebApplication app, Func<HttpContext, int, bool> canRead, Func<HttpContext, int, bool> canManage)
    {
        var group = app.MapGroup("/api/leave-attendance/attendance/manual-locations");
        group.AddEndpointFilter(async (context, next) =>
        {
            try { return await next(context); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
        });
        group.MapPost("/salary-split", async (SaveSalarySplitRequest request, HttpContext context,
            LeaveAttendanceRepository repository, CancellationToken token) =>
        {
            if (!canManage(context, request.ClientId) || context.Items["User"] is not AuthUser user) return Results.StatusCode(403);
            await repository.SaveSalarySplitAsync(request, user.Id, token);
            return Results.Ok(new { saved = true });
        }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(16 * 1024));
        group.MapGet("/monthly-split", async (int clientId, int employeeId, string month, HttpContext context, LeaveAttendanceRepository repository) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            return canRead(context, clientId) ? Results.Ok(await repository.GetMonthlySplitAsync(clientId, employeeId, month)) : Results.StatusCode(403);
        });
        foreach (var save in new[] { false, true })
            group.MapPost(save ? "/monthly-split" : "/monthly-split/preview", async (MonthlySplitRequest request,
                HttpContext context, LeaveAttendanceRepository repository, PayRunRepository payroll, CancellationToken token) =>
            {
                if (!canManage(context, request.ClientId) || context.Items["User"] is not AuthUser user) return Results.StatusCode(403);
                return Results.Ok(await repository.ReviewMonthlySplitAsync(request, payroll, user.Id, save, token));
            }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(16 * 1024));
        group.MapGet("", async (int clientId, string month, HttpContext context, LeaveAttendanceRepository repository) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            return canRead(context, clientId) ? Results.Ok(await repository.GetManualLocationAttendanceAsync(clientId, month)) : Results.StatusCode(403);
        });
        group.MapPost("", async (SaveManualLocationAttendanceRequest request, HttpContext context, LeaveAttendanceRepository repository) =>
        {
            if (!canManage(context, request.ClientId) || context.Items["User"] is not AuthUser user) return Results.StatusCode(403);
            return Results.Ok(await repository.SaveManualLocationAttendanceAsync(request, user.Id));
        }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(8 * 1024 * 1024));
        group.MapPost("/preview", async (SaveManualLocationAttendanceRequest request, HttpContext context, LeaveAttendanceRepository repository) =>
        {
            if (!canManage(context, request.ClientId)) return Results.StatusCode(403);
            context.Response.Headers.CacheControl = "no-store";
            return Results.Ok(await repository.ReviewManualLocationAttendanceAsync(request));
        }).WithMetadata(new Microsoft.AspNetCore.Mvc.RequestSizeLimitAttribute(8 * 1024 * 1024));
    }
}
