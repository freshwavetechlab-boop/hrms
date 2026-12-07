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
        var days=Enumerable.Range(1,30).Select(day=>new HardshipPayrollContext.Day(new(2026,9,day),1)).ToArray();
        var siteDays=new Dictionary<int,Dictionary<DateTime,decimal>>
        {
            [1]=days.Take(5).ToDictionary(day=>day.Date,_=>1m),
            [2]=days.Skip(15).Take(10).ToDictionary(day=>day.Date,_=>1m)
        };
        var context=new HardshipPayrollContext(Rules(),days,siteDays,"E1");
        var split=context.ForLocation(null,15)!;
        Assert.False(split.Estimated);
        Assert.Equal(5000,split.Weighted(rate=>300*(rate??0)));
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
    }
}
