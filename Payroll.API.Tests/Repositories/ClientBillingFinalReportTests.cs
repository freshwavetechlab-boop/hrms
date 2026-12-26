using System.Text.Json;
using Payroll.API.Repositories;
using Payroll.API.Models;
using static Payroll.API.Repositories.ReportingRepository;

namespace Payroll.API.Tests.Repositories;

public class ClientBillingFinalReportTests
{
    [Fact]
    public void Monthly_adjustment_is_applied_once_without_changing_payroll_or_manpower()
    {
        var report = new ReportResult { Columns = ["Service Charge", "GST", "Invoice"],
            Rows = [new() { ["Employee Code"] = "A", ["Invoice"] = 500m }, new() { ["Employee Code"] = "B", ["Invoice"] = 300m }] };
        var sheet = new AdjustmentSheet(2, "2026-11", 8, 1, new(18, 3.85m),
            [new("Prior period", "Addition", 1000, true, true), new("Credit", "Deduction", 100, false, false)]);
        ApplyBillingAdjustments(report, null, sheet, "North");
        Assert.Equal(4, report.Rows.Count);
        Assert.Equal(500m, report.Rows[0]["Invoice"]);
        Assert.Equal("North", report.Rows[2]["Billing Region"]);
        Assert.False(report.Rows[2].ContainsKey("Gross"));
        Assert.Equal(38.50m, report.Rows[2]["Service Charge"]);
        Assert.Equal(186.93m, report.Rows[2]["GST"]);
        Assert.Equal(-100m, report.Rows[3]["Invoice"]);
        var ledger = new InvoiceLedger("BASIC", []);
        ApplyBillingAdjustments(new(), ledger, sheet, "North");
        Assert.Equal(0, ledger.Manpower);
        Assert.Equal(1125.43m, ledger.GrandTotal);
        Assert.Equal(ledger.GrandTotal, report.Rows.Skip(2).Sum(r => (decimal)r["Invoice"]!));
        Assert.Equal(ledger.GrandTotal, ledger.Charges(true).Sum(c => c.Amount) + ledger.Taxes("CGST_SGST").Sum(t => t.Amount));
        Assert.Contains(ledger.Charges(true), c => c.Label.Contains("Prior period") && c.Amount == 1000m);
    }

    [Fact]
    public void Monthly_adjustments_are_isolated_by_client_region_and_month()
    {
        var key = AdjustmentKey(42, "2026-11", 8);
        Assert.NotEqual(key, AdjustmentKey(42, "2026-12", 8));
        Assert.NotEqual(key, AdjustmentKey(42, "2026-11", 9));
        Assert.NotEqual(key, AdjustmentKey(42, "2026-11", null));
        Assert.NotEqual(key, AdjustmentKey(43, "2026-11", 8));
    }

    [Fact]
    public void Single_site_filter_does_not_repeat_shared_region_adjustments()
    {
        Dictionary<int, ClientInvoiceTemplate> regions = new()
        {
            [5] = new() { RegionLocationIds = [5, 7] }, [9] = new()
        };
        Assert.Equal(new int?[] { 5, 9 }, AdjustmentScopes(regions, true, null, null));
        Assert.Equal(5, Assert.Single(AdjustmentScopes(regions, true, 5, null)));
        Assert.Empty(AdjustmentScopes(regions, true, null, 5));
        Assert.Empty(AdjustmentScopes(regions, true, null, 7));
        Assert.Equal(9, Assert.Single(AdjustmentScopes(regions, true, null, 9)));
        Assert.Null(Assert.Single(AdjustmentScopes([], false, null, null)));
        Assert.Empty(AdjustmentScopes([], false, null, 7));
    }

    [Fact]
    public void Mixed_site_fees_and_duplicate_adjustment_reasons_are_rejected()
    {
        var standard = Rule(1, "Commission", "Service Charge", "Billable Salary", "Percent", 3.85m);
        var site = standard with { HeaderId = 2, WorkLocationId = 9, RateValue = 3.26m };
        var rates = AdjustmentRuleRates(5, [5, 9], [standard, site]);
        Assert.Equal(new AdjustmentRates(18, null), rates);
        var line = new AdjustmentLine("July credit", "Deduction", 50, true, false);
        Assert.Throws<ArgumentException>(() => ValidateAdjustmentLines([line with { ServiceCharge = true }], rates));
        Assert.Throws<ArgumentException>(() => ValidateAdjustmentLines([line, line with { Reason = " july  CREDIT " }], rates));
        Assert.Throws<ArgumentException>(() => ValidateAdjustmentLines([line with { Amount = -1m }], rates));
        Assert.Single(ValidateAdjustmentLines([line], rates));
        var ledger = new InvoiceLedger("BASIC", []);
        ApplyBillingAdjustments(new(), ledger, new(2, "2026-11", 5, 1, rates, [line]), "North");
        Assert.Equal(-59m, ledger.GrandTotal);
    }

    [Theory]
    [InlineData(false, 995)]
    [InlineData(true, 1000)]
    public void Invoice_layout_groups_billed_amounts_without_changing_subtotal(bool showBreakdown, int wagesExpected)
    {
        var layout = new ClientInvoiceLayout("Client invoice", showBreakdown, "Wages", ["component:OT", "deduction:TRANSPORT"],
            [new("Combined PF", ["component:EPF_ER", "component:EPF_ADMIN"], true)],
            "Total", "Taxable value", "Invoice amount", true, true, "");
        var charges = new[]
        {
            new InvoiceCharge("component:OT", "Extra Duty", 10),
            new InvoiceCharge("deduction:TRANSPORT", "Transport", -15),
            new InvoiceCharge("component:EPF_ER", "Employer PF", 120),
            new InvoiceCharge("component:EPF_ADMIN", "PF Admin", 10),
            new InvoiceCharge("component:BONUS", "Bonus", 50),
            new InvoiceCharge("service:Service charge", "Service charge", 25)
        }.ToDictionary(c => c.Key);
        var result = InvoiceLedger.FormatLayoutAmounts(layout, 1000, 1200, true, "Rupees one thousand two hundred only",
            charges, [new("EPF_ER", "Employer PF", true), new("BONUS", "Bonus", false)]);

        Assert.Equal(wagesExpected, result.Wages);
        Assert.Equal(new ClientInvoiceAmount("Combined PF", 130), result.Charges[0]);
        Assert.DoesNotContain(result.Charges, row => row.Label == "Employer PF");
        Assert.Equal(new ClientInvoiceAmount("Service charge", 25), Assert.Single(result.ServiceCharges));
        Assert.Equal(1175, result.BaseTotal);
        Assert.Equal(1200, result.Wages + result.Charges.Sum(r => r.Amount) + result.ServiceCharges.Sum(r => r.Amount));
        Assert.Equal(6, charges.Count);
    }

    private static readonly BillingEmployeeRow Employee = new(1, "2026-07", "Regular", "Regular", "Approved", 11, 1,
        "TEST001", "Test Employee", "", 31, 31, 11000, 1000, 0, 0, 10000, "Client", 10, "Site", 14000, 31);

    private static BillingComponentLine Line(int id, string code, string name, decimal amount) =>
        new(id, code, name, "Earning", "", "None", amount, 1);

    private static AdvancedBillingRuleRow Rule(int index, string kind, string code, string basis = "Processed Amount",
        string rate = "Actual", decimal value = 0, bool commissionBase = false) => new(1, 1, null, "Client rule",
        18, index, kind, code, "", basis, rate, value, true, commissionBase, "Salary", index);

    private static (List<string> Columns, Dictionary<string, object?> Row) Run(List<BillingEmployeeRow> employees, List<BillingComponentLine> lines,
        List<BillingConfigRow>? configs = null, List<AdvancedBillingRuleRow>? rules = null, bool enabled = true)
    {
        var columns = lines.DistinctBy(l => (l.Category, l.ComponentCode, l.Name))
            .Select(l => new BillingComponentColumn(l.Category, l.ComponentCode, l.Name, l.SortOrder, l.Name)).ToList();
        var result = ReportingRepository.BuildFinalBillingReport(employees,
            lines.ToLookup(l => l.PayRunEmployeeId).ToDictionary(g => g.Key, g => g.ToList()), columns, enabled, configs ?? [], rules ?? []);
        return (result.Columns, Assert.Single(result.Rows));
    }

    [Fact]
    public void Regional_report_uses_saved_split_components_and_the_effective_rule_at_each_work_location()
    {
        var details = JsonSerializer.Serialize(new object[]
        {
            new { Id = "BASIC", Name = "Basic", Category = "Earning", amount = 11000m, monthlyAmount = 16000m,
                locationParts = new[] {
                    new PayrollLocationComponentPart("A", "A", 10, "T", 31, 10, 10, "SourceFormulaPerPart", "", 15500, 5000),
                    new PayrollLocationComponentPart("B", "B", 20, "T", 31, 21, 21, "SourceFormulaPerPart", "", 9000, 6000) } },
            new { Id = "PF", Name = "PF", Category = "Deduction", amount = 1000m, monthlyAmount = 1000m },
            new { Id = "LOCATION_REFERENCE", Category = "Summary", referenceAssignmentId = "B" }
        });
        var employees = AllocateRegionalPayroll(Employee with { SplitSiteIds = [10, 20] }, details,
            new Dictionary<int, string> { [10] = "HQ", [20] = "Field" }).Select(item => item with
            {
                RegionId = item.WorkLocationId == 10 ? 10 : 99,
                RegionName = item.WorkLocationId == 10 ? "HQ region" : "Field region"
            }).ToList();
        Assert.Equal(1000m, employees.Single(item => item.WorkLocationId == 20).StatutoryDeductions);
        Assert.Equal(9000m, Assert.Single(employees[1].SiteLines!, line => line.ComponentCode == "BASIC").MonthlyAmount);
        Assert.Equal(Employee.NetPay, employees.Sum(item => item.NetPay));
        var wage = Rule(1, "Payroll Component", "BASIC", commissionBase: true);
        var fee = Rule(2, "Commission", "", "Billable Salary", "Percent", 5);
        var rules = new List<AdvancedBillingRuleRow> { wage, fee,
            wage with { HeaderId = 2, WorkLocationId = 99 }, fee with { HeaderId = 2, WorkLocationId = 99, RateValue = 10 } };
        var report = BuildFinalBillingReport(employees, new() { [11] = [Line(11, "BASIC", "Basic", 11000)] },
            [new("Earning", "BASIC", "Basic", 1, "Basic")], true, [], rules, regional: true);
        Assert.Equal(2, report.Rows.Count);
        var hq = report.Rows.Single(row => Equals(row["Billing Region"], "HQ region"));
        var field = report.Rows.Single(row => Equals(row["Billing Region"], "Field region"));
        Assert.Equal(5000m, hq["Basic"]);
        Assert.Equal(250m, hq["Service Charge"]);
        Assert.Equal(6000m, field["Basic"]);
        Assert.Equal(600m, field["Service Charge"]);
        Assert.Equal(13983m, report.Rows.Sum(row => (decimal)row["Invoice"]!));
    }

    [Fact]
    public void Unreferenced_monthly_split_bills_saved_pf_by_earned_basic_and_flat_phone_only_once()
    {
        var row = Employee with { WorkLocationId = 0, GrossPay = 11000, StatutoryDeductions = 1000, NetPay = 10000 };
        var sites = new Dictionary<int, string> { [10] = "HQ", [20] = "Field" };
        var details = MonthlyPfSplit();
        var parts = AllocateRegionalPayroll(row, details, sites);
        Assert.Equal(2, parts.Count);
        Assert.All(parts, p => Assert.Null(p.BillingIssue));
        Assert.Equal(row.NetPay, parts.Sum(p => p.NetPay));
        Assert.Equal(row.StatutoryDeductions, parts.Sum(p => p.StatutoryDeductions));
        decimal[] Amounts(string code) => parts.OrderBy(p => p.WorkLocationId)
            .Select(p => p.SiteLines!.Where(l => l.ComponentCode == code).Sum(l => l.Amount)).ToArray();
        Assert.Equal(new decimal[] { 250, 750 }, Amounts("CUSTOM_PF"));
        Assert.Equal(new decimal[] { 250, 750 }, Amounts("CUSTOM_ER"));
        Assert.Equal(new decimal[] { 10, 31 }, Amounts("EPF_ADMIN"));
        Assert.Equal(new decimal[] { 10, 31 }, Amounts("EPF_EDLI"));
        Assert.Equal(new decimal[] { 0, 1000 }, Amounts("TEL_ALLOW"));
        Assert.Equal(50000m, Amounts("INITIAL_CTC").Sum());
        var report = BuildFinalBillingReport(parts.ToList(), [], [], true, [],
            [Rule(1, "Component Category", "Earning"), Rule(2, "Statutory Type", "PF Employer"),
             Rule(3, "Payroll Component", "EPF_ADMIN"), Rule(4, "Payroll Component", "EPF_EDLI")], regional: true);
        Assert.Equal(12082m * 1.18m, report.Rows.Sum(r => (decimal)r["Invoice"]!));
        // An invoice projection must not silently resolve the employee's payslip reference.
        Assert.Throws<Payroll.API.Services.PayrollLocationPayslipProjection.MonthlyReferenceRequired>(() =>
            Payroll.API.Services.PayrollLocationPayslipProjection.Build(new PayRunEmployee { DetailsJson = details }, null));
    }

    [Fact]
    public void Regional_pf_split_respects_saved_reference_and_blocks_unrelated_monthly_pay_or_wrong_days()
    {
        var sites = new Dictionary<int, string> { [10] = "HQ", [20] = "Field" };
        var parts = AllocateRegionalPayroll(Employee, MonthlyPfSplit(reference: true), sites);
        Assert.Equal(1000m, parts.Single(p => p.WorkLocationId == 10).SiteLines!.Single(l => l.ComponentCode == "CUSTOM_ER").Amount);
        foreach (var details in new[] { MonthlyPfSplit(earning: "ARREARS"), MonthlyPfSplit(firstDays: 14) })
            Assert.NotNull(Assert.Single(AllocateRegionalPayroll(Employee, details, sites)).BillingIssue);
    }

    private static string MonthlyPfSplit(bool reference = false, string earning = "TEL_ALLOW", int firstDays = 15)
    {
        object Part(int id, int days, int earned) => new { PartKey = $"site-{id}", AssignmentId = $"a-{id}",
            WorkLocationId = id, PayrollDays = 31, PresentDays = days, PayableDays = days,
            Scope = earned == 0 ? "Monthly" : "SourceFormulaPerPart", Earned = earned, Monthly = earned };
        object Monthly(string code, string category, int amount, string statutoryType = "None") =>
            new { Id = code, Category = category, StatutoryType = statutoryType, amount, monthlyAmount = amount,
                ProRata = false, locationParts = new[] { Part(20, 15, 0), Part(10, 16, 0) } };
        var lines = new List<object>
        {
            new { Id = "MONTHLY_SPLIT", Category = "Summary", monthlySplit = new[] {
                new MonthlySplitInput(10, 16), new MonthlySplitInput(20, firstDays) } },
            new { Id = "BASIC", Category = "Earning", amount = 10000,
                locationParts = new[] { Part(20, 15, 7500), Part(10, 16, 2500) } },
            Monthly(earning, "Earning", 1000), Monthly("INITIAL_CTC", "Correction", 50000),
            Monthly("CUSTOM_PF", "Deduction", 1000, "PF Employee"),
            Monthly("CUSTOM_ER", "Benefit", 1000, "PF Employer"),
            Monthly("EPF_ADMIN", "Benefit", 41), Monthly("EPF_EDLI", "Benefit", 41)
        };
        if (reference) lines.Add(new { Id = "LOCATION_REFERENCE", Category = "Summary", referenceAssignmentId = "a-10" });
        return JsonSerializer.Serialize(lines);
    }

    [Fact]
    public void Regional_report_flags_days_only_split_without_creating_an_invoice_amount()
    {
        var employees = AllocateRegionalPayroll(Employee, """
            [{"Id":"MONTHLY_SPLIT","Category":"Summary","monthlySplit":{"payrollDays":31,
              "rows":[{"workLocationId":10,"payableDays":10},{"workLocationId":20,"payableDays":21}]}}]
            """, new Dictionary<int, string> { [10] = "HQ", [20] = "Field" }).ToList();
        Assert.Equal(new[] { 10, 20 }, Assert.Single(employees).SplitSiteIds);
        var report = BuildFinalBillingReport(employees, new() { [11] = [Line(11, "BASIC", "Basic", 11000)] }, [], true, [],
            [Rule(1, "Payroll Component", "BASIC")], regional: true);
        Assert.Contains("component amounts are missing", Assert.Single(report.BillingIssues!));
        Assert.Null(Assert.Single(report.Rows)["Invoice"]);
    }

    [Fact]
    public void Basic_only_commission_uses_saved_components_and_excludes_summary_lines()
    {
        var actual = Run([Employee], [
            Line(11, "BASIC", "Basic", 10000), Line(11, "HRA", "Housing", 1000),
            Line(11, "NET_PAY", "Net Pay", 10000) with { Category = "Summary" }
        ], rules: [Rule(1, "Payroll Component", "BASIC", commissionBase: true),
            Rule(2, "Payroll Component", "HRA"), Rule(3, "Commission", "", "Billable Salary", "Percent", 5)]);
        Assert.DoesNotContain("Net Pay", actual.Columns);
        Assert.Equal(500m, actual.Row["Service Charge"]);
        Assert.Equal(2070m, actual.Row["GST"]);
        Assert.Equal(13570m, actual.Row["Invoice"]);
    }

    [Fact]
    public void Basic_pay_fee_uses_earned_basic_even_when_the_invoice_recovers_all_earnings()
    {
        var earnings = Rule(1, "Component Category", "Earning", commissionBase: true);
        var fee = Rule(2, "Commission", "Service Charge", "Basic Pay", "Percent", 5);
        var lines = new List<BillingComponentLine> { Line(11, "basic", "Basic salary", 7500), Line(11, "HRA", "Housing", 3500) };
        var actual = Run([Employee], lines, rules: [earnings, fee]);
        Assert.Equal(375m, actual.Row["Service Charge"]);
        Assert.Equal(2047.50m, actual.Row["GST"]);
        Assert.Equal(13422.50m, actual.Row["Invoice"]);

        var taxExemptFee = Run([Employee], lines, rules: [earnings, fee with { TaxApplicable = false }]);
        Assert.Equal(1980m, taxExemptFee.Row["GST"]);
        var priorRule = Run([Employee], lines, rules: [earnings, fee with { BaseType = "Billable Salary" }]);
        Assert.Equal(550m, priorRule.Row["Service Charge"]);
    }

    [Fact]
    public void Component_fee_uses_the_saved_amount_for_its_code_across_payrolls()
    {
        var earnings = Rule(1, "Component Category", "Earning", commissionBase: true);
        var fee = Rule(2, "Commission", "WAGES", "Salary Component", "Percent", 1.48m);
        var extra = Employee with { PayRunId = 2, PayRunEmployeeId = 12 };
        var lines = new List<BillingComponentLine>
        {
            Line(11, "wages", "Regular pay", 15000m), Line(12, "WAGES", "Wages", 414m),
            Line(11, "ALLOW", "Wages", 1000m), Line(11, "WAGES", "Subtotal", 15414m) with { Category = "Summary" }
        };
        var actual = Run([Employee, extra], lines, rules: [earnings, fee]);
        Assert.Equal(228.13m, actual.Row["Service Charge"]);
        Assert.Equal(2995.58m, actual.Row["GST"]);
        Assert.Equal(19637.71m, actual.Row["Invoice"]);

        var absent = Run([Employee], lines, rules: [earnings, fee with { MatchValue = "MISSING" }]);
        Assert.Equal(0m, absent.Row["Service Charge"]);
    }

    [Fact]
    public void Monthly_ctc_fee_uses_the_regular_payroll_ctc_once_across_payrolls()
    {
        var regular = Employee with { PayableDays = 13 };
        var extra = Employee with { PayRunId = 2, PayRunEmployeeId = 12, RunType = "Off Cycle", MonthlyCtc = 20000 };
        var actual = Run([regular, extra], [Line(11, "BASIC", "Basic", 8000), Line(12, "BONUS", "Bonus", 100)],
            rules: [Rule(1, "Component Category", "Earning"), Rule(2, "Commission", "Service Charge", "Monthly CTC", "Percent", 2)]);
        Assert.Equal(14000m, actual.Row["Monthly CTC"]);
        Assert.Equal(280m, actual.Row["Service Charge"]);
        Assert.Equal(1508.40m, actual.Row["GST"]);
        Assert.Equal(9888.40m, actual.Row["Invoice"]);
    }

    [Fact]
    public void Monthly_ctc_fee_distinguishes_zero_from_missing_ctc()
    {
        var fee = Rule(1, "Commission", "Service Charge", "Monthly CTC", "Percent", 2);
        Assert.Equal(0m, Run([Employee with { MonthlyCtc = 0 }], [], rules: [fee]).Row["Service Charge"]);
        var error = Assert.Throws<InvalidOperationException>(() => Run([Employee with { MonthlyCtc = null }], [], rules: [fee]));
        Assert.Contains("Monthly CTC is unavailable for TEST001", error.Message);
    }

    [Fact]
    public void Custom_invoice_adds_the_selected_payroll_components_and_displayed_fee_and_gst()
    {
        var lines = new List<BillingComponentLine>
        {
            Line(11, "basic", "Basic", 15414m), Line(11, "EPF_ER", "Employer PF", 2003.82m),
            Line(11, "ESIC_ER", "Employer ESIC", 500.96m),
            Line(11, "BASIC", "Basic subtotal", 15414m) with { Category = "Summary" }
        };
        var rules = new List<AdvancedBillingRuleRow>
        {
            Rule(1, "Component Category", "Earning"),
            Rule(2, "Commission", "BASIC", "Salary Component", "Percent", 1.48m)
        };
        var standard = Run([Employee], lines, rules: rules).Row;
        const string formula = """["component:BASIC","service-charge","gst"]""";
        var custom = Run([Employee], lines, rules: rules.Select(rule => rule with { InvoiceItemsJson = formula }).ToList()).Row;
        Assert.Equal(228.13m, custom["Service Charge"]);
        Assert.Equal(standard["Service Charge"], custom["Service Charge"]);
        Assert.Equal(standard["GST"], custom["GST"]);
        var gst = Assert.IsType<decimal>(standard["GST"]);
        Assert.Equal(15414m + 228.13m + gst, custom["Invoice"]);
        Assert.Equal(15414m + 2003.82m + 500.96m + 228.13m + gst, standard["Invoice"]);
    }

    [Fact]
    public void Reason_deduction_reduces_billable_salary_and_tax_once_across_runs()
    {
        var regular = Employee with
        {
            ReasonDeductions = new Dictionary<string, decimal> { ["TRANSPORTATION_DEDUCTION"] = 350m, ["DIWALI_ADVANCE_RECOVERY"] = 900m }
        };
        var offCycle = Employee with
        {
            PayRunId = 2, PayRunEmployeeId = 12, RunType = "Off Cycle",
            ReasonDeductions = new Dictionary<string, decimal> { ["TRANSPORTATION_DEDUCTION"] = 150m }
        };
        var lines = new List<BillingComponentLine> { Line(11, "BASIC", "Basic", 10000m) };
        var rules = new List<AdvancedBillingRuleRow>
        {
            Rule(1, "Payroll Component", "BASIC", commissionBase: true),
            Rule(2, "Deduction by Reason", "Transportation Deduction", commissionBase: true),
            Rule(3, "Commission", "", "Billable Salary", "Percent", 3.85m)
        };
        var row = Run([regular, offCycle], lines, rules: rules).Row;
        Assert.Equal(365.75m, row["Service Charge"]);
        Assert.Equal(1775.84m, row["GST"]);
        Assert.Equal(11641.59m, row["Invoice"]);
        const string invoiceItems = """["component:BASIC","service-charge","gst"]""";
        var custom = Run([regular, offCycle], lines, rules: rules.Select(rule => rule with { InvoiceItemsJson = invoiceItems }).ToList()).Row;
        Assert.Equal(row["Invoice"], custom["Invoice"]);
    }

    [Theory]
    [InlineData("2026-11-30")]
    [InlineData("2026-12-03")]
    public void Invoice_date_can_follow_the_selected_payroll_month(string invoiceDate)
    {
        ValidateInvoiceIssueDate("2026-11", invoiceDate);
        Assert.Throws<ArgumentException>(() => ValidateInvoiceIssueDate("2026-11", "2026-10-31"));
    }

    [Fact]
    public void Site_invoice_uses_its_own_formula_even_with_no_active_cost_lines()
    {
        var global = Rule(1, "Component Category", "Earning");
        var site = global with { HeaderId = 2, WorkLocationId = 10, LineId = 0, InvoiceItemsJson = """["component:BASIC","component:ABSENT"]""" };
        var lines = new List<BillingComponentLine> { Line(11, "BASIC", "Basic", 7500m), Line(11, "HRA", "Basic", 3500m) };
        var custom = Run([Employee], lines, rules: [global, site]).Row;
        Assert.Equal(7500m, custom["Invoice"]);
        Assert.Equal(0m, custom["GST"]);
        Assert.Equal(0m, custom["Service Charge"]);
        var otherSite = Run([Employee with { WorkLocationId = 20 }], lines, rules: [global, site]).Row;
        Assert.Equal(12980m, otherSite["Invoice"]);
    }

    [Fact]
    public void Multiple_runs_for_one_employee_charge_fixed_fee_once_and_keep_one_ctc()
    {
        var offCycle = Employee with { PayRunId = 2, RunType = "Off Cycle", PayRunEmployeeId = 12, GrossPay = 0, OneTimeEarnings = 100, OneTimeDeductions = 25, StatutoryDeductions = 0, NetPay = 75, MonthlyCtc = 15000, PresentDays = 0, PayableDays = 0, TotalDays = 31 };
        var config = new BillingConfigRow(1, 1, null, "Service Charge", "Fixed", 118, true, 18, new(2020,1,1), null);
        var actual = Run([Employee with { Department = "Sales", PresentDays = 21.5m, PayableDays = 25.5m, TotalDays = 30 }, offCycle],
            [Line(11, "BASIC", "Basic", 11000), Line(12, "BONUS", "Bonus", 100)], [config]);
        Assert.Equal(new[] { "Work Location", "Total Days", "Payable Days", "Basic" }, actual.Columns.Skip(2).Take(4));
        Assert.Equal(30L, actual.Row["Total Days"]);
        Assert.Equal(25.5m, actual.Row["Payable Days"]);
        Assert.Equal(11100m, actual.Row["Gross"]);
        Assert.Equal("Sales", actual.Row["Department"]);
        Assert.Equal(21.5m, actual.Row["Present Days"]);
        Assert.Equal(4.5m, actual.Row["LOP Days"]);
        Assert.Equal(1025m, actual.Row["Total Deductions"]);
        Assert.Equal(10075m, actual.Row["Net Salary"]);
        Assert.Equal(14000m, actual.Row["Monthly CTC"]);
        Assert.Equal(100m, actual.Row["Service Charge"]);
        Assert.Equal(18m, actual.Row["GST"]);
        Assert.Equal(118m, actual.Row["Invoice"]);
    }

    [Fact]
    public void Genuine_zeroes_survive_but_unpriced_sites_and_missing_configuration_are_blank()
    {
        var fee = new BillingConfigRow(1, 1, null, "Service Charge", "Fixed", 0, false, 18, new(2020,1,1), null);
        Assert.Equal(0m, Run([Employee], [], [fee]).Row["Invoice"]);
        Assert.Null(Run([Employee], []).Row["Invoice"]);
        Assert.Null(Run([Employee], [], [fee], enabled: false).Row["Invoice"]);
        var split = Employee with { WorkLocationId = 0, SplitSiteIds = [10, 20], WorkLocationName = "A, B" };
        Assert.Null(Run([split], [], [fee, fee with { WorkLocationId = 10, Value = 500 }]).Row["Invoice"]);
        Assert.Equal(0m, Run([split], [], [fee]).Row["Invoice"]);
    }

    [Fact]
    public void Component_names_cannot_overwrite_each_other_or_the_report_totals()
    {
        var actual = Run([Employee with { PayableDays = 0 }], [Line(11, "A", "Rate", 50), Line(11, "B", "Rate", 75),
            Line(11, "C", "Gross", 100), Line(11, "D", "Payable Days", 5)]);
        Assert.Equal(0m, actual.Row["Payable Days"]);
        Assert.Equal(5m, actual.Row["Payable Days (D)"]);
        Assert.Equal(50m, actual.Row["Rate (A)"]);
        Assert.Equal(75m, actual.Row["Rate (B)"]);
        Assert.Equal(100m, actual.Row["Gross (C)"]);
        Assert.Equal(11000m, actual.Row["Gross"]);
    }

    [Fact]
    public void Identifiers_keep_leading_zeroes_and_do_not_replace_a_numeric_esic_component()
    {
        var employee = Employee with { Identifiers = new(1, "00123000000000000001", "BANK0000001", "000000000012", "0000000012", "Example Bank") };
        var actual = Run([employee], [Line(11, "ESI_EE", "ESIC", 115.60m)]);
        Assert.Equal(new[] { "Account No.", "IFSC", "UAN", "ESIC" }, actual.Columns.TakeLast(4));
        Assert.Equal("00123000000000000001", actual.Row["Account No."]);
        Assert.Equal("BANK0000001", actual.Row["IFSC"]);
        Assert.Equal("000000000012", actual.Row["UAN"]);
        Assert.Equal("0000000012", actual.Row["ESIC"]);
        Assert.Equal("Example Bank", actual.Row["Bank Name"]);
        Assert.Equal(115.60m, actual.Row["ESIC (ESI_EE)"]);

        var missing = Run([Employee], []).Row;
        Assert.Null(missing["Account No."]);
        Assert.Null(missing["ESIC"]);
    }

    [Fact]
    public void Optional_fields_are_separate_and_preserve_same_named_salary_components()
    {
        var empty = BuildFinalBillingReport([], [], [], false, [], []);
        Assert.Equal(new[] { "Department", "Present Days", "LOP Days", "Total Deductions", "Bank Name" }, empty.OptionalColumns);
        Assert.Empty(empty.Columns.Intersect(empty.OptionalColumns!));
        var actual = Run([Employee with { PresentDays = null, PayableDays = 32 }], [Line(11, "DEP", "Department", 15)]);
        Assert.Contains("Department (DEP)", actual.Columns);
        Assert.Equal(15m, actual.Row["Department (DEP)"]);
        Assert.Null(actual.Row["Present Days"]);
        Assert.Equal(0m, actual.Row["LOP Days"]);

        var adjustmentOnly = Run([Employee with { RunType = "Off Cycle", PresentDays = 0, PayableDays = 0 }], []);
        Assert.Null(adjustmentOnly.Row["Present Days"]);
        Assert.Null(adjustmentOnly.Row["LOP Days"]);
    }
}
