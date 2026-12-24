using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class PayrollLocationPayslipProjectionTests
{
    private static PayrollLocationComponentPart Part(string key,decimal earned,string scope="SourceFormulaPerPart")=>new(key,key,key=="A"?10:20,"T",30,key=="A"?17:13,key=="A"?17:13,scope,"",30000,earned);
    private static object Line(string code,string category,decimal amount,params PayrollLocationComponentPart[] parts)=>new{Id=code,Name=code,Category=category,monthlyAmount=30000,amount,locationParts=parts};
    private static PayRunEmployee Employee(params object[] lines)=>new(){EmployeeId=1,GrossPay=30000,StatutoryDeductions=3600,NetPay=26400,DetailsJson=JsonSerializer.Serialize(lines)};
    [Fact] public void Separate_slips_keep_actual_part_earnings_deductions_and_days_and_reconcile_once()
    {
        var employee=Employee(Line("BASIC","Earning",30000,Part("A",17000),Part("B",13000)),Line("PF","Deduction",3600,Part("A",2040),Part("B",1560)),
            Line("ER","Benefit",3900,Part("A",2210),Part("B",1690)));
        var before=JsonSerializer.Serialize(employee);var result=PayrollLocationPayslipProjection.Build(employee,"B");
        Assert.Equal(2,result.Count);Assert.Equal(17,result[0].PresentDays);Assert.Equal(14960,result[0].Net);Assert.Equal(11440,result[1].Net);
        Assert.Equal(employee.NetPay,result.Sum(r=>r.Net));Assert.Equal(before,JsonSerializer.Serialize(employee));
    }
    [Fact] public void Monthly_deduction_is_placed_once_on_the_explicit_reference_location()
    {
        var employee=Employee(Line("BASIC","Earning",30000,Part("A",17000),Part("B",13000)),Line("PF","Deduction",3600,Part("A",0,"Monthly"),Part("B",0,"Monthly")));
        var result=PayrollLocationPayslipProjection.Build(employee,"B");Assert.Equal(0,result[0].Deductions);Assert.Equal(3600,result[1].Deductions);
        Assert.Throws<PayrollLocationPayslipProjection.MonthlyReferenceRequired>(()=>PayrollLocationPayslipProjection.Build(employee,null));
    }
    [Fact] public void Personal_monthly_amount_is_not_repeated_for_both_locations()
    {
        var employee=Employee(Line("BASIC","Earning",30000,Part("A",17000),Part("B",13000)),new{Id="PF",Name="PF",Category="Deduction",monthlyAmount=3600,amount=3600});
        Assert.Equal(3600,PayrollLocationPayslipProjection.Build(employee,"A").Sum(r=>r.Deductions));
    }
    [Fact] public void Invalid_saved_breakup_is_not_balanced_to_the_employee_net()
    {
        var employee=Employee(Line("BASIC","Earning",30000,Part("A",17001),Part("B",13000)));
        Assert.Throws<InvalidOperationException>(()=>PayrollLocationPayslipProjection.Build(employee,"A"));
    }
    [Fact]
    public void Empty_monthly_placeholder_needs_no_location_but_a_nonzero_monthly_base_does()
    {
        var earnings = Line("BASIC", "Earning", 30000, Part("A",17000), Part("B",13000));
        var deduction = Line("PF", "Deduction", 3600, Part("A",2040), Part("B",1560));
        var empty = new { Id = "ZERO", Category = "Deduction", amount = 0, monthlyAmount = 0 };
        var slips = PayrollLocationPayslipProjection.Build(Employee(earnings, deduction, empty), null);
        Assert.Equal(26400m, slips.Sum(s => s.Net));
        var baseOnly = new { Id = "BASE", Category = "Benefit", amount = 0, monthlyAmount = 10 };
        Assert.Throws<PayrollLocationPayslipProjection.MonthlyReferenceRequired>(
            () => PayrollLocationPayslipProjection.Build(Employee(earnings, deduction, baseOnly), null));
    }

    [Fact]
    public void Missing_reference_is_isolated_in_review_but_never_silently_excluded_from_a_batch()
    {
        var split = Employee(Line("BASIC","Earning",30000,Part("A",17000),Part("B",13000)),Line("PF","Deduction",3600));
        var rows = new EssMssRepository.EssPayslipRow[] {
            new() { EmployeeId = 1, EmployeeCode = "S1", WorkLocationId = 30, DetailsJson = split.DetailsJson,
                GrossPay = 30000, StatutoryDeductions = 3600, NetPay = 26400 },
            new() { EmployeeId = 2, EmployeeCode = "S2", WorkLocationId = 30, DetailsJson = "[]", NetPay = 12000 }
        };
        var sites = new Dictionary<int, string> { [10] = "West", [20] = "East", [30] = "Central" };
        var assignments = Array.Empty<int>().ToLookup(id => id, _ => (string?)null);
        var issues = new List<PayrollLocationPayslipIssue>();
        var ready = EssMssRepository.ProjectLocationPayslips(rows, sites, assignments, 0, reviewIssues: issues);
        Assert.Equal("S2", Assert.Single(ready).Summary.EmployeeCode);
        var issue = Assert.Single(issues);
        Assert.Equal("S1", issue.EmployeeCode);
        Assert.Equal(new[] { "West", "East" }, issue.Locations.Select(site => site.WorkLocationName));
        foreach (var location in new[] { 0, 10, 20 })
            Assert.Throws<PayrollLocationPayslipProjection.MonthlyReferenceRequired>(
                () => EssMssRepository.ProjectLocationPayslips(rows, sites, assignments, location));
        Assert.Equal(12000m, Assert.Single(EssMssRepository.ProjectLocationPayslips(rows, sites, assignments, 30)).Summary.NetPay);
        var reviewed = new[] { 1 }.ToLookup(id => id, _ => (string?)"B");
        var all = EssMssRepository.ProjectLocationPayslips(rows, sites, reviewed, 0);
        Assert.Equal(3, all.Count);
        Assert.Equal(38400m, all.Sum(part => part.Summary.NetPay));
    }

    [Fact]
    public void Draft_review_offers_only_active_saved_sites_and_keeps_master_and_reference_distinct()
    {
        var source = Employee(Line("BASE", "Earning", 30000, Part("A",17000), Part("B",13000)), Line("PF", "Deduction", 3600));
        var row = new EssMssRepository.EssPayslipRow { PayRunEmployeeId = 15, EmployeeId = 1, EmployeeCode = "S1",
            WorkLocationId = 30, WorkLocation = "Central", DetailsJson = source.DetailsJson,
            GrossPay = 30000, StatutoryDeductions = 3600, NetPay = 26400, RunStatus = "Draft" };
        var issues = new List<PayrollLocationPayslipIssue>();
        EssMssRepository.ProjectLocationPayslips([row], new Dictionary<int,string> { [10] = "West", [20] = "East", [30] = "Central" },
            Array.Empty<int>().ToLookup(id => id, _ => (string?)null), 0, reviewIssues: issues, activeLocations: new HashSet<int> { 20, 30 });
        var review = Assert.Single(issues);
        Assert.Equal(30, review.MasterLocationId);
        Assert.Equal("Central", review.MasterLocationName);
        Assert.Equal(20, Assert.Single(review.Locations, site => site.Selectable).WorkLocationId);
        Assert.NotNull(review.Version);
        var choice = new PayslipLocationChoice(1, 20, review.Version!);
        source.Id = 15;
        var prior = source.DetailsJson;
        var next = PayrollLocationPayslipProjection.ApplyReference(source, 30, choice, null);
        Assert.Equal(prior, source.DetailsJson);
        Assert.Throws<InvalidOperationException>(() => PayrollLocationPayslipProjection.ApplyReference(source, 10, choice, null));
        Assert.Throws<InvalidOperationException>(() => PayrollLocationPayslipProjection.ApplyReference(source, 30, choice with { WorkLocationId = 30 }, null));
        Assert.Throws<InvalidOperationException>(() => PayrollLocationPayslipProjection.ApplyReference(source, 30, choice, "A"));
        source.DetailsJson = next;
        var slips = PayrollLocationPayslipProjection.Build(source, null);
        Assert.Equal(3600, slips.Single(part => part.WorkLocationId == 20).Deductions);
        Assert.Equal(0, slips.Single(part => part.WorkLocationId == 10).Deductions);
        Assert.Equal(26400, slips.Sum(part => part.Net));
        Assert.Throws<InvalidOperationException>(() => PayrollLocationPayslipProjection.ApplyReference(source, 30, choice, null));
        Assert.Throws<InvalidOperationException>(() => PayrollLocationPayslipProjection.ApplyReference(source, 30,
            choice with { Version = PayrollLocationPayslipProjection.ReviewVersion(15, 30, next) }, null));
    }

    [Fact]
    public void A_reference_cannot_choose_between_two_different_parts_at_the_same_location_or_hide_a_bad_total()
    {
        var first = Part("A", 17000);
        var second = Part("B", 13000);
        var row = Employee(Line("BASE", "Earning", 30000, first, second with { WorkLocationId = 10 }), Line("PF", "Deduction", 3600));
        var error = Assert.Throws<PayrollLocationPayslipProjection.MonthlyReferenceRequired>(() => PayrollLocationPayslipProjection.Build(row, null));
        Assert.Empty(error.Options);
        row = Employee(Line("BASE", "Earning", 30000, first, second), Line("PF", "Deduction", 3600));
        row.NetPay = 25000;
        var choice = new PayslipLocationChoice(1, 20, PayrollLocationPayslipProjection.ReviewVersion(row.Id, 10, row.DetailsJson));
        Assert.Throws<InvalidOperationException>(() => PayrollLocationPayslipProjection.ApplyReference(row, 10, choice, null));
    }

    [Fact]
    public void Location_save_requires_confirmed_unique_choices_and_a_matching_regular_draft()
    {
        var run = new PayRun { Id=7, ClientId=5, Status="Draft", RunType="Regular", PayPeriod="2030-01" };
        var choice = new PayslipLocationChoice(1, 20, new string('F',64));
        var request = new SavePayslipLocationsRequest(5, "2030-01", true, [choice]);
        PayRunRepository.ValidatePayslipLocations(run, 7, request);
        foreach (var invalid in new[] { request with { Confirmed=false }, request with { ClientId=8 },
            request with { Rows=[] }, request with { Rows=[choice, choice] }, request with { PayPeriod="2030-02" } })
            Assert.Throws<InvalidOperationException>(() => PayRunRepository.ValidatePayslipLocations(run, 7, invalid));
        foreach (var status in new[] { "Pending Approval", "Paid", "Approved", "Processing" })
        {
            run.Status = status;
            Assert.Throws<InvalidOperationException>(() => PayRunRepository.ValidatePayslipLocations(run, 7, request));
        }
    }

    [Fact] public void Ordinary_saved_result_keeps_the_existing_consolidated_document_path()
    {
        var employee=Employee(new{Id="BASIC",Name="BASIC",Category="Earning",amount=30000});
        Assert.Empty(PayrollLocationPayslipProjection.Build(employee,null));
    }
}
