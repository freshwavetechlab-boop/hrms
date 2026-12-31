using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class HardshipPayrollTests
{
    private static LocationSalaryRulesDocument Rules() => new()
    {
        ClientId=42, Locations=[new(){WorkLocationId=1,HardshipCategory="Plains"},new(){WorkLocationId=2,HardshipCategory="Remote hills"}],
        HardshipRates=[new("Plains",new(2026,1,1),10),new("Remote hills",new(2026,1,1),20)]
    };

    private static PayrollReviewComponent Line(string id,string code,string category,string formula,bool prorate=false) =>
        new(id,code,category,category=="Correction"?"Correction":category=="Benefit"?"Employer Contribution":"Regular Earning","None",
            category=="Correction"?"Fixed Amount":"Formula",formula,formula,"",prorate,true,true,10,"Fixed Pay");

    private static PayrollSimulationRequest Request(LocationSalaryRulesDocument rules)
    {
        List<PayrollReviewComponent> components=[
            Line("1","INITIAL_CTC","Correction","0"),Line("2","HARDSHIP_RATE","Correction","0"),
            Line("3","HARDSHIP_ALLOWANCE","Earning","ROUND(INITIAL_CTC * HARDSHIP_RATE%,0)",true),
            Line("4","BASIC","Earning","ROUND((MONTHLY_CTC-HARDSHIP_ALLOWANCE)*45%,0)",true),
            Line("5","EPF_ER","Benefit","ROUND(BASIC*12%,0)",true)];
        return new() {Mode="Template",ClientId=42,TemplateId="Main",PayPeriod="2026-09",PayrollDays=30,PresentDays=30,PayableDays=30,
            AnnualCtc=720000,AmountOverrides=new(){["1"]=30000,["2"]=7},
            WorkLocationId=1,Hardship=HardshipPayrollContext.ForTemplate(rules,"2026-09",1),
            Snapshot=new("Template",42,"",0,components,components.Select(c=>new PayrollReviewLine(c.Id)).ToList())};
    }

    [Fact]
    public void ChangingTheMasterCategoryFromRatesUsesTheNewSiteRateWithoutRewritingAnEarlierResult()
    {
        var rules = Rules();
        var before = PayRunRepository.SimulateTemplate(Request(rules), interactive: true);
        WorkLocationSalaryCategory.ApplyHardshipRates(rules, new(0, new(2026, 1, 1),
            new() { ["Remote hills"] = 20 }, LocationChanges: new([1], [])), new HashSet<int> { 1, 2 });
        var after = PayRunRepository.SimulateTemplate(Request(rules), interactive: true);
        Assert.True(before.Complete && after.Complete);
        Assert.Equal(3000, Assert.Single(before.Lines, line => line.Code == "HARDSHIP_ALLOWANCE").Earned);
        Assert.Equal(6000, Assert.Single(after.Lines, line => line.Code == "HARDSHIP_ALLOWANCE").Earned);
    }

    [Fact]
    public void DatedSiteRuleUsesEntryCtcAndProratesHalfDaysOnce()
    {
        var request=Request(Rules());
        request.PayableDays=12.5m;
        var result=PayRunRepository.SimulateTemplate(request,interactive:true);
        Assert.True(result.Complete,string.Join(" | ",result.Issues.Select(i=>i.Message)));
        var allowance=Assert.Single(result.Lines,l=>l.Code=="HARDSHIP_ALLOWANCE");
        Assert.Equal(3000,allowance.Monthly);
        Assert.Equal(1250,allowance.Earned);
        Assert.Equal(10,Assert.Single(result.Lines,l=>l.Code=="HARDSHIP_RATE").Monthly);
    }

    [Fact]
    public void UnconfiguredSiteRetainsSavedInput()
    {
        var request=Request(Rules());
        request.Hardship=HardshipPayrollContext.ForTemplate(Rules(),"2026-09",99);
        var result=PayRunRepository.SimulateTemplate(request,interactive:true);
        Assert.True(result.Complete,string.Join(" | ",result.Issues.Select(i=>i.Message)));
        Assert.Equal(2100,Assert.Single(result.Lines,l=>l.Code=="HARDSHIP_ALLOWANCE").Earned);
    }

    [Fact]
    public void MidCycleChangeUsesActualDaysOrSpecifiesWhenAnEstimateIsNeeded()
    {
        var rules=Rules();
        rules.HardshipRates.Add(new("Plains",new(2026,9,16),20));
        var context=HardshipPayrollContext.ForTemplate(rules,"2026-09",1)!;
        Assert.Equal(15,context.ForLocation(null,30)!.Weighted(rate=>rate??0));
        Assert.Throws<InvalidOperationException>(()=>context.ForLocation(null,20));
        Assert.True(context.ForLocation(null,20,estimate:true)!.Estimated);
        var recorded=Enumerable.Range(1,30).ToDictionary(day=>new DateTime(2026,9,day),day=> day<=10 || day>15 && day<=25 ? 1m : 0m);
        var actual=context.WithRecordedDays(recorded).ForLocation(null,20)!;
        Assert.False(actual.Estimated);
        Assert.Equal(15,actual.Weighted(rate=>rate??0));
    }

    [Fact]
    public void CustomAllowanceAndBaseCodesWorkWithTheRateCorrection()
    {
        var request=Request(Rules());
        var components=request.Snapshot!.Components.Select(c=>c with {
            Code=c.Code.Replace("INITIAL_CTC","ENTRY_PAY").Replace("HARDSHIP_ALLOWANCE","REMOTE_PAY"),
            Formula=c.Formula.Replace("INITIAL_CTC","ENTRY_PAY").Replace("HARDSHIP_ALLOWANCE","REMOTE_PAY"),
            Value=c.Value.Replace("INITIAL_CTC","ENTRY_PAY").Replace("HARDSHIP_ALLOWANCE","REMOTE_PAY")
        }).ToList();
        request.Snapshot=request.Snapshot with { Components=components };
        var result=PayRunRepository.SimulateTemplate(request,interactive:true);
        Assert.True(result.Complete,string.Join(" | ",result.Issues.Select(i=>i.Message)));
        Assert.Equal(3000,Assert.Single(result.Lines,l=>l.Code=="REMOTE_PAY").Earned);
    }

    [Fact]
    public void EmployeePreviewUsesSavedDailyPostingWhenTotalsMatch()
    {
        var days=Enumerable.Range(1,30).Select(day=>new DateTime(2026,9,day)).ToArray();
        var siteDays=new Dictionary<int,Dictionary<DateTime,decimal>>
        {
            [1]=days.Take(5).ToDictionary(day=>day,_=>1m),
            [2]=days.Skip(15).Take(10).ToDictionary(day=>day,_=>1m)
        };
        var context=new HardshipPayrollContext(Rules(),days[0],days[^1],1,siteDays,"E1");
        var split=context.ForLocation(null,15)!;
        Assert.False(split.Estimated);
        Assert.Equal(5000,split.Weighted(rate=>300*(rate??0)));
        Assert.Equal(20, Assert.Single(context.ForLocation(2, 10)!.Bands).Rate);
        Assert.Equal(10, Assert.Single(context.ForLocation(null, 30, projection: true)!.Bands).Rate);
    }

    [Fact]
    public void OnlyAnExplicitMonthlySplitCombinesSitesAndTheNextMonthUsesOneLocation()
    {
        var rules = Rules();
        rules.HardshipRates.Add(new("Plains", new(2026, 10, 1), 15));
        var locations = rules.Locations.ToDictionary(row => row.WorkLocationId,
            row => new WorkLocation { Id = row.WorkLocationId, ClientId = 42, Name = "Site", State = "Delhi" });
        PayrollSimulationRequest Month(DateTime start)
        {
            var request = Request(rules);
            request.PayPeriod = start.ToString("yyyy-MM");
            request.PayrollDays = 31;
            request.PresentDays = request.PayableDays = 31;
            request.AmountOverrides["1"] = 54000;
            request.Hardship = new(rules, start, start.AddDays(30), 1, new Dictionary<int, Dictionary<DateTime, decimal>>(), "E1");
            return request;
        }

        var december = Month(new(2026, 12, 1));
        december.LocationInputs = [new(1, 21, 21), new(2, 10, 10)];
        var split = PayRunRepository.SimulateManagedTemplate(december, rules, locations, splitSetupJson: "{}");
        Assert.True(split.Complete, string.Join(" | ", split.Issues.Select(i => i.Message)));
        Assert.Equal(2, split.MonthlySplit!.Count);
        Assert.Equal(8970.97m, Assert.Single(split.Lines, l => l.Code == "HARDSHIP_ALLOWANCE").Earned);
        foreach (var month in new[] { new DateTime(2026, 12, 1), new DateTime(2027, 1, 1) })
        {
            var request = Month(month);
            var result = PayRunRepository.SimulateTemplate(request, interactive: true);
            Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
            Assert.Null(result.MonthlySplit);
            Assert.Equal(15, Assert.Single(result.Lines, l => l.Code == "HARDSHIP_RATE").Monthly);
            Assert.Equal(8100, Assert.Single(result.Lines, l => l.Code == "HARDSHIP_ALLOWANCE").Earned);
        }
    }

    [Fact]
    public void MultiplePostingSitesUseTheirOwnRateAndCombinedEarningsForMonthlyBenefits()
    {
        var rules=Rules();
        var request=Request(rules);
        request.LocationInputs=[new(1,15,15),new(2,15,15)];
        var locations=rules.Locations.ToDictionary(row=>row.WorkLocationId,row=>new WorkLocation{Id=row.WorkLocationId,ClientId=42,Name="Site"});
        var result=PayRunRepository.SimulateManagedTemplate(request,rules,locations);
        Assert.True(result.Complete,string.Join(" | ",result.Issues.Select(i=>i.Message)));
        Assert.Equal(4500,Assert.Single(result.Lines,l=>l.Code=="HARDSHIP_ALLOWANCE").Earned);
        Assert.Equal(24975,Assert.Single(result.Lines,l=>l.Code=="BASIC").Earned);
        Assert.Equal(2997,Assert.Single(result.Lines,l=>l.Code=="EPF_ER").Earned);
        Assert.Equal(15,Assert.Single(result.Lines,l=>l.Code=="HARDSHIP_RATE").Monthly);
        Assert.Null(result.MonthlySplit);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void MonthlyLocationSplitUsesSiteRatesAndReconcilesToEmployeeGross(bool prorate)
    {
        var rules = Rules();
        var request = Request(rules);
        request.Snapshot!.Components[2] = Line("3", "HARDSHIP_ALLOWANCE", "Earning", "ROUND(INITIAL_CTC * HARDSHIP_RATE%,0)", prorate);
        request.AmountOverrides["1"] = 84000;
        request.PresentDays = request.PayableDays = 26;
        request.LocationInputs = [new(1, 13, 13), new(2, 13, 13)];
        var locations = rules.Locations.ToDictionary(row => row.WorkLocationId,
            row => new WorkLocation { Id = row.WorkLocationId, ClientId = 42, Name = "Site", State = "Delhi" });
        var result = PayRunRepository.SimulateManagedTemplate(request, rules, locations, splitSetupJson: "{}");
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        var parts = Assert.IsType<List<MonthlySplitLine>>(result.MonthlySplit);
        Assert.Collection(parts,
            p => { Assert.Equal(10, p.HardshipRate); Assert.Equal(3640, p.HardshipAmount); },
            p => { Assert.Equal(20, p.HardshipRate); Assert.Equal(7280, p.HardshipAmount); });
        Assert.Equal(10920, Assert.Single(result.Lines, l => l.Code == "HARDSHIP_ALLOWANCE").Earned);
        Assert.Equal(result.Gross, parts.Sum(p => p.Gross));
    }

    [Fact]
    public void MonthlyLocationSplitPaysApprovedOvertimeOnceAndKeepsFullMonthMixForCtcImpact()
    {
        var rules = Rules();
        var request = Request(rules);
        var split = new MonthlyLocationSplit(30, [new(1, 10), new(2, 15)], "Monthly");
        Assert.Equal([12m, 18m], split.Inputs(30).Select(row => row.PayableDays));
        request.LocationInputs = split.Inputs();
        request.PresentDays = request.PayableDays = 25;
        request.Overtime = new(8, 8);
        request.Snapshot!.Components.Add(Line("6", "EXTRA_DUTY", "Earning", "ROUND(OT_HOURS * 125,0)"));
        request.Snapshot.Lines.Add(new PayrollReviewLine("6"));
        var locations = rules.Locations.ToDictionary(row => row.WorkLocationId,
            row => new WorkLocation { Id = row.WorkLocationId, ClientId = 42, Name = "Site", State = "Delhi" });
        var result = PayRunRepository.SimulateManagedTemplate(request, rules, locations, splitSetupJson: "{}");
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        Assert.Equal(1000, Assert.Single(result.Lines, l => l.Code == "EXTRA_DUTY").Earned);
        Assert.Equal(result.Gross, result.MonthlySplit!.Sum(p => p.Gross));
    }

    [Fact]
    public void MonthlyLocationSplitRejectsAmbiguousRatesAndInvalidAllocations()
    {
        MonthlySplitRequest RequestFor(int second, decimal days) =>
            new(42, 100, "2026-09", "v", 30, [new(1, 15), new(second, days)]);
        Assert.Equal(29.5m, LeaveAttendanceRepository.ValidateMonthlySplit(RequestFor(2, 14.5m), [1, 2]));
        foreach (var invalid in new[] { RequestFor(1, 15), RequestFor(3, 15), RequestFor(2, 16), RequestFor(2, 0), RequestFor(2, 1.111m) })
            Assert.Throws<InvalidOperationException>(() => LeaveAttendanceRepository.ValidateMonthlySplit(invalid, [1, 2]));
        var rules = Rules();
        rules.HardshipRates.Add(new("Plains", new(2026, 9, 16), 20));
        var context = HardshipPayrollContext.ForTemplate(rules, "2026-09", 1)!;
        Assert.Throws<InvalidOperationException>(() => context.MonthlyRate(1));
    }
}
