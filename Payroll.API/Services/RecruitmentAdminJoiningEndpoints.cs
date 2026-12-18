using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

internal static class RecruitmentAdminJoiningEndpoints
{
    internal static bool Allowed(AuthUser actor) => SelectedClientAccess.IsUnrestrictedAdministrator(actor)
        && actor.ClientAccessMode.Equals("Legacy", StringComparison.OrdinalIgnoreCase)
        && actor.Roles.Contains("super_admin", StringComparer.OrdinalIgnoreCase);

    internal static bool ValidSelector(string link, string recipient, long? offerId)
    {
        var hash = link.Length > 0 ? link : recipient;
        return (link.Length == 0) != (recipient.Length == 0) && hash.Length == 64
            && hash.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f') && offerId is not <= 0;
    }

    private static readonly JsonSerializerOptions MetadataJson = new(JsonSerializerDefaults.Web)
        { UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow };

    internal static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        // Private HRMS routes. The normal auth middleware validates the bearer, tab owner and live session.
        var group = app.MapGroup("/api/recruitment/joining-admin");
        group.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            RecruitmentJoiningSignInEndpoints.PrivateResponse(http);
            if (!http.Request.Headers.Authorization.ToString().StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase)
                || string.IsNullOrWhiteSpace(http.Request.Headers["X-Session-Owner"])
                || !Allowed(currentUser(http))) return Results.StatusCode(403);
            return await next(context);
        });
        group.MapGet("/session", () => Results.NoContent());
        group.MapGet("/request", (HttpContext http, RecruitmentDocumentCollectionRepository repo, AuthRepository auth)
            => HandleAsync(http, currentUser(http), repo, auth, "open"));
        group.MapGet("/pdf", (HttpContext http, RecruitmentDocumentCollectionRepository repo, AuthRepository auth,
            CurrentOfferLetterService letters) => HandleAsync(http, currentUser(http), repo, auth, "pdf", letters));
        group.MapGet("/download", (HttpContext http, RecruitmentDocumentCollectionRepository repo, AuthRepository auth,
            CurrentOfferLetterService letters) => HandleAsync(http, currentUser(http), repo, auth, "download", letters));
        group.MapGet("/file", (HttpContext http, RecruitmentDocumentCollectionRepository repo, AuthRepository auth)
            => HandleAsync(http, currentUser(http), repo, auth, "file"));
        group.MapPost("/documents", (HttpContext http, RecruitmentDocumentCollectionRepository repo, AuthRepository auth)
            => HandleAsync(http, currentUser(http), repo, auth, "documents"))
            .DisableAntiforgery().WithMetadata(new RequestSizeLimitAttribute(128L * 1024 * 1024),
                new RequestFormLimitsAttribute { MultipartBodyLengthLimit = 128L * 1024 * 1024, ValueLengthLimit = 65536, MultipartHeadersCountLimit = 16 });
    }

    private static async Task<IResult> HandleAsync(HttpContext http, AuthUser actor, RecruitmentDocumentCollectionRepository repo,
        AuthRepository auth, string action, CurrentOfferLetterService? letters = null)
    {
        var headers = http.Request.Headers;
        var link = headers["X-Joining-Link"].ToString();
        var recipient = headers["X-Joining-Recipient"].ToString();
        long? offerId = headers.ContainsKey("X-Joining-Offer")
            ? long.TryParse(headers["X-Joining-Offer"], out var id) ? id : 0 : null;
        if (!ValidSelector(link, recipient, offerId) || (action != "open" && !offerId.HasValue)) return Results.BadRequest();
        var ip = http.Connection.RemoteIpAddress?.ToString() ?? "";
        var agent = headers.UserAgent.ToString();
        var ct = http.RequestAborted;
        IResult unavailable = Results.NotFound(new { error = "No active offer was found for this link or email address." });
        try
        {
            IFormCollection? form = null;
            if (action == "documents")
            {
                if (!http.Request.HasFormContentType) return Results.BadRequest();
                form = await http.Request.ReadFormAsync(ct);
                if (form["email"].Count != 1 || form["metadata"].Count != 1 || form["metadata"].ToString().Length > 65536
                    || form.Keys.Any(k => k is not ("email" or "metadata"))) return Results.BadRequest();
                // An upload can outlive its authorizing session.
                var live = await auth.GetUserByTokenAsync(headers.Authorization.ToString()[7..].Trim(), headers["X-Session-Owner"]);
                if (live is null || live.Id != actor.Id || !Allowed(live)) return Results.StatusCode(403);
                actor = live;
            }

            var result = await repo.ResolveAdminJoiningAsync(actor, link, recipient, offerId, action == "open", ct);
            if (result is null) return unavailable;
            if (form is not null)
            {
                if (result.Scope is not { } target || !string.Equals(form["email"], target.Email, StringComparison.OrdinalIgnoreCase))
                    return unavailable;
                var metadata = JsonSerializer.Deserialize<PublicRecruitmentDocumentMetadata>(form["metadata"].ToString(), MetadataJson);
                if (metadata?.Documents is null || metadata.AcceptOffer || metadata.OfferValues is not { Count: 0 })
                    return Results.BadRequest(new { error = "Only the candidate can respond to the offer." });
                var saved = await repo.SubmitByHashAsync(target.DocumentHash, target.OfferId, target.ActionHash, target.Email,
                    metadata, form.Files, ip, agent, ct, candidateActions: null, admin: target);
                return saved is null ? unavailable : Results.Ok(saved);
            }

            // Log access before returning any data. Never serialize the internal scope, link or recipient.
            var scope = result.Scope;
            if (action == "file")
            {
                if (scope is null || !Guid.TryParse(headers["X-Joining-File"], out var fileId)) return unavailable;
                return await http.RequestServices.GetRequiredService<AttachmentRepository>().ReadSubmittedFileAsync(
                    fileId, scope.RequestId, scope.ClientId, scope.CandidateId, scope.DocumentHash, http, actor.Id);
            }
            IResult output = letters is null ? Results.Ok(new { result.Offers, result.Request })
                : scope is null ? unavailable
                : scope.RosterId is long rosterId ? await letters.ReadDeliveredRosterAsync(scope.ClientId, rosterId, scope.OfferId, scope.PdfHash!, http)
                : await letters.ReadAsync("Offer", scope.OfferId, scope.ClientId, actor, http);
            await auth.WriteAuditAsync(actor, "joining.admin." + action, scope?.RosterId is null ? "RecruitmentOffer" : "RecruitmentRosterOffer", http.Request.Method,
                http.Request.Path, (output as IStatusCodeHttpResult)?.StatusCode ?? 200, ip, agent,
                JsonSerializer.Serialize(new { scope?.ClientId, scope?.CandidateId, scope?.ApplicationId, scope?.RequestId, scope?.RosterId,
                    OfferIds = result.Offers.Select(o => o.OfferId) }));
            return output;
        }
        catch (RecruitmentDocumentCollectionValidationException ex) { return Results.BadRequest(new { error = ex.Message }); }
        catch (JsonException) { return Results.BadRequest(new { error = "Check the document details and try again." }); }
        catch (InvalidDataException) { return Results.BadRequest(new { error = "Check the files and their sizes." }); }
        catch (BadHttpRequestException ex) { return Results.StatusCode(ex.StatusCode); }
    }
}
