using System.Globalization;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Dapper;

namespace Payroll.API.Repositories;

public partial class AuthRepository
{
    internal const string JoiningNotAuthorized = "You are not authorized to use this page. No offer letter was sent to this email address for this request.";
    private const string AllJoiningOffers = "0000000000000000000000000000000000000000000000000000000000000000";

    internal sealed record JoiningSession(string Email, string? LegacyLinkHash);
    internal sealed record JoiningOfferChoice(long OfferId, string OfferNumber, string PositionTitle);
    internal sealed record JoiningSignIn(string SessionToken, JoiningOfferChoice[] Offers);

    internal async Task<(string? ChallengeToken, string? Error, int Status)> RequestJoiningCodeAsync(string? email,
        string? legacyLinkHash, string ipAddress, NotificationRepository notifications, CancellationToken cancellationToken)
    {
        var address = EssActivationEmail(email);
        if (address is null) return (null, "Enter the email address that received your offer letter.", 400);
        var scope = string.IsNullOrEmpty(legacyLinkHash) ? AllJoiningOffers : legacyLinkHash;
        if (!Regex.IsMatch(scope, "^[a-f0-9]{64}$")) return (null, JoiningNotAuthorized, 403);
        var challenge = NewEssActivationToken();
        var code = RandomNumberGenerator.GetInt32(1_000_000).ToString("D6", CultureInfo.InvariantCulture);
        var emailHash = EssActivationPrivateHash("joining-email:" + address);
        await using var db = CreateConnection();
        await db.OpenAsync(cancellationToken);
        await EnsureEssActivationSchemaAsync(db);
        await using (var tx = await db.BeginTransactionAsync(cancellationToken))
        {
            var ipOk = await TakeEssActivationLimitAsync(db, tx, "joining-request-ip", ipAddress, 250, TimeSpan.FromHours(1), cancellationToken);
            var emailOk = await TakeEssActivationLimitAsync(db, tx, "joining-request-email", address, 5, TimeSpan.FromHours(1), cancellationToken);
            var cooldownOk = await TakeEssActivationLimitAsync(db, tx, "joining-resend", address, 1, TimeSpan.FromSeconds(60), cancellationToken);
            if (!ipOk || !emailOk || !cooldownOk)
            {
                await tx.CommitAsync(cancellationToken);
                return (null, "Too many code requests. Please wait and try again.", 429);
            }

            var offers = await RecruitmentDocumentCollectionRepository.FindDeliveredOffersAsync(db, address,
                JoiningLegacyScope(scope), tx: tx, cancellationToken: cancellationToken);
            if (offers.Length == 0)
            {
                await tx.CommitAsync(cancellationToken);
                return (null, JoiningNotAuthorized, 403);
            }

            // The same challenge store serves two flows. Domain-separated hashes keep the grants, codes
            // and resend/revocation scopes isolated from employee activation.
            await db.ExecuteAsync(EssActivationCommand("""
                UPDATE auth_ess_activation_challenges SET ConsumedAtUtc=UTC_TIMESTAMP(6)
                WHERE EmailHash=@EmailHash AND SubjectStamp=@Scope AND VerifiedAtUtc IS NULL AND ConsumedAtUtc IS NULL;
                INSERT INTO auth_ess_activation_challenges
                    (ChallengeHash,Email,EmailHash,SubjectStamp,CodeHash,ExpiresAtUtc,CreatedAtUtc)
                VALUES (@ChallengeHash,@Email,@EmailHash,@Scope,@CodeHash,DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 10 MINUTE),UTC_TIMESTAMP(6));
                """, new { ChallengeHash = JoiningChallengeHash(challenge), Email = address, EmailHash = emailHash,
                    Scope = scope, CodeHash = EssActivationPrivateHash("joining-code:" + challenge + ":" + code) }, tx, cancellationToken));
            await tx.CommitAsync(cancellationToken);
        }
        try { await notifications.SendJoiningCodeAsync(address, code, cancellationToken); }
        catch
        {
            await db.ExecuteAsync("UPDATE auth_ess_activation_challenges SET ConsumedAtUtc=UTC_TIMESTAMP(6) WHERE ChallengeHash=@Hash",
                new { Hash = JoiningChallengeHash(challenge) });
            throw;
        }
        return (challenge, null, 200);
    }

    internal async Task<JoiningSignIn?> VerifyJoiningCodeAsync(string? challengeToken, string? code, string ipAddress, CancellationToken cancellationToken)
    {
        if (!IsEssActivationToken(challengeToken)) return null;
        await using var db = CreateConnection();
        await db.OpenAsync(cancellationToken);
        await EnsureEssActivationSchemaAsync(db);
        await using var tx = await db.BeginTransactionAsync(cancellationToken);
        var permitted = await TakeEssActivationLimitAsync(db, tx, "joining-verify-ip", ipAddress, 1000, TimeSpan.FromHours(1), cancellationToken);
        var challenge = permitted ? await db.QuerySingleOrDefaultAsync<EssActivationChallenge>(EssActivationCommand("""
            SELECT *,ExpiresAtUtc>UTC_TIMESTAMP(6) CodeValid FROM auth_ess_activation_challenges
            WHERE ChallengeHash=@Hash FOR UPDATE
            """, new { Hash = JoiningChallengeHash(challengeToken!) }, tx, cancellationToken)) : null;
        if (challenge is null || !challenge.CodeValid || challenge.ConsumedAtUtc is not null || challenge.VerifiedAtUtc is not null || challenge.Attempts >= 5)
        {
            await tx.CommitAsync(cancellationToken);
            return null;
        }
        var value = code?.Trim() ?? "";
        if (!Regex.IsMatch(value, "^[0-9]{6}$") || !FixedEssActivationHashEquals(challenge.CodeHash,
            EssActivationPrivateHash("joining-code:" + challengeToken + ":" + value)))
        {
            await db.ExecuteAsync(EssActivationCommand("UPDATE auth_ess_activation_challenges SET Attempts=Attempts+1 WHERE Id=@Id",
                new { challenge.Id }, tx, cancellationToken));
            await tx.CommitAsync(cancellationToken);
            return null;
        }
        var offers = await RecruitmentDocumentCollectionRepository.FindDeliveredOffersAsync(db, challenge.Email,
            JoiningLegacyScope(challenge.SubjectStamp), tx: tx, cancellationToken: cancellationToken);
        if (offers.Length == 0)
        {
            await ConsumeEssActivationChallengeAsync(db, tx, challenge.Id, cancellationToken);
            await tx.CommitAsync(cancellationToken);
            return null;
        }
        var session = NewEssActivationToken();
        await db.ExecuteAsync(EssActivationCommand("""
            UPDATE auth_ess_activation_challenges SET VerifiedAtUtc=UTC_TIMESTAMP(6),GrantHash=@Hash,
                GrantExpiresAtUtc=DATE_ADD(UTC_TIMESTAMP(6),INTERVAL 30 MINUTE) WHERE Id=@Id
            """, new { challenge.Id, Hash = JoiningGrantHash(session) }, tx, cancellationToken));
        await tx.CommitAsync(cancellationToken);
        return new(session, offers.Select(row => new JoiningOfferChoice(row.OfferId, row.OfferNumber, row.PositionTitle)).ToArray());
    }

    internal async Task<JoiningSession?> ReadJoiningSessionAsync(string? session, CancellationToken cancellationToken)
    {
        if (!IsEssActivationToken(session)) return null;
        await using var db = CreateConnection();
        await db.OpenAsync(cancellationToken);
        await EnsureEssActivationSchemaAsync(db);
        var row = await db.QuerySingleOrDefaultAsync<EssActivationChallenge>(EssActivationCommand("""
            SELECT Email,SubjectStamp FROM auth_ess_activation_challenges WHERE GrantHash=@Hash
            AND VerifiedAtUtc IS NOT NULL AND ConsumedAtUtc IS NULL AND GrantExpiresAtUtc>UTC_TIMESTAMP(6)
            """, new { Hash = JoiningGrantHash(session!) }, null, cancellationToken));
        return row is null ? null : new(row.Email, JoiningLegacyScope(row.SubjectStamp));
    }

    internal async Task SignOutJoiningAsync(string? session, CancellationToken cancellationToken)
    {
        if (!IsEssActivationToken(session)) return;
        await using var db = CreateConnection();
        await db.OpenAsync(cancellationToken);
        await EnsureEssActivationSchemaAsync(db);
        await db.ExecuteAsync(EssActivationCommand("""
            UPDATE auth_ess_activation_challenges SET ConsumedAtUtc=UTC_TIMESTAMP(6) WHERE GrantHash=@Hash AND ConsumedAtUtc IS NULL
            """, new { Hash = JoiningGrantHash(session!) }, null, cancellationToken));
    }

    private static string JoiningChallengeHash(string token) => HashToken("joining-challenge:" + token);
    private static string JoiningGrantHash(string token) => HashToken("joining-grant:" + token);
    private static string? JoiningLegacyScope(string scope) => scope == AllJoiningOffers ? null : scope;
}
