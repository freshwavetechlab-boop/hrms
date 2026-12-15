using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentQuickRepository
{
    internal const string CandidateIntakeCodePrefix = "Q-INTAKE-";
    internal static string CandidateIntakeTitle(string clientName) => ClientLabel(clientName, "Bulk Job", 180);

    internal Task<RecruitmentJobPosting> EnsureCandidateIntakeAsync(int clientId, RecruitmentQuickCandidateIntake intake, AuthUser user)
    {
        RequireAccess(clientId, user);
        if (!RecruitmentPermissions.CanPublishJobs(user)) throw new UnauthorizedAccessException();
        if (intake.RequestKey == Guid.Empty || intake.Openings <= 0 || intake.AnnualCtc is < 0 or > MaximumAnnualSalary)
            throw new InvalidOperationException("Reopen the candidate form or download a fresh Excel template.");
        return EnsureAsync();

        async Task<RecruitmentJobPosting> EnsureAsync()
        {
            var result = await WithClientLockAsync(clientId, async db =>
            {
                var clientName = await db.ExecuteScalarAsync<string?>("SELECT Name FROM clients WHERE Id=@Id AND IsActive=TRUE", new { Id = clientId })
                    ?? throw new InvalidOperationException("Select an active client.");
                var code = $"{CandidateIntakeCodePrefix}{clientId}-{intake.RequestKey:N}";
                var id = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_requisitions
WHERE ClientId=@ClientId AND ExternalPositionCode=@Code", new { ClientId = clientId, Code = code });
                var requisition = id is > 0
                    ? await requests.GetQuickRequestAsync(id.Value, clientId, user) ?? throw new UnauthorizedAccessException()
                    : null;
                if (requisition is null)
                {
                    var locations = await RecruitmentAccessScope.WorkLocationsAsync(db, user, clientId);
                    var location = locations.FirstOrDefault();
                    var requesters = await requests.GetRequestersAsync(clientId, user);
                    var role = new SaveRecruitmentQuickRole
                    {
                        ClientId = clientId, RequestKey = intake.RequestKey, Title = CandidateIntakeTitle(clientName),
                        Description = "Internal candidate intake for this client. This recruitment request groups candidates supplied by the client so the hiring team can review their applications, prepare individual offers and track joining in one place.",
                        Department = "General", Location = location?.Name ?? "Internal Hiring", WorkLocationId = location?.Id,
                        RequesterUserId = requesters.FirstOrDefault(person => person.UserId == user.Id)?.UserId ?? requesters.FirstOrDefault()?.UserId,
                        Openings = intake.Openings, SalaryMax = decimal.Round(intake.AnnualCtc, 2),
                    };
                    var draft = await BuildRequestAsync(db, clientName, role, code, user, null);
                    draft.IsReplacement = intake.Replacement;
                    var (saved, error) = await requests.SaveQuickDraftAsync(draft, user);
                    requisition = saved ?? throw new InvalidOperationException(error);
                }
                return await TryPublishAsync(db, requisition, user, republish: false,
                    window: new(null, DateTime.UtcNow, "", ""), internalIntake: true);
            });
            return result.Job is { Status: "Published" } job && result.Error.Length == 0
                ? job : throw new InvalidOperationException(result.Error.Length > 0 ? result.Error : "The internal hiring job could not be prepared.");
        }
    }
}
