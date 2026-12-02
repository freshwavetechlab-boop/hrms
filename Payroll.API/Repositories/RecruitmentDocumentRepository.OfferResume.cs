using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    internal static async Task<bool> HasVisibleRosterOfferForResumeAsync(MySqlConnection db, RecruitmentCandidate candidate, AuthUser user)
    {
        if (!CanReadRosterForSummary(user) || !SelectedClientAccess.Allows(user, candidate.ClientId)
            || user.ClientId.HasValue && user.ClientId != candidate.ClientId
            || !await CommunicationRepository.MailTableExistsAsync(db, "recruitment_document_roster")) return false;
        var rows = (await db.QueryAsync<RecruitmentDocumentRosterRow>(RosterJoiningRowsSql
            + " WHERE r.CandidateId=@CandidateId AND r.ClientId=@ClientId", new { CandidateId = candidate.Id, candidate.ClientId })).ToList();
        if (rows.Count == 0) return false;
        if (!RecruitmentAccessScope.IsRestricted(user)) return true;

        await RecruitmentEmployeeMasterSync.ApplyAsync(db, rows);
        var permittedLocations = await RecruitmentAccessScope.WorkLocationsAsync(db, user, candidate.ClientId);
        return rows.Any(row => CanSeeLocation(user, row.WorkLocationId, permittedLocations));
    }
}
