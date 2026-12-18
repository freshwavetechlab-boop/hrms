using System.Globalization;
using System.Net.Http.Headers;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

internal static class RecruitmentJoiningSignInEndpoints
{
    internal const string RouteToken = "joining";

    internal static void Map(WebApplication app)
    {
        var routes = app.MapGroup("/api/public/recruitment/joining").AllowAnonymous();
        routes.MapGet("/files/{publicId:guid}", (Guid publicId, HttpContext http, RecruitmentDocumentCollectionRepository documents,
            AttachmentRepository attachments) => ExecuteAsync(http, async () =>
        {
            var access = await ResolveAsync(http, documents);
            if (access is not { } verified) return SignInRequired();
            var offer = verified.Offer;
            return await attachments.ReadSubmittedFileAsync(publicId, offer.RequestId, offer.ClientId,
                offer.CandidateId, offer.DocumentHash, http);
        }));
        routes.MapGet("/roster-pdf", (HttpContext http, RecruitmentDocumentCollectionRepository documents,
            CurrentOfferLetterService letters) => ExecuteAsync(http, async () =>
        {
            var access = await ResolveAsync(http, documents);
            if (access is not { } verified || verified.Offer.RosterId is not long rosterId) return SignInRequired();
            return await letters.ReadDeliveredRosterAsync(verified.Offer.ClientId, rosterId,
                verified.Offer.OfferId, verified.Offer.PdfHash, http);
        }));
        routes.MapPost("/request-code", (JoiningCodeRequest request, AuthRepository auth, NotificationRepository notifications, HttpContext context) =>
            ExecuteAsync(context, async () =>
            {
                var result = await auth.RequestJoiningCodeAsync(request.Email, request.LegacyLinkHash, IpAddress(context), notifications, context.RequestAborted);
                return result.ChallengeToken is { } token
                    ? Results.Ok(new { challengeToken = token })
                    : Results.Json(new { error = result.Error }, statusCode: result.Status);
            }));
        routes.MapPost("/verify-code", (JoiningCodeVerification request, AuthRepository auth, HttpContext context) =>
            ExecuteAsync(context, async () =>
            {
                var result = await auth.VerifyJoiningCodeAsync(request.ChallengeToken, request.Code, IpAddress(context), context.RequestAborted);
                return result is null ? Results.BadRequest(new { error = "The code is invalid or expired. Request a new code." }) : Results.Ok(result);
            }));
        routes.MapPost("/sign-out", (AuthRepository auth, HttpContext context) => ExecuteAsync(context, async () =>
        {
            await auth.SignOutJoiningAsync(Bearer(context), context.RequestAborted);
            return Results.NoContent();
        }));
    }

    internal static async Task<(AuthRepository.JoiningSession Session, RecruitmentDocumentCollectionRepository.DeliveredJoiningOffer Offer)?>
        ResolveAsync(HttpContext context, RecruitmentDocumentCollectionRepository documents)
    {
        PrivateResponse(context);
        if (!long.TryParse(context.Request.Headers["X-Joining-Offer"], NumberStyles.None, CultureInfo.InvariantCulture, out var id) || id <= 0)
            return null;
        var auth = context.RequestServices.GetRequiredService<AuthRepository>();
        var session = await auth.ReadJoiningSessionAsync(Bearer(context), context.RequestAborted);
        if (session is null) return null;
        var offer = await documents.ReadDeliveredJoiningOfferAsync(session, id, context.RequestAborted);
        return offer is null ? null : (session, offer);
    }

    internal static IResult SignInRequired() => Results.Json(new { error = "Sign in again using the email address that received this offer." }, statusCode: 401);

    internal static void PrivateResponse(HttpContext context)
    {
        context.Response.Headers.CacheControl = "no-store, private";
        context.Response.Headers.Pragma = "no-cache";
        context.Response.Headers["Referrer-Policy"] = "no-referrer";
        context.Response.Headers["X-Content-Type-Options"] = "nosniff";
    }

    private static string? Bearer(HttpContext context) => AuthenticationHeaderValue.TryParse(context.Request.Headers.Authorization, out var value)
        && value.Scheme.Equals("Bearer", StringComparison.OrdinalIgnoreCase) ? value.Parameter : null;

    private static string IpAddress(HttpContext context) => context.Connection.RemoteIpAddress?.ToString() ?? "unknown";

    private static async Task<IResult> ExecuteAsync(HttpContext context, Func<Task<IResult>> action)
    {
        PrivateResponse(context);
        try { return await action(); }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested) { return Results.StatusCode(499); }
        catch { return Results.Json(new { error = "Offer verification is temporarily unavailable. Please try again later." }, statusCode: 503); }
    }

    private sealed record JoiningCodeRequest(string? Email, string? LegacyLinkHash);
    private sealed record JoiningCodeVerification(string? ChallengeToken, string? Code);
}
