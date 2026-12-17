using System.Data;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class SettingsRepository
{
    public async Task<SalaryTemplateRevisionDate?> GetSalaryTemplateRevisionDateAsync(int clientId, long templateId)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true);
        var scope = await ReadDeletionScopeAsync(db, tx, clientId, templateId, locked: false);
        if (scope is null || scope.Value.Owners.Count != 1 || (scope.Value.Header.ClientId > 0 && scope.Value.Header.ClientId != clientId))
            return null;
        return DescribeRevisionDate(await SalaryTemplateRevisionStore.ReadLatestApprovedAsync(db, tx, clientId, templateId),
            await SalaryTemplateRevisionStore.ReadPendingAsync(db, tx, clientId, templateId));
    }

    public async Task<SalaryTemplateRevisionDate?> UpdateSalaryTemplateRevisionDateAsync(int clientId, long templateId,
        SalaryTemplateRevisionDateChange change)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.ReadCommitted);
        var scope = await ReadDeletionScopeAsync(db, tx, clientId, templateId, locked: true);
        if (scope is null || scope.Value.Owners.Count != 1 || !scope.Value.Header.Active
            || (scope.Value.Header.ClientId > 0 && scope.Value.Header.ClientId != clientId))
            return null;
        await RequireEditableTemplateAsync(db, tx, templateId);

        var approved = await SalaryTemplateRevisionStore.ReadLatestApprovedAsync(db, tx, clientId, templateId);
        var pending = await SalaryTemplateRevisionStore.ReadPendingAsync(db, tx, clientId, templateId);
        var current = DescribeRevisionDate(approved, pending);
        if (!string.Equals(change.ExpectedVersion, current.Version, StringComparison.Ordinal))
            throw new DBConcurrencyException("The revision has changed. Reopen it to see the saved month.");
        if (change.EffectiveMonth == current.EffectiveMonth && !current.Pending) return current;

        if (change.EffectiveMonth is { } month)
            await SalaryTemplateRevisionStore.SetDateAsync(db, tx, clientId, templateId, month, approved, pending);
        else
            await SalaryTemplateRevisionStore.ClearAsync(db, tx, clientId, templateId);

        var result = DescribeRevisionDate(await SalaryTemplateRevisionStore.ReadLatestApprovedAsync(db, tx, clientId, templateId), null);
        await tx.CommitAsync();
        return result;
    }

    private static SalaryTemplateRevisionDate DescribeRevisionDate(SalaryTemplateRevisionStore.ApprovedCutover? approved,
        SalaryTemplateRevisionStore.PendingTemplate? pending) =>
        new(approved?.EffectiveMonth, pending is null ? approved?.Version : $"{approved?.Version}:{pending.Version}", pending is not null);
}
