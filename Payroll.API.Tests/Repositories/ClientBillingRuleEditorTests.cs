using System.Text.Json;
using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public sealed class ClientBillingRuleEditorTests
{
    private static readonly ClientBillingServiceCharge BasicCharge = new(0, "Basic Pay", 3.125m, true);
    private static readonly ClientBillingCostRuleLine ExistingCharge = new() { Id = 8, BaseType = "Billable Salary", RateType = "Percent" };

    [Fact]
    public void Creates_a_percentage_or_updates_the_matching_percentage_line()
    {
        Assert.Empty(ClientBillingRepository.ValidateServiceCharge(BasicCharge with { RatePercent = 0 }, []));
        Assert.Empty(ClientBillingRepository.ValidateServiceCharge(BasicCharge with { LineId = 8 }, [ExistingCharge]));
    }

    [Fact]
    public void Accepts_monthly_ctc_for_new_and_existing_service_charges()
    {
        var charge = BasicCharge with { BaseType = ClientBillingServiceCharge.MonthlyCtcBase };
        Assert.Empty(ClientBillingRepository.ValidateServiceCharge(charge, []));
        Assert.Empty(ClientBillingRepository.ValidateServiceCharge(charge with { LineId = 8 }, [ExistingCharge]));
        var saved = new ClientBillingCostRuleLine { Id = 8, BaseType = charge.BaseType, RateType = "Percent" };
        Assert.Empty(ClientBillingRepository.ValidateServiceCharge(charge with { LineId = 8, RatePercent = 1.48m }, [saved]));
    }

    [Fact]
    public void Component_based_charge_requires_a_code_and_can_be_edited_on_the_same_line()
    {
        var charge = BasicCharge with { BaseType = ClientBillingServiceCharge.SalaryComponentBase };
        Assert.NotEmpty(ClientBillingRepository.ValidateServiceCharge(charge, []));
        charge = charge with { ComponentCode = "HRA" };
        Assert.Empty(ClientBillingRepository.ValidateServiceCharge(charge, []));
        var saved = new ClientBillingCostRuleLine { Id = 8, BaseType = charge.BaseType, RateType = "Percent", MatchValue = "HRA" };
        Assert.Empty(ClientBillingRepository.ValidateServiceCharge(charge with { LineId = 8, ComponentCode = "BASIC" }, [saved]));
        Assert.Empty(ClientBillingRepository.ValidateServiceCharge(BasicCharge with { LineId = 8 }, [saved]));
    }

    [Theory]
    [InlineData("Commission", "Percent", "", 10)]
    [InlineData("Commission", "Percent", "HRA", 101)]
    [InlineData("Commission", "Fixed", "HRA", 10)]
    [InlineData("Payroll Component", "Percent", "HRA", 10)]
    public async Task Advanced_line_editor_rejects_invalid_salary_component_bases(string lineType, string rateType, string code, int rate)
    {
        var repo = new ClientBillingRepository(new ConfigurationBuilder().Build());
        var line = new ClientBillingCostRuleLine { HeaderId = 1, BaseType = ClientBillingServiceCharge.SalaryComponentBase,
            LineType = lineType, RateType = rateType, MatchValue = code, RateValue = rate };
        var result = await repo.SaveAdvancedLineAsync(line);
        Assert.NotEmpty(result.Error);
    }

    [Fact]
    public void Stale_or_custom_commissions_cannot_be_replaced_by_the_rule_form()
    {
        var update = BasicCharge with { LineId = 8 };
        Assert.NotEmpty(ClientBillingRepository.ValidateServiceCharge(BasicCharge, [ExistingCharge]));
        Assert.NotEmpty(ClientBillingRepository.ValidateServiceCharge(update, []));
        Assert.NotEmpty(ClientBillingRepository.ValidateServiceCharge(update, [ExistingCharge, new() { Id = 9 }]));
        Assert.NotEmpty(ClientBillingRepository.ValidateServiceCharge(update, [new() { Id = 8, BaseType = "Basic Pay", RateType = "Fixed" }]));
        Assert.NotEmpty(ClientBillingRepository.ValidateServiceCharge(update, [new() { Id = 8, BaseType = "Net Pay", RateType = "Percent" }]));
    }

    [Fact]
    public void Rejects_unknown_bases_and_unrepresentable_rates()
    {
        Assert.NotEmpty(ClientBillingRepository.ValidateServiceCharge(BasicCharge with { BaseType = "Annual CTC" }, []));
        foreach (var rate in new[] { -0.01m, 100.001m, 2.12345m })
            Assert.NotEmpty(ClientBillingRepository.ValidateServiceCharge(BasicCharge with { RatePercent = rate }, []));
    }

    [Fact]
    public void Invoice_items_round_trip_as_canonical_codes_and_omit_the_storage_field()
    {
        var row = new ClientBillingCostRuleHeader { InvoiceItems = ["component:basic", "service-charge", "GST", "component:old"] };
        Assert.Empty(ClientBillingRepository.NormalizeInvoiceItems(row, ["component:OLD"], ["BASIC"]));
        string[] expected = ["component:BASIC", "service-charge", "gst", "component:OLD"];
        Assert.Equal(expected, ClientBillingCostRuleHeader.ReadInvoiceItems(row.InvoiceItemsJson));
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        var json = JsonSerializer.Serialize(row, options);
        Assert.DoesNotContain("invoiceItemsJson", json);
        Assert.Equal(expected, JsonSerializer.Deserialize<ClientBillingCostRuleHeader>(json, options)!.InvoiceItems);
        Assert.Null(JsonSerializer.Deserialize<ClientBillingCostRuleHeader>("{}", options)!.InvoiceItems);
        var reset = JsonSerializer.Deserialize<ClientBillingCostRuleHeader>("""{"invoiceItems":[]}""", options)!;
        Assert.Empty(reset.InvoiceItems!);
        Assert.Null(reset.InvoiceItemsJson);
    }

    [Theory]
    [InlineData("service-charge", "SERVICE-CHARGE")]
    [InlineData("component:basic", "component:BASIC")]
    [InlineData("component:DEACTIVATED", "gst")]
    [InlineData("component:", "gst")]
    [InlineData("employee:27", "gst")]
    [InlineData(null, "gst")]
    public void Invoice_items_reject_duplicates_or_unknown_choices(string first, string second)
    {
        var row = new ClientBillingCostRuleHeader { InvoiceItems = [first, second] };
        Assert.NotEmpty(ClientBillingRepository.NormalizeInvoiceItems(row, [], ["BASIC"]));
    }

    [Fact]
    public void Missing_charge_input_cannot_default_to_zero_or_tax_exempt()
    {
        var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<ClientBillingServiceCharge>("""{"baseType":"Basic Pay","taxApplicable":true}""", options));
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<ClientBillingServiceCharge>("""{"baseType":"Basic Pay","ratePercent":5}""", options));
        Assert.Equal(BasicCharge, JsonSerializer.Deserialize<ClientBillingServiceCharge>(JsonSerializer.Serialize(BasicCharge, options), options));
    }

    [Fact]
    public void Selected_client_requests_check_both_rule_and_charge_ownership()
    {
        const string route = "/api/client-billing/advanced/rules";
        Assert.True(SelectedClientOwnershipCatalog.IsAllowedScopedRequest("POST", route));
        Assert.True(SelectedClientOwnershipCatalog.TryRootReference(route, "8", out var header));
        Assert.Equal(new ScopeOwnershipReference("billing-header", "8"), header);
        Assert.True(SelectedClientOwnershipCatalog.TryReference(route, "lineId", "9", out var line));
        Assert.Equal(new ScopeOwnershipReference("billing-line", "9"), line);
    }

    [Fact]
    public void Hard_delete_requires_ownership_of_the_rule_in_the_url()
    {
        const string route = "/api/client-billing/advanced/rules/8?clientId=7";
        Assert.True(SelectedClientOwnershipCatalog.IsAllowedScopedRequest("DELETE", route));
        Assert.Equal(new ScopeOwnershipReference("billing-header", "8"), Assert.Single(SelectedClientOwnershipCatalog.RouteReferences(route)));
    }

    [Fact]
    public void Single_line_delete_checks_both_line_and_parent_under_selected_client()
    {
        const string route = "/api/client-billing/advanced/lines/9?clientId=7&headerId=8";
        Assert.True(SelectedClientOwnershipCatalog.IsAllowedScopedRequest("DELETE", route));
        Assert.Equal(new ScopeOwnershipReference("billing-line", "9"), Assert.Single(SelectedClientOwnershipCatalog.RouteReferences(route)));
        Assert.True(SelectedClientOwnershipCatalog.TryReference(route, "headerId", "8", out var header));
        Assert.Equal(new ScopeOwnershipReference("billing-header", "8"), header);
    }

    [Theory]
    [InlineData(0, 7)]
    [InlineData(8, 0)]
    public async Task Cannot_hard_delete_without_a_rule_and_client_id(int ruleId, int clientId)
    {
        var repo = new ClientBillingRepository(new ConfigurationBuilder().Build());
        Assert.False(await repo.DeleteAdvancedRuleAsync(ruleId, clientId));
        Assert.False(await repo.DeleteAdvancedLineAsync(9, ruleId, clientId));
    }

    [Fact]
    public async Task Zero_line_id_never_falls_back_to_deleting_the_parent()
    {
        var repo = new ClientBillingRepository(new ConfigurationBuilder().Build());
        Assert.False(await repo.DeleteAdvancedLineAsync(0, 8, 7));
    }
}
