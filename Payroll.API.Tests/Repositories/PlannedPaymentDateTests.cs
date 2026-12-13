using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public class PlannedPaymentDateTests
{
    [Theory]
    [InlineData("Draft")]
    [InlineData("Pending Approval")]
    [InlineData("Paid")]
    [InlineData("Failed")]
    public void Only_approved_runs_with_outstanding_payments_are_editable(string status)
    {
        var run = new PayRun { Status = status, PayPeriod = "2026-12" };
        Assert.Throws<InvalidOperationException>(() => PayRunRepository.ValidatePlannedPaymentDate(run, null));
    }

    [Theory]
    [InlineData("Approved")]
    [InlineData("Partially Paid")]
    public void Approved_regular_runs_allow_clearing_and_dates_in_later_months(string status)
    {
        var run = new PayRun { Status = status, PayPeriod = "2026-12" };
        PayRunRepository.ValidatePlannedPaymentDate(run, null);
        PayRunRepository.ValidatePlannedPaymentDate(run, new DateOnly(2026, 12, 1));
        PayRunRepository.ValidatePlannedPaymentDate(run, new DateOnly(2027, 1, 7));
        Assert.Throws<ArgumentOutOfRangeException>(() => PayRunRepository.ValidatePlannedPaymentDate(run, new DateOnly(2026, 11, 30)));
        run.RunType = "Off Cycle";
        Assert.Throws<InvalidOperationException>(() => PayRunRepository.ValidatePlannedPaymentDate(run, null));
    }

    [Fact]
    public void Null_is_an_explicit_clear_and_missing_date_is_rejected()
    {
        var json = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        Assert.Null(JsonSerializer.Deserialize<UpdatePlannedPaymentDateRequest>("""{"plannedPaymentDate":null}""", json)!.PlannedPaymentDate);
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<UpdatePlannedPaymentDateRequest>("{}", json));
    }

    [Fact]
    public void Selected_client_scope_applies_payroll_run_ownership_to_the_update_route()
    {
        const string route = "/api/pay-runs/17/planned-payment-date";
        Assert.True(SelectedClientOwnershipCatalog.IsAllowedScopedRequest("PUT", route));
        Assert.Equal(new ScopeOwnershipReference("payrun", "17"), Assert.Single(SelectedClientOwnershipCatalog.RouteReferences(route)));
    }
}
