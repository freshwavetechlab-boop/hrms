using System.Globalization;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    public async Task<UpdatePlannedPaymentDateResult?> UpdatePlannedPaymentDateAsync(int id, AuthUser actor,
        DateOnly? plannedPaymentDate, CancellationToken cancellationToken)
    {
        await using var db = CreateConnection();
        await db.OpenAsync(cancellationToken);
        await using var tx = await db.BeginTransactionAsync(cancellationToken);
        var run = await db.QuerySingleOrDefaultAsync<PayRun>(new CommandDefinition(
            "SELECT Id,ClientId,PayPeriod,RunType,Status FROM payruns WHERE Id=@Id FOR UPDATE",
            new { Id = id }, tx, cancellationToken: cancellationToken));
        if (run is null) return null;
        if (!SelectedClientAccess.Allows(actor, run.ClientId) || actor.ClientId is int scope && scope != run.ClientId)
            throw new UnauthorizedAccessException();

        ValidatePlannedPaymentDate(run, plannedPaymentDate);
        // PayDate is the calculation basis. Actual PaymentDate belongs to individual payment records.
        await db.ExecuteAsync(new CommandDefinition(
            "UPDATE payruns SET PlannedPaymentDate=@Date WHERE Id=@Id AND ClientId=@ClientId",
            new { run.Id, run.ClientId, Date = plannedPaymentDate?.ToDateTime(TimeOnly.MinValue) },
            tx, cancellationToken: cancellationToken));
        await tx.CommitAsync(cancellationToken);
        return new(plannedPaymentDate);
    }

    internal static void ValidatePlannedPaymentDate(PayRun run, DateOnly? date)
    {
        if (run.RunType != "Regular" || run.Status is not ("Approved" or "Partially Paid"))
            throw new InvalidOperationException("A planned payment date can be changed only for approved Regular payroll with payments outstanding.");

        if (date.HasValue && (!DateOnly.TryParseExact(run.PayPeriod + "-01", "yyyy-MM-dd",
                CultureInfo.InvariantCulture, DateTimeStyles.None, out var periodStart) || date.Value < periodStart))
            throw new ArgumentOutOfRangeException(nameof(date), "Choose a planned payment date on or after the start of the pay period.");
    }
}
