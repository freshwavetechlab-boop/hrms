using System.Globalization;
using System.Security.Cryptography;
using Dapper;
using Microsoft.AspNetCore.DataProtection;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentCollectionRepository
{
    private const string OfferTokenPrefix = "offer-";
    private readonly IDataProtector offerLinkProtector = dataProtectionProvider.CreateProtector("Payroll.API.RecruitmentOfferAndDocuments.v1");

    internal string CombineOfferLink(string documentToken, string actionToken, long offerId)
    {
        if (!IsToken(documentToken) || !IsToken(actionToken) || offerId <= 0)
            throw new InvalidOperationException("The candidate offer link is unavailable.");
        return OfferTokenPrefix + offerLinkProtector.Protect($"{documentToken}.{actionToken}.{offerId.ToString(CultureInfo.InvariantCulture)}");
    }

    internal static bool IsCombinedOfferLink(string token) => token.StartsWith(OfferTokenPrefix, StringComparison.Ordinal) && token.Length > 43;

    private CombinedOfferLink? ReadCombinedOfferLink(string token)
    {
        if (!IsCombinedOfferLink(token) || token.Length > 400) return null;
        try
        {
            var parts = offerLinkProtector.Unprotect(token[OfferTokenPrefix.Length..]).Split('.');
            return parts.Length == 3 && IsToken(parts[0]) && IsToken(parts[1])
                && long.TryParse(parts[2], NumberStyles.None, CultureInfo.InvariantCulture, out var offerId) && offerId > 0
                ? new(parts[0], parts[1], offerId) : null;
        }
        catch (Exception error) when (error is CryptographicException or FormatException) { return null; }
    }

    internal async Task<string?> ResolveOfferActionTokenAsync(string token, RecruitmentCandidateActionRepository candidateActions)
    {
        var access = ReadCombinedOfferLink(token);
        if (access is null) return null;
        await using var db = Db();
        await db.OpenAsync();
        var row = await db.QuerySingleOrDefaultAsync<RequestRow>("SELECT * FROM recruitment_document_collection_requests WHERE TokenHash=@Hash", new { Hash = Hash(access.DocumentToken) });
        return row is not null && OfferBinding(row, access) is { } binding && await CandidateInRequestScopeAsync(db, null, row)
            && await candidateActions.MatchesOfferAsync(db, access.ActionToken, binding) ? access.ActionToken : null;
    }

    private static RecruitmentCandidateActionRepository.OfferResponseBinding? OfferBinding(RequestRow row, CombinedOfferLink access)
    {
        var status = PublicStatus(row.Status, row.ExpiresAtUtc, DateTime.UtcNow);
        if (status is not ("Open" or "Completed")) return null;
        if (row.OfferId == access.OfferId && row.ApplicationId.HasValue) return new(row.ClientId, row.CandidateId, access.OfferId, row.ApplicationId);
        // The existing document request is candidate-wide. A later offer can reuse a completed upload for the same recipient.
        return status == "Completed" ? new(row.ClientId, row.CandidateId, access.OfferId, null) : null;
    }

    private sealed record CombinedOfferLink(string DocumentToken, string ActionToken, long OfferId);

    private static void VerifyRecipient(RequestRow row, string email)
    {
        if (!IsEmail(email) || !CryptographicOperations.FixedTimeEquals(Convert.FromHexString(row.RecipientHash), Convert.FromHexString(EmailHash(email))))
            throw new RecruitmentDocumentCollectionValidationException("Enter the email address that received this offer letter.");
    }
}
