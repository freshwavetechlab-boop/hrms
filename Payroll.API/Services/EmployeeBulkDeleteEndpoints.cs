using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class EmployeeBulkDeleteEndpoints
{
    private sealed record Review(int ClientId, int UserId, EmployeeRepository.EmployeeDeleteReviewRow[] Eligible);
    private sealed record UnlinkReview(int ClientId, int UserId, EmployeeRepository.EmployeeUnlinkPlan Plan);

    public static void MapEmployeeBulkDelete(this WebApplication app)
    {
        var routes = app.MapGroup("/api/employees/bulk-delete");
        routes.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            try { return await next(context); }
            catch (UnauthorizedAccessException) { return Results.StatusCode(403); }
            catch (DBConcurrencyException error) { return Results.Conflict(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
            catch (MySqlConnector.MySqlException)
            {
                var message = context.HttpContext.Request.Path.Value?.EndsWith("/unlink", StringComparison.OrdinalIgnoreCase) == true
                    ? "Could not verify the selected employee links. Refresh the review before retrying."
                    : "Employee deletion could not be verified. Refresh the review before retrying.";
                return Results.Json(new { error = message }, statusCode: 503);
            }
        });
        routes.MapPost("/preview", async (BulkEmployeeDeletePreviewRequest request, EmployeeRepository repository,
            IDataProtectionProvider protection, HttpContext context) =>
        {
            if (context.Items["User"] is not AuthUser actor || !EmployeeRepository.CanManageClientRoster(actor, request.ClientId))
                return Results.StatusCode(403);
            var (rows, eligible, unlink) = await repository.PreviewBulkDeleteAsync(request, context.RequestAborted, actor);
            var reviewToken = eligible.Length == 0 ? "" : Protector(protection).Protect(
                JsonSerializer.Serialize(new Review(request.ClientId, actor.Id, eligible)), TimeSpan.FromMinutes(15));
            var unlinkReviewToken = unlink.Logins.Length + unlink.Attendance.Length == 0 ? "" : UnlinkProtector(protection).Protect(
                JsonSerializer.Serialize(new UnlinkReview(request.ClientId, actor.Id, unlink)), TimeSpan.FromMinutes(15));
            return Results.Ok(new { Employees = rows, EligibleEmployeeIds = eligible.Select(row => row.EmployeeId).ToArray(),
                ReviewToken = reviewToken, UnlinkReviewToken = unlinkReviewToken,
                UnlinkableLoginLinks = unlink.Logins.Length, UnlinkableAttendanceMappings = unlink.Attendance.Length });
        }).WithName("PreviewBulkEmployeeDelete").WithOpenApi();

        routes.MapPost("/unlink", async (BulkEmployeeUnlinkRequest request, EmployeeRepository repository,
            IDataProtectionProvider protection, HttpContext context) =>
        {
            if (context.Items["User"] is not AuthUser actor || !EmployeeRepository.CanManageClientRoster(actor, request.ClientId))
                return Results.StatusCode(403);
            var review = ReadReview<UnlinkReview>(request.ReviewToken, UnlinkProtector(protection));
            if (review?.ClientId != request.ClientId || review.UserId != actor.Id)
                return Results.BadRequest(new { error = "Review the employee links again before removing them." });
            if (request.LoginLinks && review.Plan.Logins.Length == 0 || request.AttendanceMappings && review.Plan.Attendance.Length == 0)
                return Results.BadRequest(new { error = "Select only the available types of links in the review." });
            var ip = context.Connection.RemoteIpAddress?.ToString() ?? "";
            var agent = context.Request.Headers.UserAgent.ToString();
            return Results.Ok(await repository.ApplyBulkUnlinkAsync(request, review.Plan, actor,
                ip[..Math.Min(ip.Length, 80)], agent[..Math.Min(agent.Length, 500)], context.RequestAborted));
        }).WithName("UnlinkBulkEmployeeDependencies").WithOpenApi();

        routes.MapPost("", async (BulkEmployeeDeleteConfirmRequest request, EmployeeRepository repository,
            IDataProtectionProvider protection, HttpContext context) =>
        {
            if (context.Items["User"] is not AuthUser actor || !EmployeeRepository.CanManageClientRoster(actor, request.ClientId))
                return Results.StatusCode(403);
            if (!request.Permanent) return Results.BadRequest(new { error = "Open the current employee review to confirm permanent deletion." });
            var review = ReadReview<Review>(request.ReviewToken, Protector(protection));
            if (review?.ClientId != request.ClientId || review.UserId != actor.Id || review.Eligible.Length == 0)
                return Results.BadRequest(new { error = "Review the employee selection again before confirming." });
            return Results.Ok(await repository.ConfirmBulkDeleteAsync(request.ClientId, review.Eligible, context.RequestAborted));
        }).WithName("ApplyBulkEmployeeDelete").WithOpenApi();
    }

    private static ITimeLimitedDataProtector Protector(IDataProtectionProvider provider) =>
        provider.CreateProtector("EmployeeBulkDelete.Review.v2").ToTimeLimitedDataProtector();

    private static ITimeLimitedDataProtector UnlinkProtector(IDataProtectionProvider provider) =>
        provider.CreateProtector("EmployeeBulkUnlink.Review.v1").ToTimeLimitedDataProtector();

    private static T? ReadReview<T>(string? token, ITimeLimitedDataProtector protector) where T : class
    {
        if (string.IsNullOrWhiteSpace(token) || token.Length > 2_000_000) return null;
        try { return JsonSerializer.Deserialize<T>(protector.Unprotect(token)); }
        catch (Exception error) when (error is CryptographicException or JsonException) { return null; }
    }
}
