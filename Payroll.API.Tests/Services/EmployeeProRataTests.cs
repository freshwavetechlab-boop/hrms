using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class EmployeeProRataTests
{
    [Fact]
    public void HistorySurvivesUnrelatedSavesAndResetsFromChosenMonth()
    {
        var employee = new Employee { PersonalJson = """{"earningProRata":{"5":{"2026-10":false}}}""" };
        PayrollDataTableStore.SetEmployeeStatutoryCoverage(employee, """{"pfCappingEnabled":true}""", null,
            proRata: [new("5", "2026-11", false), new("5", "2027-01", null), new("8", "2026-11", true)]);
        PayrollDataTableStore.SetEmployeeStatutoryCoverage(employee, employee.PersonalJson, false);
        Assert.Null(EmployeeProRata.Read(employee.PersonalJson, "2026-10"));
        Assert.False(EmployeeProRata.Read(employee.PersonalJson, "2026-12")!["5"]);
        Assert.True(EmployeeProRata.Read(employee.PersonalJson, "2027-01")!["8"]);
        Assert.DoesNotContain("5", EmployeeProRata.Read(employee.PersonalJson, "2027-01")!.Keys);
        Assert.True(EmployeePfCoverage.Capping(employee.PersonalJson));
        Assert.Throws<InvalidOperationException>(() => PayrollDataTableStore.SetEmployeeStatutoryCoverage(employee,
            employee.PersonalJson, null, proRata: [new("5","2026-15",false)]));
    }

    [Theory]
    [InlineData(25, "true", "2026-10", 833.33)]
    [InlineData(25, "true", "2026-11", 1000)]
    [InlineData(0, "true", "2026-11", 0)]
    [InlineData(25, "false", "2026-12", 833.33)]
    [InlineData(25, "false", "2027-01", 1000)]
    public void EmployeeWinsOverTemplateWithoutChangingOtherEmployees(int days, string template, string month, decimal amount)
    {
        PayrollReviewComponent phone = new("5","RENAMED","Earning","Regular Earning","None","Formula","1000","1000","",true,true,true,1,"Fixed Pay");
        var request = new PayrollSimulationRequest { Mode = "Template", ClientId = 42, TemplateId = "Main",
            PayPeriod = month, PayrollDays = 30, PayableDays = days, PresentDays = days, AnnualCtc = 12000,
            Snapshot = new("Template",42,"",12000,[phone],[new("5",ProRataOverride: template)]) };
        var result = PayRunRepository.SimulateTemplate(request,
            personalJson: """{"earningProRata":{"5":{"2026-11":false,"2026-12":true,"2027-01":null}}}""");
        Assert.True(result.Complete, string.Join(" / ",result.Issues.Select(i => i.Message)));
        Assert.Equal(amount, result.Net);
        Assert.Equal(1000m, result.Lines.Single().Monthly);
        Assert.Equal(template == "true" ? decimal.Round(1000m * days / 30, 2) : 1000m, PayRunRepository.SimulateTemplate(request).Net);
    }
}
