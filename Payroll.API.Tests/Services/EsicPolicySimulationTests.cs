using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using System.Reflection;
using System.Text.Json;

namespace Payroll.API.Tests.Services;

public class EsicPolicySimulationTests
{
    private static readonly EsicPolicy Policy = new(true, 21000);

    [Theory]
    [InlineData("2026-10")]
    [InlineData("2024-02")]
    public void LatestSavedPolicyUsesFullMonthlyEligibilityAndEarnedContributionInAnyMonth(string month)
    {
        var result = PayRunRepository.SimulateTemplate(Template(month), esicPolicy: Policy);

        Assert.True(result.Complete, string.Join(" ", result.Issues.Select(issue => issue.Message)));
        Assert.Equal(10500, result.Gross);
        Assert.Equal(79, result.Deductions);
        Assert.Equal(342, result.Benefits);
        Assert.Equal(10421, result.Net);
        Assert.All(result.Lines.Where(line => line.Category is "Benefit" or "Deduction"), line =>
        {
            Assert.Equal(PayRunRepository.SavedEsicPolicySource, line.Source);
            Assert.False(line.ProRata);
        });
    }

    [Theory]
    [InlineData(false, 0, 0)]
    [InlineData(true, 90, 390)]
    public void ReducedAttendanceDoesNotCreateEligibilityAndEarlierCoverageCarriesForward(bool coveredEarlier, int employee, int employer)
    {
        var result = PayRunRepository.SimulateTemplate(Template("2026-11", wages: "23000"), esicPolicy: Policy, esicCoveredEarlier: coveredEarlier);

        Assert.True(result.Complete);
        Assert.Equal(12000, result.Gross);
        Assert.Equal(employee, result.Deductions);
        Assert.Equal(employer, result.Benefits);
    }

    [Fact]
    public void MismatchedWageBasesReportTheTemplateFormula()
    {
        var request = Template("2026-11");
        var snapshot = request.Snapshot!;
        const string formula = "WAGES_EARNED*3.25%";
        snapshot.Components[3] = snapshot.Components[3] with { Formula = formula };
        var result = PayRunRepository.SimulateTemplate(request, esicPolicy: Policy);
        Assert.False(result.Complete);
        Assert.Contains(result.Issues, issue => issue.Message.Contains(formula, StringComparison.Ordinal));
    }

    [Fact]
    public void TemplateBaseAndRateDriveEsicWithTheSavedCeiling()
    {
        var request = Template("2026-11");
        var snapshot = request.Snapshot!;
        snapshot.Components[2] = snapshot.Components[2] with { Formula = "IF(WAGES<=15000,WAGES*0.5%,0)" };
        snapshot.Components[3] = snapshot.Components[3] with { Formula = "WAGES*2%" };

        var result = PayRunRepository.SimulateTemplate(request, esicPolicy: Policy);

        Assert.True(result.Complete);
        Assert.Equal(50, result.Deductions);
        Assert.Equal(200, result.Benefits);
    }

    [Fact]
    public async Task DrawerCannotMixDeductionChangesOrFallThroughToASalaryUpdate()
    {
        var repository = new EmployeeRepository(null!, null!, null!);
        var employee = new Employee { ClientId = 1, Id = 7 };
        Task Save() => repository.SaveAsync(employee, infotypeCode: "0008", deductionOnly: true);
        await Assert.ThrowsAsync<InvalidOperationException>(Save);
        employee.StatutoryDeductionChanges = new() { ["3"] = false, ["5"] = false };
        await Assert.ThrowsAsync<InvalidOperationException>(Save);
        employee.StatutoryDeductionChanges.Remove("3");
        employee.PfApplicabilityChange = new(true);
        await Assert.ThrowsAsync<InvalidOperationException>(Save);
        employee.PfApplicabilityChange = null;
        employee.PfCappingChange = new(true);
        await Assert.ThrowsAsync<InvalidOperationException>(Save);
    }

    [Fact]
    public void IndividualDrawerChangesUseBasicPaySelectionsAndRestoreTheOriginalAmounts()
    {
        var request = Template("2026-11");
        request.Snapshot!.Components.Add(new("5", "MED_DED", "Deduction", "Regular Deduction", "None", "Fixed Amount", "500", "", "", false, false, true, 50, "Fixed Pay"));
        request.Snapshot.Lines.Add(new("5"));
        var employee = new Employee { PersonalJson = """{"pfCappingEnabled":false,"pfApplicable":false,"statutoryDeductions":{"PT":false}}""" };
        void Toggle(string key, bool include, decimal deductions, decimal benefits)
        {
            PayrollDataTableStore.SetEmployeeStatutoryCoverage(employee, employee.PersonalJson, null, new Dictionary<string, bool> { [key] = include });
            var result = PayRunRepository.SimulateTemplate(request, personalJson: employee.PersonalJson, esicPolicy: Policy);
            Assert.True(result.Complete);
            Assert.Equal(deductions, result.Deductions);
            Assert.Equal(benefits, result.Benefits);
            Assert.Equal(10500 - deductions, result.Net);
            using var data = JsonDocument.Parse(employee.PersonalJson);
            Assert.False(data.RootElement.GetProperty("pfApplicable").GetBoolean());
            Assert.False(data.RootElement.GetProperty("pfCappingEnabled").GetBoolean());
            Assert.False(data.RootElement.GetProperty("statutoryDeductions").GetProperty("PT").GetBoolean());
        }
        Toggle("5", false, 79, 342);
        Toggle("3", false, 0, 0);
        Toggle("5", true, 500, 0);
        Toggle("3", true, 579, 342);
    }

    [Fact]
    public void OrdinaryRecoveryCanBeExcludedWithoutRemovingEsic()
    {
        var request = Template("2026-11");
        request.Snapshot!.Components.Add(new("5", "RECOVERY", "Deduction", "Regular Deduction", "None", "Fixed Amount", "400", "", "", false, false, true, 50, "Fixed Pay"));
        request.Snapshot.Lines.Add(new("5"));

        var result = PayRunRepository.SimulateTemplate(request,
            personalJson: """{"statutoryDeductions":{"5":false}}""", esicPolicy: Policy);
        Assert.True(result.Complete);
        Assert.Equal(79, result.Deductions);
        Assert.Equal(0, result.Lines.Single(line => line.Code == "RECOVERY").Earned);
    }

    [Fact]
    public void EmployeeIncludeOffWinsOverAnActivePolicyEarlierCoverageAndOverrides()
    {
        var request = Template("2026-11");
        request.AmountOverrides["3"] = 300;
        request.AmountOverrides["4"] = 1200;
        var result = PayRunRepository.SimulateTemplate(request,
            personalJson: """{"statutoryDeductions":{"3":false}}""",
            esicPolicy: Policy, esicCoveredEarlier: true);

        Assert.True(result.Complete);
        Assert.Equal(0, result.Deductions);
        Assert.Equal(0, result.Benefits);
        Assert.Equal(result.Gross, result.Net);
    }

    [Theory]
    [InlineData(false, 79, 342, 20000, null)]
    [InlineData(true, 0, 0, 20000, null)]
    [InlineData(false, 90, 390, 23000, 26)]
    [InlineData(false, 0, 0, 23000, null)]
    [InlineData(true, 0, 0, 23000, 26)]
    public void RegularRunWritesTheSameEmployeeAndEmployerEsicAsSimulation(bool excluded, int deduction, int benefit, int wages, int? days)
    {
        var scenario = Template("2026-11", wages.ToString());
        scenario.Wages = CategoryWages.ForPeriod(new() { ClientId = 11,
            WageRates = [new("Daily", new(2026,11,1), 800, days)] }, 11, "Daily", scenario.PayPeriod);
        var components = scenario.Snapshot!.Components;
        var setup = JsonSerializer.Serialize(new
        {
            statutoryPolicies = new { esic = Policy },
            salaryComponents = components,
            salaryStructures = new[] { new { id = "10", clientId = "11", active = true, lines = scenario.Snapshot.Lines } }
        }, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        var repository = typeof(PayRunRepository);
        var employeeType = repository.GetNestedType("PayRunSourceEmployee", BindingFlags.NonPublic)!;
        var employee = (Employee)Activator.CreateInstance(employeeType)!;
        employee.Id = 1;
        employee.EmployeeCode = "ESIC-TEST";
        employee.ClientId = 11;
        employee.AnnualCtc = 252000;
        employee.SalaryStructureId = "10";
        employeeType.GetProperty("Wages")!.SetValue(employee, scenario.Wages);
        employee.PersonalJson = excluded ? """{"statutoryDeductions":{"3":false}}""" : "{}";
        var actual = (PayRunEmployee)repository.GetMethod("BuildEmployeeForPeriod", BindingFlags.Static | BindingFlags.NonPublic)!
            .Invoke(null, [1, employee, setup, "2026-11", 30, 15m, 15m, new PayrollAdjustment[0], 0m, 0m, -1m, false, "TDS", null])!;

        using var details = JsonDocument.Parse(actual.DetailsJson);
        var lines = details.RootElement.EnumerateArray().ToArray();
        Assert.Equal(deduction, lines.Single(line => line.GetProperty("Id").GetString() == "CUSTOM_ESIC").GetProperty("amount").GetDecimal());
        Assert.Equal(benefit, lines.Single(line => line.GetProperty("Id").GetString() == "CUSTOM_ESIC_ER").GetProperty("amount").GetDecimal());
        Assert.Equal((wages + 1000) / 2 - deduction, actual.NetPay);
        Assert.Equal(deduction > 0, lines.Any(line => line.GetProperty("Id").GetString() == "ESIC_COVERAGE"));
        var preview = PayRunRepository.SimulateTemplate(scenario, esicPolicy: Policy, personalJson: employee.PersonalJson);
        Assert.Equal(actual.NetPay, preview.Net);
        Assert.Equal(benefit, preview.Benefits);
    }

    [Fact]
    public void MonthlyCoverageDoesNotLeakIntoTheNextContributionPeriod()
    {
        Assert.Equal("2026-04", PayRunRepository.EsicContributionPeriodStart("2026-09"));
        Assert.Equal("2026-10", PayRunRepository.EsicContributionPeriodStart("2026-10"));
        Assert.Equal("2026-10", PayRunRepository.EsicContributionPeriodStart("2027-03"));
        Assert.Equal("2027-04", PayRunRepository.EsicContributionPeriodStart("2027-04"));
    }

    [Fact]
    public void LocationSharesAreCombinedBeforeRoundingEsicOnce()
    {
        var request = Template("2026-11", wages: "18000");
        request.PresentDays = request.PayableDays = 2;
        request.LocationInputs = [new(4, 1, 1), new(5, 1, 1)];
        var locations = new Dictionary<int, WorkLocation>
        {
            [4] = new() { Id = 4, ClientId = 11, IsActive = true },
            [5] = new() { Id = 5, ClientId = 11, IsActive = true }
        };
        var result = PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, locations, esicPolicy: Policy);

        Assert.True(result.Complete, string.Join(" ", result.Issues.Select(issue => issue.Message)));
        Assert.Equal(1266.66m, result.Gross);
        Assert.Equal(10, result.Deductions);
        Assert.Equal(42, result.Benefits);
    }

    private static PayrollSimulationRequest Template(string month, string wages = "20000")
    {
        PayrollReviewComponent[] components =
        [
            new("1", "WAGES", "Earning", "Regular Earning", "None", "Fixed Amount", wages, "", "", true, true, true, 20, "Fixed Pay"),
            new("2", "HRA", "Earning", "Regular Earning", "None", "Fixed Amount", "1000", "", "", true, true, true, 30, "Fixed Pay"),
            new("3", "CUSTOM_ESIC", "Deduction", "Statutory Deduction", "ESI Employee", "Formula", "", "ROUNDUP((WAGES_EARNED+HRA_EARNED)*0.75%,0)", "", true, false, true, 1, "Fixed Pay"),
            new("4", "CUSTOM_ESIC_ER", "Benefit", "Employer Contribution", "ESI Employer", "Formula", "", "ROUNDUP((WAGES_EARNED+HRA_EARNED)*3.25%,0)", "", false, false, true, 2, "Fixed Pay")
        ];
        return new()
        {
            ClientId = 11, TemplateId = "10", PayPeriod = month, PayrollDays = 30, PresentDays = 15, PayableDays = 15,
            Snapshot = new("Template", 11, "", 0, components.ToList(), components.Select(component => new PayrollReviewLine(component.Id)).ToList())
        };
    }
}
