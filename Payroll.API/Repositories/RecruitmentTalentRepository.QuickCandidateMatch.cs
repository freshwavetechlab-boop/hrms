using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    // The same lookup is used on review, confirmation and new-profile save. Two
    // results are enough to rule out a unique identity without listing people.
    private static async Task<List<RecruitmentCandidate>> QuickMatchesAsync(MySqlConnection db, int clientId, string email, string phone) =>
        (await db.QueryAsync<RecruitmentCandidate>(@"SELECT Id, ClientId, CandidateCode, FirstName, LastName, Email, Phone,
       CurrentTitle, CurrentCompany, ProfileStatus, ConsentStatus, RetentionUntil
FROM recruitment_candidates
WHERE ClientId=@ClientId AND ProfileStatus<>'Archived' AND ((@Email<>'' AND NormalizedEmail=@Email)
 OR (@Phone<>'' AND (NormalizedPhone=@Phone OR (LENGTH(@Phone)>=10 AND RIGHT(NormalizedPhone,10)=RIGHT(@Phone,10))))) LIMIT 2",
            new { ClientId = clientId, Email = email, Phone = phone })).AsList();

    internal async Task<QuickCandidateReview?> CheckQuickCandidateAsync(QuickCandidateLookup request, AuthUser user)
    {
        if (!user.IsActive || user.MustChangePassword || !CanAccessClient(user, request.ClientId)
            || !SelectedClientAccess.Allows(user, request.ClientId)) return null;
        await using var db = Db();
        await db.OpenAsync();
        RecruitmentOpenPosition? position = null;
        if (request.PositionId is > 0)
        {
            position = await db.QuerySingleOrDefaultAsync<RecruitmentOpenPosition>(
                "SELECT Id, ClientId, JobLocation, Status FROM recruitment_open_positions WHERE Id=@PositionId AND ClientId=@ClientId", request);
            if (position is null || !await RecruitmentAccessScope.CanAccessLocationAsync(db, user, request.ClientId, position.JobLocation))
                return null;
        }

        var matches = await QuickMatchesAsync(db, request.ClientId, NormalizeEmail(request.Email), NormalizePhone(request.Phone));
        if (matches.Count == 0) return new(null);
        if (matches.Count > 1) return new(null, "These contacts match multiple profiles. Check the email and phone before continuing.");
        var candidate = matches[0];
        if (!await CanAccessCandidateAsync(db, user, candidate))
            return new(null, "You do not have access to the matching profile. Ask a recruiter with access to review it.");
        var linked = position is not null && await db.ExecuteScalarAsync<bool>(
            "SELECT EXISTS(SELECT 1 FROM recruitment_candidate_applications WHERE CandidateId=@CandidateId AND PositionId=@PositionId)",
            new { CandidateId = candidate.Id, request.PositionId });
        return ReviewQuickMatch(candidate, request, linked, position?.Status);
    }

    private static string ProfileName(RecruitmentCandidate candidate) => $"{candidate.FirstName} {candidate.LastName}".Trim();

    internal static string ApplicationProfileBlock(RecruitmentCandidate candidate)
    {
        if (!candidate.ProfileStatus.Equals("Active", StringComparison.OrdinalIgnoreCase)) return $"A new application cannot be created for a {candidate.ProfileStatus} talent profile.";
        if (candidate.ConsentStatus.Equals("Revoked", StringComparison.OrdinalIgnoreCase)) return "Candidate consent is revoked. A new application cannot be created.";
        if (candidate.RetentionUntil < DateTime.UtcNow) return "Candidate retention period has expired. Review or archive the talent profile before further processing.";
        return "";
    }

    internal static QuickCandidateReview ReviewQuickMatch(RecruitmentCandidate candidate, QuickCandidateLookup request, bool linked, string? positionStatus)
    {
        var email = NormalizeEmail(request.Email);
        var phone = NormalizePhone(request.Phone);
        var profile = new QuickCandidateMatch(candidate.Id, candidate.CandidateCode, ProfileName(candidate), candidate.Email, candidate.Phone,
            candidate.CurrentTitle, candidate.CurrentCompany, candidate.ProfileStatus,
            email.Length > 0 && email == NormalizeEmail(candidate.Email), phone.Length > 0 && phone == NormalizePhone(candidate.Phone));
        var reason = ApplicationProfileBlock(candidate);
        if (reason.Length == 0 && linked) reason = "This candidate has already applied for this job. Choose another job.";
        if (reason.Length == 0 && positionStatus is "Closed" or "Cancelled" or "Filled")
            reason = "This job is no longer accepting applications. Choose another job.";
        return new(profile, reason);
    }

    internal static bool StillMatchesConfirmation(IReadOnlyList<RecruitmentCandidate> matches, long candidateId, QuickProfileConfirmation confirmed) =>
        matches is [var candidate] && candidate.Id == candidateId && candidate.ClientId == confirmed.ClientId
        && ProfileName(candidate) == confirmed.SavedName && candidate.Email == confirmed.SavedEmail && candidate.Phone == confirmed.SavedPhone;
}
