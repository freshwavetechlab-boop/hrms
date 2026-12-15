using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class RecruitmentRepository
{
    internal const string QuickRequestSource = "Quick Recruitment";
    private const string QuickRequestCreatedAction = "Quick Recruitment Create";

    internal Task<(RecruitmentRequisition? Row, string Error)> SaveQuickDraftAsync(SaveRecruitmentRequisition request, AuthUser user) =>
        SaveDraftCoreAsync(request, user, quickRecruitment: true);

    internal sealed record BulkPostingCorrection(long Id, long? PositionId, string? Title, DateTime? OpensAtUtc, DateTime? ClosesAtUtc);
    private sealed record BulkHiringCorrection(DateTime UpdatedAt, BulkPostingCorrection? Posting);

    internal Task<(RecruitmentRequisition? Row, string Error)> SaveQuickBulkEditAsync(SaveRecruitmentRequisition request,
        DateTime updatedAt, BulkPostingCorrection? posting, AuthUser user) =>
        SaveDraftCoreAsync(request, user, quickRecruitment: true, bulkCorrection: new(updatedAt, posting));

    private static async Task<(string Value, string Error)> EnsureQuickDropdownAsync(MySqlConnection db, MySqlTransaction tx, int clientId, string type, string value)
    {
        var found = await db.QueryFirstOrDefaultAsync<DropdownMaster>(@"SELECT Value,IsActive FROM dropdownmasters
WHERE ClientId IN (0,@ClientId) AND Type=@Type AND UPPER(TRIM(Value))=UPPER(@Value)
ORDER BY IsActive DESC,(ClientId=@ClientId) DESC,Id LIMIT 1", new { ClientId = clientId, Type = type, Value = value }, tx);
        if (found is not null) return found.IsActive ? (found.Value, "") : ("", $"Choose an active {type.ToLowerInvariant()} or ask your administrator to reactivate it.");
        await db.ExecuteAsync(@"INSERT INTO dropdownmasters(ClientId,Type,Value,IsActive) VALUES (@ClientId,@Type,@Value,TRUE)
ON DUPLICATE KEY UPDATE Id=Id", new { ClientId = clientId, Type = type, Value = value }, tx);
        return (value, "");
    }

    internal async Task<RecruitmentRequisition?> GetQuickRequestAsync(long id, int clientId, AuthUser user)
    {
        var row = await GetAsync(id, user);
        if (row is null || row.ClientId != clientId || row.SourceType != QuickRequestSource) return null;
        await using var db = Db();
        return await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM recruitment_audit
WHERE EntityType='RecruitmentRequisition' AND EntityId=@Id AND Action=@QuickRequestCreatedAction)", new { Id = id, QuickRequestCreatedAction }) ? row : null;
    }

    internal async Task<(RecruitmentRequisition? Row, string Error)> ApproveQuickRequestAsync(long id, int clientId, AuthUser user)
    {
        if (!RecruitmentPermissions.CanCreateRequisitions(user) || !RecruitmentPermissions.CanPublishJobs(user)) throw new UnauthorizedAccessException();
        var row = await GetQuickRequestAsync(id, clientId, user);
        if (row is null) return (null, "The request was not created in Q mode or is outside your permitted scope.");
        if (row.Status == "Draft")
        {
            if (!RecruitmentPermissions.CanEditRequisition(user, row)) throw new UnauthorizedAccessException();
            await using var db = Db();
            await db.OpenAsync();
            await using var tx = await db.BeginTransactionAsync();
            var updated = await db.ExecuteAsync(@"UPDATE recruitment_requisitions SET Status='Approved',SubmittedAt=UTC_TIMESTAMP(),UpdatedAt=UTC_TIMESTAMP()
WHERE Id=@Id AND ClientId=@ClientId AND Status='Draft' AND WorkflowInstanceId IS NULL", new { Id = id, ClientId = clientId }, tx);
            if (updated == 0) return (null, "The request changed or now has a configured approval in progress. Refresh before publishing.");
            await AuditAsync(db, id, "Quick Recruitment Approval", user.Id, new { row.ClientId, row.SalaryMin, row.SalaryMax, row.Currency }, tx);
            await tx.CommitAsync();
        }
        else if (row.Status != "Approved") return (null, "Finish the current hiring approval before publishing this job.");

        await CreateOpenPositionAsync(id, user.Id);
        return (await GetAsync(id, user), "");
    }
}
