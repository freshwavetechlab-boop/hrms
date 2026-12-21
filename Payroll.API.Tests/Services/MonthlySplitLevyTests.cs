using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

public sealed class MonthlySplitLevyTests
{
    private const string Policies = """
        {
          "statutory": { "pt":true, "ptState":"Home", "ptStateSlabs":[
            { "state":"Home", "deductionAmount":500 },
            { "state":"North", "gender":"Male", "salaryFrom":20000, "deductionAmount":200, "effectiveTo":"2026-11-30" },
            { "state":"North", "gender":"Female", "salaryFrom":25000, "deductionAmount":100 },
            { "state":"South", "salaryFrom":9500, "salaryTo":10000, "deductionAmount":75 }
          ]},
          "statutoryPolicies": { "lwf":[
            { "state":"North", "deductionMonths":[11], "wageCeiling":20000, "employeeAmount":11, "employerAmount":22 },
            { "state":"South", "deductionMonths":[11], "wageCeiling":9999, "employeeAmount":30, "employerAmount":60 }
          ]}
        }
        """;

    private static PayrollSimulationResult Run(string gender = "Male", string month = "2026-11",
        bool mapped = false, string? personalJson = null)
    {
        List<PayrollReviewComponent> components = [
            new("1", "BASIC", "Earning", "Regular Earning", "None", "Fixed Amount", "30000", "", "", true, true, true, 1, "Fixed Pay")
        ];
        if (mapped)
        {
            components.Add(new("2", "STATE_TAX", "Deduction", "Statutory Deduction", "Professional Tax", "Fixed Amount", "100", "", "", false, false, true, 2, "Fixed Pay"));
            components.Add(new("3", "FUND", "Deduction", "Statutory Deduction", "LWF Employee", "Fixed Amount", "100", "", "", false, false, true, 3, "Fixed Pay"));
            components.Add(new("4", "COMPANY_FUND", "Benefit", "Employer Contribution", "LWF Employer", "Fixed Amount", "100", "", "", false, false, true, 4, "Fixed Pay"));
        }
        var request = new PayrollSimulationRequest
        {
            ClientId = 11, TemplateId = "1", PayPeriod = month, PayrollDays = 30, PresentDays = 30,
            PayableDays = 30, AnnualCtc = 360000, MonthlySplitPreview = true,
            LocationInputs = [new(1, 7.5m, 7.5m), new(2, 12.5m, 12.5m), new(3, 10, 10)],
            Snapshot = new("Template", 11, "", 360000, components, components.Select(c => new PayrollReviewLine(c.Id)).ToList())
        };
        var locations = request.LocationInputs.ToDictionary(p => p.WorkLocationId, p => new WorkLocation
        {
            Id = p.WorkLocationId, ClientId = 11, Name = $"Site {p.WorkLocationId}", IsActive = true,
            State = p.WorkLocationId switch { 1 => "North", 2 => "NORTH", _ => "South" }
        });
        var result = PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, locations,
            personalJson: personalJson, splitSetupJson: Policies, splitGender: gender);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        return result;
    }

    [Theory]
    [InlineData("Male", "2026-11", 275, 11, 22)]
    [InlineData("Female", "2026-11", 75, 11, 22)]
    [InlineData("Male", "2026-12", 75, 0, 0)]
    public void AssessesOncePerWorkedStateByCombinedStateGrossMonthAndGender(string gender, string month,
        decimal pt, decimal employeeLwf, decimal employerLwf)
    {
        var result = Run(gender, month);
        Assert.Equal(30000m, result.Gross);
        Assert.Equal(pt + employeeLwf, result.Deductions);
        Assert.Equal(employerLwf, result.Benefits);
        Assert.Equal(30000 - pt - employeeLwf, result.Net);
        var parts = Assert.IsType<List<MonthlySplitLine>>(result.MonthlySplit);
        Assert.Equal(pt, parts.Sum(p => p.Pt));
        Assert.Equal(employeeLwf, parts.Sum(p => p.EmployeeLwf));
        Assert.Equal(employerLwf, parts.Sum(p => p.EmployerLwf));
        var south = Assert.Single(parts, p => p.WorkLocationId == 3);
        Assert.Equal(75m, south.Pt);
        Assert.Equal(0m, south.EmployeeLwf + south.EmployerLwf);
    }

    [Fact]
    public void ReusesMappedLinesWithoutDoubleChargingAndHonoursIncludeOff()
    {
        var result = Run(mapped: true);
        Assert.Equal(4, result.Lines.Count);
        Assert.Equal(275m, Assert.Single(result.Lines, l => l.Code == "STATE_TAX").Earned);
        Assert.Equal(11m, Assert.Single(result.Lines, l => l.Code == "FUND").Earned);
        Assert.Equal(22m, Assert.Single(result.Lines, l => l.Code == "COMPANY_FUND").Earned);
        var off = Run(mapped: true, personalJson: """{"statutoryDeductions":{"2":false,"3":false}}""");
        Assert.Equal(0m, off.Deductions);
        Assert.Equal(0m, off.Benefits);
        Assert.All(off.MonthlySplit!, part => Assert.Equal(0m, part.Pt + part.EmployeeLwf + part.EmployerLwf));
    }

    [Fact]
    public void ExcludingAutomaticPtLeavesBothWelfareContributionsIntact()
    {
        var result = Run(personalJson: """{"statutoryDeductions":{"PT":false}}""");
        var pt = Assert.Single(result.Lines, l => l.Code == "PT");
        Assert.Empty(pt.ComponentId);
        Assert.Equal(0m, pt.Earned);
        Assert.Equal(11m, result.Deductions);
        Assert.Equal(22m, result.Benefits);
        Assert.All(result.MonthlySplit!, p => Assert.Equal(0m, p.Pt));
        Assert.Equal(4.12m, Assert.Single(result.MonthlySplit!, p => p.WorkLocationId == 1).EmployeeLwf);
    }
}
