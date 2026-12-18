using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class RecruitmentDocumentCollectionEndpoints
{
    public static void Map(WebApplication app, Func<PublicCandidateActionResult, CompletePublicCandidateActionRequest, HttpContext, Task> finishOfferResponse)
    {
        RecruitmentJoiningSignInEndpoints.Map(app);
        app.MapGet("/api/public/recruitment/document-requests/{token}", async (string token, HttpContext context, RecruitmentDocumentCollectionRepository repo, RecruitmentCandidateActionRepository candidateActions) =>
        {
            RecruitmentJoiningSignInEndpoints.PrivateResponse(context);
            var joining = token == RecruitmentJoiningSignInEndpoints.RouteToken;
            var access = joining ? await RecruitmentJoiningSignInEndpoints.ResolveAsync(context, repo) : null;
            if (joining && access is null) return RecruitmentJoiningSignInEndpoints.SignInRequired();
            var response = await ReadRequestAsync(repo, candidateActions, token, access);
            if (response?.Status == "SignInRequired") return RecruitmentJoiningSignInEndpoints.SignInRequired();
            if (response is not null && access is { } verified) response.CandidateEmail = verified.Session.Email;
            return response is null ? Results.NotFound(new { error = "This document link is unavailable. Please contact HR." }) : Results.Ok(response);
        }).AllowAnonymous();

        app.MapPost("/api/public/recruitment/document-requests/{token}", async (string token, HttpContext context, RecruitmentDocumentCollectionRepository repo, RecruitmentCandidateActionRepository candidateActions) =>
        {
            RecruitmentJoiningSignInEndpoints.PrivateResponse(context);
            try
            {
                var joining = token == RecruitmentJoiningSignInEndpoints.RouteToken;
                var access = joining ? await RecruitmentJoiningSignInEndpoints.ResolveAsync(context, repo) : null;
                if (joining && access is null) return RecruitmentJoiningSignInEndpoints.SignInRequired();
                // A consumed bearer only returns a minimal receipt, with no file parsing or HR details.
                var state = await ReadRequestAsync(repo, candidateActions, token, access);
                if (state?.Status == "SignInRequired") return RecruitmentJoiningSignInEndpoints.SignInRequired();
                if (state is null) return Results.NotFound(new { error = "This document link is unavailable. Please contact HR." });
                var awaitingResponse = state.OfferReview?.Offer?.Status is "Pending Candidate" or "Released" or "Issued" && state.OfferReview.Status == "Open";
                if (state.Status == "Completed" && !awaitingResponse)
                    return Results.Ok(new RecruitmentDocumentCollectionResult("Completed", true, "Already submitted.") { OfferAccepted = state.OfferReview?.Offer?.Status == "Accepted", AcceptedAtUtc = state.AcceptedAtUtc });
                if (state.Status == "Unavailable") return Results.BadRequest(new { error = state.Message });
                if (state.Status != "Open" && !awaitingResponse) return Results.BadRequest(new { error = state.Message });
                if (!context.Request.HasFormContentType) return Results.BadRequest(new { error = "Submit the document upload form." });
                var form = await context.Request.ReadFormAsync(context.RequestAborted);
                if (form["email"].Count != 1 || form["metadata"].Count > 1 || form.Keys.Any(k => k is not ("email" or "metadata")))
                    return Results.BadRequest(new { error = "The document upload form is invalid." });
                var metadataJson = form["metadata"].ToString();
                if (metadataJson.Length > 65536) return Results.BadRequest(new { error = "Document details are too large." });
                var metadata = string.IsNullOrWhiteSpace(metadataJson) ? new PublicRecruitmentDocumentMetadata()
                    : JsonSerializer.Deserialize<PublicRecruitmentDocumentMetadata>(metadataJson, new JsonSerializerOptions(JsonSerializerDefaults.Web));
                if (metadata is null) return Results.BadRequest(new { error = "Document details are invalid." });
                var ip = context.Connection.RemoteIpAddress?.ToString() ?? "";
                var agent = context.Request.Headers.UserAgent.ToString();
                var result = access is { } verified
                    ? await repo.SubmitByHashAsync(verified.Offer.DocumentHash, verified.Offer.OfferId, verified.Offer.ActionHash,
                        verified.Session.Email, metadata, form.Files, ip, agent, context.RequestAborted, candidateActions,
                        roster: verified.Offer.RosterId.HasValue ? verified.Offer : null)
                    : await repo.SubmitAsync(token, form["email"].ToString(), metadata, form.Files, ip, agent, context.RequestAborted, candidateActions);
                if (result?.OfferResponse is { } accepted)
                {
                    try { await finishOfferResponse(accepted, new() { Decision = "Accepted" }, context); }
                    catch (Exception error)
                    {
                        app.Logger.LogWarning(error, "Offer acceptance and documents were saved. Follow-up processing failed for application {ApplicationId}.", accepted.ApplicationId);
                    }
                }
                return result is null ? Results.NotFound(new { error = "This document link is unavailable. Please contact HR." }) : Results.Ok(result);
            }
            catch (RecruitmentDocumentCollectionValidationException ex) { return Results.BadRequest(new { error = ex.Message }); }
            catch (JsonException) { return Results.BadRequest(new { error = "Document details are invalid." }); }
            catch (InvalidDataException) { return Results.BadRequest(new { error = "The upload is invalid or exceeds the allowed limit." }); }
            catch (BadHttpRequestException ex) when (ex.StatusCode == StatusCodes.Status413PayloadTooLarge)
            { return Results.Json(new { error = "The document upload is too large. Upload up to 100 MB in total, within each document's file size limit." }, statusCode: StatusCodes.Status413PayloadTooLarge); }
            catch (BadHttpRequestException) { return Results.BadRequest(new { error = "The upload form is invalid. Please check your files and try again." }); }
        }).DisableAntiforgery().AllowAnonymous()
            .WithMetadata(new RequestSizeLimitAttribute(128L * 1024 * 1024),
                new RequestFormLimitsAttribute { MultipartBodyLengthLimit = 128L * 1024 * 1024, ValueLengthLimit = 65536, MultipartHeadersCountLimit = 16 });
    }

    private static Task<PublicRecruitmentDocumentRequest?> ReadRequestAsync(RecruitmentDocumentCollectionRepository repo,
        RecruitmentCandidateActionRepository actions, string token,
        (AuthRepository.JoiningSession Session, RecruitmentDocumentCollectionRepository.DeliveredJoiningOffer Offer)? access)
    {
        if (access is not { } verified) return repo.GetPublicAsync(token, actions);
        if (verified.Offer.RosterId.HasValue) return repo.ReadRosterFormAsync(verified.Offer);
        return repo.GetPublicByHashAsync(verified.Offer.DocumentHash, verified.Offer.OfferId,
            verified.Offer.ActionHash, actions, "/api/public/recruitment/actions/joining/offer-document", verifiedJoining: true);
    }
}
