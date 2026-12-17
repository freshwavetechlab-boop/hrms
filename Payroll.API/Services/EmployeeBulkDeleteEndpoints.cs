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

    public static void MapEmployeeBulkDelete(this WebApplication app)
    {
        var routes = app.MapGroup("/api/employees/bulk-delete");
        routes.AddEndpointFilter(async (context, next) =>
        {
            context.HttpContext.Response.Headers.CacheControl = "no-store";
            try { return await next(context); }
            catch (DBConcurrencyException error) { return Results.Conflict(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
            catch (MySqlConnector.MySqlException)
            { return Results.Json(new { error = "Employee deletion could not be verified. Refresh the review before retrying." }, statusCode: 503); }
        });
        routes.MapPost("/preview", async (BulkEmployeeDeletePreviewRequest request, EmployeeRepository repository,
            IDataProtectionProvider protection, HttpContext context) =>
        {
            if (context.Items["User"] is not AuthUser actor || !EmployeeRepository.CanManageClientRoster(actor, request.ClientId))
                return Results.StatusCode(403);
            var (rows, eligible) = await repository.PreviewBulkDeleteAsync(request, context.RequestAborted);
            var reviewToken = eligible.Length == 0 ? "" : Protector(protection).Protect(
                JsonSerializer.Serialize(new Review(request.ClientId, actor.Id, eligible)), TimeSpan.FromMinutes(15));
            return Results.Ok(new { Employees = rows, EligibleEmployeeIds = eligible.Select(row => row.EmployeeId).ToArray(), ReviewToken = reviewToken });
        }).WithName("PreviewBulkEmployeeDelete").WithOpenApi();

        routes.MapPost("", async (BulkEmployeeDeleteConfirmRequest request, EmployeeRepository repository,
            IDataProtectionProvider protection, HttpContext context) =>
        {
            if (context.Items["User"] is not AuthUser actor || !EmployeeRepository.CanManageClientRoster(actor, request.ClientId))
                return Results.StatusCode(403);
            if (!request.Permanent) return Results.BadRequest(new { error = "Open the current employee review to confirm permanent deletion." });
            var review = ReadReview(request.ReviewToken, protection);
            if (review?.ClientId != request.ClientId || review.UserId != actor.Id || review.Eligible.Length == 0)
                return Results.BadRequest(new { error = "Review the employee selection again before confirming." });
            return Results.Ok(await repository.ConfirmBulkDeleteAsync(request.ClientId, review.Eligible, context.RequestAborted));
        }).WithName("ApplyBulkEmployeeDelete").WithOpenApi();
    }

    private static ITimeLimitedDataProtector Protector(IDataProtectionProvider provider) =>
        provider.CreateProtector("EmployeeBulkDelete.Review.v2").ToTimeLimitedDataProtector();

    private static Review? ReadReview(string? token, IDataProtectionProvider protection)
    {
        if (string.IsNullOrWhiteSpace(token) || token.Length > 2_000_000) return null;
        try { return JsonSerializer.Deserialize<Review>(Protector(protection).Unprotect(token)); }
        catch (Exception error) when (error is CryptographicException or JsonException) { return null; }
    }
}
