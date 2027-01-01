using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class PfPolicyCalculatorTests
{
    private static readonly DateOnly Start = new(2026, 9, 1);
    private static readonly DateOnly End = new(2026, 9, 30);
    private static PfPolicyVersion Version(int number, DateOnly from, decimal? ceiling = 15000m, string basis = "CalendarDays", bool employer = false) => new()
    {
        Id = $"v{number}", VersionNumber = number, ClientId = 11, SalaryStructureId = "1", Name = $"PF {number}", EffectiveFrom = from,
        Status = "Published", BaseComponentCode = "BASIC", CeilingBasis = basis,
        Contributions = new[] { new PfContributionRule { ComponentId = "109", ComponentCode = "PF", StatutoryType = "PF Employee", RatePercent = 12m, MonthlyWageCeiling = ceiling } }
            .Concat(employer ? [new PfContributionRule { ComponentId = "201", ComponentCode = "EPF_ER", StatutoryType = "PF Employer", RatePercent = 13m, MonthlyWageCeiling = ceiling }] : []).ToList()
    };
    private static PfPolicyAttendanceDay[] Days(DateOnly? half = null, decimal defaultPaid = 1m) => Enumerable.Range(0, 30).Select(i => new PfPolicyAttendanceDay(Start.AddDays(i), Start.AddDays(i) == half ? .5m : defaultPaid, defaultPaid == 0 ? "A" : "Present")).ToArray();
    private static PfComponentSnapshot Calculate(PfPolicyPeriod period, decimal monthlyBase = 30000m, int payrollDays = 30, decimal paid = 30m) =>
        PfPolicyCalculator.Calculate(period, "1", "109", "PF", "PF Employee", new Dictionary<string, decimal> { ["BASIC"] = monthlyBase }, payrollDays, paid)!;

    [Fact]
    public void FutureAndOtherTemplateVersionsDoNotOptInLegacyPayroll()
    {
        Assert.Empty(PfPolicyCalculator.ApplicableVersions([Version(1, End.AddDays(1))], "1", Start, End));
        Assert.Empty(PfPolicyCalculator.ApplicableVersions([Version(1, Start)], "another", Start, End));
        Assert.Null(PfPolicyCalculator.Calculate(null, "1", "109", "PF", "PF Employee", new Dictionary<string, decimal>(), 30, 30));
    }

    [Fact]
    public void MidMonthVersionRequiresExplicitBaselineAndDatedAttendance()
    {
        Assert.Throws<InvalidOperationException>(() => PfPolicyCalculator.ApplicableVersions([Version(2, new(2026, 9, 23))], "1", Start, End));
        var versions = new[] { Version(1, Start), Version(2, new(2026, 9, 23), 25000m) };
        Assert.Throws<InvalidOperationException>(() => Calculate(new(Start, End, versions, [])));
        Assert.Throws<InvalidOperationException>(() => Calculate(new(Start, End, versions, Days().Skip(1).ToArray())));
        Assert.Throws<InvalidOperationException>(() => Calculate(new(Start, End, versions, Days()), paid: 29.5m));
    }

    [Fact]
    public void SplitCeilingsAreAllocatedAndContributionsRoundedOnce()
    {
        var period = new PfPolicyPeriod(Start, End, [Version(1, Start), Version(2, new(2026, 9, 23), 25000m)], Days());
        var result = Calculate(period);
        Assert.Equal(2120m, result.Contribution);
        Assert.Equal(17666.666667m, result.EpfWages);
        Assert.Equal(22, result.Segments[0].CalendarDays); Assert.Equal(8, result.Segments[1].CalendarDays);
        Assert.Equal("v1", result.Segments[0].VersionId); Assert.Equal("v2", result.Segments[1].VersionId);
        Assert.Equal(11000m, result.Segments[0].WageBase);
        Assert.Null(result.EdliWages); // Optional EDLI override is not silently inferred from PF.
    }

    [Fact]
    public void SeptemberSeventeenthUsesSixteenOldAndFourteenNewCeilingDays()
    {
        var period = new PfPolicyPeriod(Start, End, [Version(1, Start), Version(2, new(2026, 9, 17), 25000m)], Days());
        var result = Calculate(period);
        Assert.Equal(2360m, result.Contribution);
        Assert.Equal(19666.666667m, result.EpfWages);
        Assert.Equal(16, result.Segments[0].CalendarDays); Assert.Equal(14, result.Segments[1].CalendarDays);
        Assert.Equal(new DateOnly(2026, 9, 16), result.Segments[0].To);
        Assert.Equal(new DateOnly(2026, 9, 17), result.Segments[1].From);
        Assert.Equal(8000m, result.Segments[0].WageBase);
    }

    [Theory]
    [InlineData(30, null, 16, 14, 1823.18)]
    [InlineData(0, null, 0, 0, 0)]
    [InlineData(25.5, 13d, 13, 12.5, 1572.23)]
    public void InteractivePreviewUsesOnlyKnownPayableDaysAcrossTheCeilingChange(
        double payable, double? before, double firstDays, double secondDays, double expectedPf)
    {
        var period = new PfPolicyPeriod(Start, End, [Version(1, Start), Version(2, new(2026, 9, 17), 25000m)], []);
        var result = new PayrollSimulationResult();
        var preview = PayRunRepository.ApplyPfPreviewAttendance(result, period, 30, (decimal)payable, (decimal?)before)!;
        var pf = Calculate(preview, monthlyBase: 15414, paid: (decimal)payable);

        Assert.Equal(new PayrollSimulationPfSplit(new(2026, 9, 17), 16, 14), result.PfPreviewSplit);
        Assert.Equal((decimal)firstDays, pf.Segments[0].PayableDays);
        Assert.Equal((decimal)secondDays, pf.Segments[1].PayableDays);
        Assert.Equal((decimal)expectedPf, pf.Contribution);
        Assert.All(pf.Segments, segment => Assert.Empty(segment.Attendance));
        Assert.Throws<InvalidOperationException>(() => Calculate(period, paid: (decimal)payable));
    }

    [Fact]
    public void PreviewNeedsAnExplicitValidSplitWhenMonthlyPayableIsAmbiguous()
    {
        var period = new PfPolicyPeriod(Start, End, [Version(1, Start), Version(2, new(2026, 9, 17), 25000m)], []);
        var result = new PayrollSimulationResult();
        Assert.Throws<InvalidOperationException>(() => PayRunRepository.ApplyPfPreviewAttendance(result, period, 30, 25.5m, null));
        Assert.NotNull(result.PfPreviewSplit);
        Assert.Throws<InvalidOperationException>(() => PayRunRepository.ApplyPfPreviewAttendance(result, period, 30, 25.5m, 11m));
        Assert.Throws<InvalidOperationException>(() => PayRunRepository.ApplyPfPreviewAttendance(result, period, 29, 29, null));
        var saved = period with { Days = Days(new(2026, 9, 11)) };
        Assert.Same(saved, PayRunRepository.ApplyPfPreviewAttendance(result, saved, 30, 29.5m, null));
    }

    [Theory]
    [InlineData("BASIC * 12%", "BASIC", 12, null)]
    [InlineData("ROUND(MIN(BASIC, 15000) * 12%, 0)", "BASIC", 12, 0)]
    [InlineData("IF(BASIC < 15000, BASIC * 13%, 15000 * 13%)", "BASIC", 13, null)]
    [InlineData("MIN(BASIC * PAYABLE_DAYS / PAYROLL_DAYS, 25000) * 12%", "BASIC", 12, null)]
    [InlineData("MIN(BASIC_EARNED, 25000) * 13%", "BASIC", 13, null)]
    [InlineData("(BASIC + VDA) * 12%", "BASIC+VDA", 12, null)]
    [InlineData("IF(SKILL_IS_FIXED, 0, ROUND(BASIC * 12%, 0))", "BASIC", 12, 0)]
    public void GlobalCeilingUsesTheTemplateWageBaseRateAndRounding(string formula, string basis, int rate, int? digits) =>
        Assert.Equal((basis, (decimal)rate, digits), PayRunRepository.ReadGlobalPfFormula(formula));

    [Theory]
    [InlineData("BASIC+DA*12%")]
    [InlineData("IF(BASIC>15000,15000*13%,BASIC*12%)")]
    [InlineData("IF(BASIC>25000,3000,BASIC*PAYABLE_DAYS/PAYROLL_DAYS*12%)")]
    [InlineData("IF(BASIC>25000,3500,BASIC*12%)")]
    [InlineData("IF(BASIC>25000,BASIC,25000)*12%")]
    [InlineData("IF(SKILL_IS_FIXED,5,BASIC*12%)")]
    public void GlobalCeilingDoesNotGuessAnAmbiguousRate(string formula) =>
        Assert.Null(PayRunRepository.ReadGlobalPfFormula(formula));

    [Fact]
    public void TemplateCapsAndRatesSurviveAGlobalThresholdChange()
    {
        var ceilings = new PfWageCeilingVersion[] { new("g1", 1, Start, 15000), new("g2", 2, new(2026, 9, 17), 25000) };
        var row = Build(30, null, globalCeilings: ceilings,
            employeeFormula: "MIN(BASIC * PAYABLE_DAYS / PAYROLL_DAYS,15000) * 12%", employerFormula: "MIN(BASIC,15000) * 13%");
        using var json = JsonDocument.Parse(row.DetailsJson);
        var lines = json.RootElement.EnumerateArray().ToDictionary(line => line.GetProperty("Id").GetString()!);
        Assert.Equal(1800m, lines["PF"].GetProperty("amount").GetDecimal());
        Assert.Equal(1950m, lines["EPF_ER"].GetProperty("amount").GetDecimal());
        Assert.Equal(15000m, lines["PF"].GetProperty("pfPolicy").GetProperty("EpfWages").GetDecimal());
        Assert.Equal(0m, Build(0, null, globalCeilings: ceilings).StatutoryDeductions);
    }

    [Fact]
    public void EmployeeMasterDefaultsToPfOnAndPersistsTheCheckboxWithoutOtherInputs()
    {
        Assert.False(EmployeePfCoverage.IsExcluded("{\"uanNumber\":\"\"}"));
        var root = new JsonObject { ["skillCategory"] = "Fixed" };
        EmployeePfCoverage.Copy(root, new JsonObject(), change: false);
        Assert.Equal("Fixed", root["skillCategory"]!.GetValue<string>());
        Assert.True(EmployeePfCoverage.IsExcluded(root.ToJsonString()));
        var savedAgain = new JsonObject();
        EmployeePfCoverage.Copy(savedAgain, root);
        Assert.True(EmployeePfCoverage.IsExcluded(savedAgain.ToJsonString()));

        var legacy = JsonNode.Parse("""{"pfApplicabilityHistory":[{"applicable":true,"effectiveMonth":"2026-10"},{"applicable":false,"effectiveMonth":"2026-11"}]}""")!.AsObject();
        Assert.True(EmployeePfCoverage.IsExcluded(legacy.ToJsonString()));
        EmployeePfCoverage.Copy(root, legacy, change: true);
        Assert.True(JsonNode.DeepEquals(legacy["pfApplicabilityHistory"], root["pfApplicabilityHistory"]));
        Assert.False(EmployeePfCoverage.IsExcluded(root.ToJsonString()));
    }

    [Fact]
    public void GlobalPfDefaultsToActualWagesAndZerosBothLinesWhenUncheckedInPayrollAndRevision()
    {
        PfWageCeilingVersion[] ceilings = [new("g1", 1, Start, 25000)];
        var member = new JsonObject { ["skillCategory"] = "Fixed" };
        var excluded = new JsonObject { ["skillCategory"] = "Skilled" };
        EmployeePfCoverage.Copy(excluded, new JsonObject(), change: false);
        var memberRun = Build(30, null, globalCeilings: ceilings, personalJson: member.ToJsonString(), basic: 32000, checkRevision: true);
        var excludedRun = Build(30, null, globalCeilings: ceilings, personalJson: excluded.ToJsonString(), basic: 32000, checkRevision: true);
        using var first = JsonDocument.Parse(memberRun.DetailsJson);
        using var second = JsonDocument.Parse(excludedRun.DetailsJson);
        var memberLines = first.RootElement.EnumerateArray().ToDictionary(line => line.GetProperty("Id").GetString()!);
        var excludedLines = second.RootElement.EnumerateArray().ToDictionary(line => line.GetProperty("Id").GetString()!);
        Assert.Equal(3840m, memberLines["PF"].GetProperty("amount").GetDecimal());
        Assert.Equal(4160m, memberLines["EPF_ER"].GetProperty("amount").GetDecimal());
        Assert.Equal(0m, excludedLines["PF"].GetProperty("amount").GetDecimal());
        Assert.Equal(0m, excludedLines["EPF_ER"].GetProperty("amount").GetDecimal());
        Assert.Equal(memberLines["ESIC"].GetRawText(), excludedLines["ESIC"].GetRawText());
        Assert.Equal(memberRun.NetPay + 3840m, excludedRun.NetPay);
    }

    [Theory]
    [InlineData(30, 3000)]
    [InlineData(15, 1920)]
    [InlineData(0, 0)]
    public void CappedEmployeeAndUncappedEmployerUsePayableWages(int paid, int expected)
    {
        var run = Build(paid, null, globalCeilings: [new("g", 1, Start, 25000)], basic: 32000,
            checkRevision: paid == 30, employeeFormula: "MIN(BASIC_EARNED,25000)*12%");
        using var json = JsonDocument.Parse(run.DetailsJson);
        var lines = json.RootElement.EnumerateArray().ToDictionary(line => line.GetProperty("Id").GetString()!);
        Assert.Equal(expected, lines["PF"].GetProperty("amount").GetDecimal());
        Assert.Equal(4160m * paid / 30, lines["EPF_ER"].GetProperty("amount").GetDecimal());
    }

    [Theory]
    [InlineData(22411, 30, 2689.32)]
    [InlineData(25000, 30, 3000)]
    [InlineData(32000, 15, 1920)]
    [InlineData(60000, 15, 3600)]
    public void GlobalPfUsesEarnedWagesAtTheTemplateRate(int basic, int paid, decimal expected)
    {
        var run = Build(paid, null, globalCeilings: [new("g2", 2, Start, 25000)], personalJson: """{"pfApplicable":true}""", basic: basic);
        using var json = JsonDocument.Parse(run.DetailsJson);
        var pf = json.RootElement.EnumerateArray().Single(line => line.GetProperty("Id").GetString() == "PF");
        Assert.Equal(expected, pf.GetProperty("amount").GetDecimal());
        Assert.Equal(basic * (decimal)paid / 30, pf.GetProperty("pfPolicy").GetProperty("EpfWages").GetDecimal());
    }

    [Theory]
    [InlineData("TemplateRupee", 3195, 3461)]
    [InlineData("TemplatePaise", 3194.88, 3461.12)]
    public void GlobalPfRoundsOnceInPayrollAndRevisionAndKeepsSnapshotInSync(string mode, decimal employee, decimal employer)
    {
        var run = Build(30, null, globalCeilings: [new("g2", 2, Start, 25000)], basic: 26624,
            checkRevision: true, pfCappingEnabled: false, roundingMode: mode);
        using var json = JsonDocument.Parse(run.DetailsJson);
        foreach (var (code, expected) in new[] { ("PF", employee), ("EPF_ER", employer) })
        {
            var line = json.RootElement.EnumerateArray().Single(l => l.GetProperty("Id").GetString() == code);
            Assert.Equal(expected, line.GetProperty("amount").GetDecimal());
            Assert.Equal(expected, line.GetProperty("pfPolicy").GetProperty("Contribution").GetDecimal());
        }
    }

    [Fact]
    public void GlobalCeilingOnlyChangeUsesMonthlyDutyForUncappedPayrollAndRevision()
    {
        PfWageCeilingVersion[] ceilings = [new("g1", 1, Start, 15000), new("g2", 2, Start.AddDays(16), 25000)];
        var run = Build(17, null, globalCeilings: ceilings, basic: 19306, pfCappingEnabled: false, divisor: 26);
        using var json = JsonDocument.Parse(run.DetailsJson);
        var lines = json.RootElement.EnumerateArray().ToDictionary(line => line.GetProperty("Id").GetString()!);
        Assert.Equal(1514.78m, lines["PF"].GetProperty("amount").GetDecimal());
        Assert.Equal(1641.01m, lines["EPF_ER"].GetProperty("amount").GetDecimal());
        Assert.Single(lines["PF"].GetProperty("pfPolicy").GetProperty("Segments").EnumerateArray());
        Build(26, null, globalCeilings: ceilings, basic: 19306, divisor: 26, checkRevision: true, pfCappingEnabled: false);
        var capped = Assert.Throws<TargetInvocationException>(() => Build(17, null, globalCeilings: ceilings, basic: 19306,
            divisor: 26, pfCappingEnabled: false, personalJson: """{"pfCappingEnabled":true}"""));
        Assert.Contains("daily payable days", capped.InnerException!.Message);
    }

    [Fact]
    public void OnlyEquivalentUncappedGlobalVersionsShareTheMonthlyBase()
    {
        PfPolicyVersion Global(int number, DateOnly from, decimal cap)
        {
            var v = Version(number, from, cap, employer: true);
            return v with { ClientId = 0, BaseComponentCode = "BASIC+DA",
                Contributions = v.Contributions.Select(r => r with { GlobalWageCeiling = cap }).ToList() };
        }
        var first = Global(1, Start, 15000m);
        var last = Global(2, Start.AddDays(16), 25000m);
        var source = new PfPolicyPeriod(Start, End, [first, last], []);
        Assert.Same(source, PayRunRepository.ResolveGlobalPfSplit(source, null));
        var monthly = PayRunRepository.ResolveGlobalPfSplit(source, false);
        Assert.Null(Assert.Single(monthly.Versions).Contributions[0].MonthlyWageCeiling);
        Assert.Equal(25000m, monthly.Versions[0].Contributions[0].GlobalWageCeiling);
        Assert.Equal(15000m, first.Contributions[0].MonthlyWageCeiling);
        var preview = new PayrollSimulationResult();
        Assert.Same(monthly, PayRunRepository.ApplyPfPreviewAttendance(preview, monthly, 26, 17, null));
        Assert.Null(preview.PfPreviewSplit);
        Assert.Equal(1514.78m, PfPolicyCalculator.Calculate(monthly, "1", "109", "PF", "PF Employee",
            new Dictionary<string, decimal> { ["BASIC"] = 18320m, ["DA"] = 986m }, 26, 17)!.Contribution);
        foreach (var changed in new[] { last with { ClientId = 11 }, last with { BaseComponentCode = "BASIC" },
            last with { EdliMonthlyWageCeiling = 15000 }, last with { Contributions = [last.Contributions[0], last.Contributions[1] with { RatePercent = 12 }] },
            last with { Contributions = [last.Contributions[0] with { RoundToDigits = 0 }, last.Contributions[1]] } })
        {
            var split = source with { Versions = [first, changed] };
            Assert.Same(split, PayRunRepository.ResolveGlobalPfSplit(split, false));
        }
    }

    [Fact]
    public void UncappedFormulaUsesActualWagesAcrossThresholdChanges()
    {
        var run = Build(30, null, globalCeilings: [new("g1", 1, Start, 15000), new("g2", 2, Start.AddDays(16), 25000)], basic: 45000);
        using var json = JsonDocument.Parse(run.DetailsJson);
        var pf = json.RootElement.EnumerateArray().Single(line => line.GetProperty("Id").GetString() == "PF");
        Assert.Equal(5400m, pf.GetProperty("amount").GetDecimal());
        var client = Calculate(new(Start, End, [Version(2, Start, 25000)], []), monthlyBase: 45000m);
        Assert.Equal(25000m, client.EpfWages);
    }

    [Theory]
    [InlineData("ROUND(MIN(BASIC_MONTHLY,25000)*12%,0)", 3000)]
    [InlineData("MIN(25000,BASIC)*12%", 3000)]
    [InlineData("ROUND(IF(BASIC_MONTHLY>25000,25000,BASIC_MONTHLY)*12%,0)", 3000)]
    [InlineData("IF(BASIC_MONTHLY>25000,3000,BASIC_MONTHLY*12%)", 3000)]
    [InlineData("IF(BASIC<=25000,BASIC*12%,25000*12%)", 3000)]
    [InlineData("ROUND(BASIC_MONTHLY*12%,0)", 5251)]
    public void EachFormulaControlsItsOwnCapForGlobalAndPublishedPolicies(string employeeFormula, int expected)
    {
        var policy = Version(1, Start, 15000m, employer: true);
        foreach (var published in new[] { false, true })
        {
            var row = Build(30, published ? new(Start, End, [policy], []) : null, basic: 43758,
                globalCeilings: published ? null : [new("g", 1, Start, 25000)],
                employeeFormula: employeeFormula, employerFormula: "ROUND(MIN(BASIC_MONTHLY,20000)*13%,0)");
            using var json = JsonDocument.Parse(row.DetailsJson);
            var lines = json.RootElement.EnumerateArray().ToDictionary(line => line.GetProperty("Id").GetString()!);
            Assert.Equal(expected, lines["PF"].GetProperty("amount").GetDecimal());
            Assert.Equal(2600m, lines["EPF_ER"].GetProperty("amount").GetDecimal());
            Assert.Equal(expected == 3000 ? 25000m : 43758m, lines["PF"].GetProperty("pfPolicy").GetProperty("EpfWages").GetDecimal());
        }
        Assert.All(policy.Contributions, rule => Assert.Equal(15000m, rule.MonthlyWageCeiling));
    }

    [Fact]
    public void BasicPayCappingCanBeOverriddenAndClearedIndependentlyOfPfInclusion()
    {
        var employee = new Employee { PersonalJson = """{"pfCappingEnabled":true}""" };
        PayrollDataTableStore.SetEmployeeStatutoryCoverage(employee, "{}", null);
        Assert.Null(EmployeePfCoverage.Capping(employee.PersonalJson));
        PayrollDataTableStore.SetEmployeeStatutoryCoverage(employee, employee.PersonalJson, false, capping: new(false));
        Assert.False(EmployeePfCoverage.Capping(employee.PersonalJson));
        Assert.True(EmployeePfCoverage.IsExcluded(employee.PersonalJson));
        var otherSave = new Employee();
        PayrollDataTableStore.SetEmployeeStatutoryCoverage(otherSave, employee.PersonalJson, true);
        Assert.False(EmployeePfCoverage.Capping(otherSave.PersonalJson));
        PayrollDataTableStore.SetEmployeeStatutoryCoverage(otherSave, otherSave.PersonalJson, null, capping: new(true));
        Assert.True(EmployeePfCoverage.Capping(otherSave.PersonalJson));
        PayrollDataTableStore.SetEmployeeStatutoryCoverage(otherSave, otherSave.PersonalJson, null, capping: new(null));
        Assert.Null(EmployeePfCoverage.Capping(otherSave.PersonalJson));
        Assert.False(EmployeePfCoverage.IsExcluded(otherSave.PersonalJson));
    }

    [Theory]
    [InlineData(false, "BASIC*12%", "BASIC*13%", 3000, 3250, "ON", true)]
    [InlineData(true, "BASIC*12%", "BASIC*13%", 4800, 5200, "OFF", false)]
    [InlineData(true, "MIN(BASIC,25000)*12%", "IF(BASIC>25000,25000,BASIC)*13%", 4800, 5200, "OFF", false)]
    [InlineData(null, "BASIC*12%", "BASIC*13%", 4800, 5200, "OFF")]
    [InlineData(null, "MIN(BASIC,25000)*12%", "IF(BASIC>25000,25000,BASIC)*13%", 3000, 3250, "ON")]
    [InlineData(true, "BASIC*12%", "BASIC*13%", 3000, 3250, "ON")]
    [InlineData(false, "MIN(BASIC,25000)*12%", "IF(BASIC>25000,25000,BASIC)*13%", 4800, 5200, "OFF")]
    [InlineData(true, "MIN(BASIC,15000)*12%", "MIN(BASIC,25000)*13%", 1800, 3250, "ON")]
    public void TemplateSwitchPreservesFormulaTextAcrossPayrollRevisionAndPreview(bool? enabled, string employee,
        string employer, int deduction, int benefit, string status, bool? employeeCap = null)
    {
        var personalJson = JsonSerializer.Serialize(new { pfCappingEnabled = employeeCap });
        var policy = Version(1, Start, 25000m, employer: true);
        var period = new PfPolicyPeriod(Start, End, [policy], []);
        foreach (var published in new[] { false, true })
        {
            var row = Build(30, published ? period : null, basic: 40000,
                globalCeilings: published ? null : [new("g", 1, Start, 25000)],
                employeeFormula: employee, employerFormula: employer, pfCappingEnabled: enabled, checkRevision: true, personalJson: personalJson);
            using var json = JsonDocument.Parse(row.DetailsJson);
            var lines = json.RootElement.EnumerateArray().ToDictionary(line => line.GetProperty("Id").GetString()!);
            Assert.Equal(deduction, lines["PF"].GetProperty("amount").GetDecimal());
            Assert.Equal(benefit, lines["EPF_ER"].GetProperty("amount").GetDecimal());
        }

        var request = new PayrollSimulationRequest { ClientId = 11, TemplateId = "1", PayPeriod = "2026-09",
            AnnualCtc = 480000, PayrollDays = 30, PayableDays = 30, PresentDays = 30 };
        var setup = JsonSerializer.Serialize(new
        {
            salaryComponents = new[] {
                new { id = "101", code = "BASIC", category = "Earning", statutoryType = "None", priority = 1 },
                new { id = "109", code = "PF", category = "Deduction", statutoryType = "PF Employee", priority = 2 },
                new { id = "201", code = "EPF_ER", category = "Benefit", statutoryType = "PF Employer", priority = 3 }
            },
            salaryStructures = new[] { new { id = "1", clientId = "11", pfCappingEnabled = enabled, lines = new[] {
                new { componentId = "101", calculationType = "Formula", formula = "40000" },
                new { componentId = "109", calculationType = "Formula", formula = employee },
                new { componentId = "201", calculationType = "Formula", formula = employer }
            } } }
        });
        PayRunRepository.UseEffectiveBasicPayTemplate(request, setup);
        var result = PayRunRepository.SimulateTemplate(request, pfPeriod: period, personalJson: personalJson);
        Assert.True(result.Complete, string.Join(", ", result.Issues));
        Assert.Equal(status, result.PfCappingStatus);
        Assert.Equal(deduction, result.Deductions);
        Assert.Equal(benefit, result.Benefits);
        Assert.Equal(40000m - deduction, result.Net);
        Assert.Equal(employee, request.Snapshot!.Lines[1].Formula);
        Assert.Equal(employer, request.Snapshot.Lines[2].Formula);
        Assert.All(policy.Contributions, rule => Assert.Equal(25000m, rule.MonthlyWageCeiling));
    }

    [Fact]
    public void HalfDayUsesItsActualDateAndPayableDayCapBasis()
    {
        var boundary = new DateOnly(2026, 9, 23);
        var versions = new[] { Version(1, Start, 15000m, "PayableDays"), Version(2, boundary, 25000m, "PayableDays") };
        var result = Calculate(new(Start, End, versions, Days(boundary)), paid: 29.5m);
        Assert.Equal(2070m, result.Contribution);
        Assert.Equal(22m, result.Segments[0].PayableDays); Assert.Equal(7.5m, result.Segments[1].PayableDays);
        var before = Calculate(new(Start, End, versions, Days(boundary.AddDays(-1))), paid: 29.5m);
        Assert.Equal(2090m, before.Contribution);
        Assert.Equal(21.5m, before.Segments[0].PayableDays); Assert.Equal(8m, before.Segments[1].PayableDays);
    }

    [Fact]
    public void CalendarCapUsesCalendarCycleLengthEvenWhenSalaryDivisorIsThirty()
    {
        var first = new DateOnly(2026, 10, 1); var last = new DateOnly(2026, 10, 31);
        Assert.Equal(1800m, Calculate(new(first, last, [Version(1, first)], []), payrollDays: 30, paid: 30).Contribution);
        var days = Enumerable.Range(0, 31).Select(i => new PfPolicyAttendanceDay(first.AddDays(i), i == 30 ? 0 : 1, i == 30 ? "A" : "Present")).ToArray();
        var split = Calculate(new(first, last, [Version(1, first), Version(2, new(2026, 10, 23), 25000m)], days), payrollDays: 30, paid: 30);
        Assert.Equal(decimal.Round((15000m * 22 / 31 + 25000m * 9 / 31) * .12m, 2), split.Contribution);
    }

    [Fact]
    public void AbsentDaysAreZeroAndWeeklyOffOnlyDaysRetainTheirResolvedPayableValues()
    {
        var versions = new[] { Version(1, Start), Version(2, new(2026, 9, 23), 25000m) };
        Assert.Equal(0m, Calculate(new(Start, End, versions, Days(defaultPaid: 0)), paid: 0).Contribution);
        var dates = Days(defaultPaid: 0).Select((d, i) => new PfPolicyAttendanceDay(d.Date, i is 5 or 12 or 19 or 26 ? 1 : 0, i is 5 or 12 or 19 or 26 ? "WO" : "A", "wo-v1")).ToArray();
        Assert.Equal(246.62m, Calculate(new(Start, End, versions, dates), monthlyBase: 15414m, paid: 4m).Contribution);
        Assert.All(Calculate(new(Start, End, versions, dates), monthlyBase: 15414m, paid: 4m).Segments.SelectMany(s => s.Attendance), d => Assert.Equal("wo-v1", d.AttendanceRuleVersionId));
    }

    [Fact]
    public void OneVersionAcceptsMonthlyHalfDaysWithoutInventingDateAllocationOrShift()
    {
        var result = Calculate(new(Start, End, [Version(1, Start, 25000m)], []), monthlyBase: 15414m, paid: 27.5m);
        Assert.Equal(1695.54m, result.Contribution); Assert.Empty(result.Segments[0].Attendance);
    }

    [Fact]
    public void SnapshotHasFrozenInputsAndUnsupportedComponentsStayOnExistingFormulas()
    {
        var version = Version(1, Start, 25000m); version.EdliMonthlyWageCeiling = 15000m;
        var result = Calculate(new(Start, End, [version], []), monthlyBase: 15414m);
        var saved = JsonSerializer.Serialize(result);
        version.Contributions[0].RatePercent = 99;
        Assert.Equal(saved, JsonSerializer.Serialize(result)); Assert.Equal(15000m, result.EdliWages);
        Assert.Null(PfPolicyCalculator.Calculate(new(Start, End, [version], []), "1", "202", "EPS", "EPS", new Dictionary<string, decimal> { ["BASIC"] = 15414 }, 30, 30));
    }

    [Fact]
    public void InvalidDefinitionsAndMetadataFailClearly()
    {
        var request = new SavePfPolicyVersionRequest { SalaryStructureId = "1", Name = "PF", Reason = "change", EffectiveFrom = Start, BaseComponentCode = "BASIC", Contributions = [new() { ComponentId = "109", RatePercent = 12 }] };
        Assert.Contains("choose", PfPolicyCalculator.ValidateDefinition(request)); request.CeilingBasis = "CalendarDays";
        Assert.Null(PfPolicyCalculator.ValidateDefinition(request)); request.Contributions = null!;
        Assert.NotNull(PfPolicyCalculator.ValidateDefinition(request));
        Assert.Throws<InvalidOperationException>(() => PfPolicyCalculator.Calculate(new(Start, End, [Version(1, Start)], []), "1", "109", "CHANGED", "PF Employee", new Dictionary<string, decimal> { ["BASIC"] = 15414 }, 30, 30));
    }

    [Fact]
    public void PayrollKeepsCanonicalLinesSummariesAndUnmappedEsiEps()
    {
        var legacy = Build(30, null, employeeFormula: "MIN(BASIC * PAYABLE_DAYS / PAYROLL_DAYS,15000) * 12%", employerFormula: "MIN(BASIC,15000) * 13%");
        var policy = Build(30, new(Start, End, [Version(1, Start, 25000m, employer: true)], []));
        Assert.Equal(15414m, legacy.GrossPay); Assert.Equal(13498.40m, legacy.NetPay);
        Assert.Equal(15414m, policy.GrossPay); Assert.Equal(13448.72m, policy.NetPay);
        Assert.Equal(1965.28m, policy.StatutoryDeductions); Assert.Equal(0m, policy.OneTimeDeductions);
        using var oldJson = JsonDocument.Parse(legacy.DetailsJson); using var json = JsonDocument.Parse(policy.DetailsJson);
        Assert.False(PayRunRepository.HasPfPolicySnapshot(legacy.DetailsJson)); Assert.True(PayRunRepository.HasPfPolicySnapshot(policy.DetailsJson));
        var oldLines = oldJson.RootElement.EnumerateArray().ToDictionary(x => x.GetProperty("Id").GetString()!);
        var lines = json.RootElement.EnumerateArray().ToDictionary(x => x.GetProperty("Id").GetString()!);
        Assert.Equal(oldLines.Keys.Order(), lines.Keys.Order());
        Assert.Equal(oldLines["ESIC"].GetRawText(), lines["ESIC"].GetRawText()); Assert.Equal(oldLines["EPS"].GetRawText(), lines["EPS"].GetRawText());
        Assert.Equal(2003.82m, lines["EPF_ER"].GetProperty("amount").GetDecimal()); Assert.False(lines["PF"].GetProperty("ProRata").GetBoolean());
        Assert.Equal(policy.NetPay, lines["NET_PAY"].GetProperty("amount").GetDecimal());
        Assert.Equal("PF Employee", lines["PF"].GetProperty("StatutoryType").GetString());
        Assert.Equal(15414m, lines["PF"].GetProperty("pfPolicy").GetProperty("EpfWages").GetDecimal());
    }

    [Fact]
    public void RemovedOrReclassifiedMappedComponentsCannotSilentlyFallBack()
    {
        var period = new PfPolicyPeriod(Start, End, [Version(1, Start)], []);
        Assert.IsType<InvalidOperationException>(Assert.Throws<TargetInvocationException>(() => Build(30, period, removePf: true)).InnerException);
        Assert.IsType<InvalidOperationException>(Assert.Throws<TargetInvocationException>(() => Build(30, period, reclassifyPf: true)).InnerException);
    }

    [Fact]
    public void WeeklyOffPendingAndStaleMonthlyTotalsBlockBeforeFinalPayroll()
    {
        var days = Enumerable.Range(0, 30).Select(i => new WeeklyOffResolvedDay(1, Start.AddDays(i).ToDateTime(TimeOnly.MinValue), "Present", 1, "wo-v1", 1, "Recorded", false, "No shift")).ToArray();
        Assert.Equal("", PayRunRepository.AttendancePolicyError(Start.ToDateTime(TimeOnly.MinValue), End.ToDateTime(TimeOnly.MinValue), days, 30, 30));
        Assert.Contains("does not match", PayRunRepository.AttendancePolicyError(Start.ToDateTime(TimeOnly.MinValue), End.ToDateTime(TimeOnly.MinValue), days, 29, 29));
        days[0] = days[0] with { Pending = true, Status = "WO" };
        Assert.Contains("unresolved", PayRunRepository.AttendancePolicyError(Start.ToDateTime(TimeOnly.MinValue), End.ToDateTime(TimeOnly.MinValue), days, 30, 30));
        Assert.True(PayRunRepository.HasAttendancePolicySnapshot("[{\"Id\":\"GROSS_EARNED\",\"attendancePolicy\":{\"SchemaVersion\":1}}]"));
    }

    [Fact]
    public void BulkSalaryPreviewUsesFullMonthAndSeparatesTemplateInputsFromCalculatedContributions()
    {
        var previews = new Dictionary<int, PayRunRepository.SalaryComponentPreview>();
        var partial = Build(10, null, previews: previews);
        var preview = previews[1];
        Assert.Null(preview.Error);
        Assert.Equal("1", preview.TemplateId);
        Assert.Equal(214380m, preview.AnnualCtc);
        Assert.Equal(15414m, preview.Amounts["101"]);
        Assert.True(partial.GrossPay < preview.Amounts["101"]);
        Assert.Equal(15414m, preview.Inputs["101"]);
        Assert.Single(preview.Inputs);
        Assert.Equal(5, preview.Amounts.Count);
        Assert.Equal(1849.68m, preview.Amounts["109"]);
        Assert.Equal(2003.82m, preview.Amounts["201"]);
    }

    private static PayRunEmployee Build(decimal paid, PfPolicyPeriod? period, bool removePf = false, bool reclassifyPf = false,
        IReadOnlyList<PfWageCeilingVersion>? globalCeilings = null, string personalJson = "{}", int basic = 15414, bool checkRevision = false,
        string employeeFormula = "BASIC * 12%", string employerFormula = "BASIC * 13%", bool? pfCappingEnabled = null,
        Dictionary<int, PayRunRepository.SalaryComponentPreview>? previews = null, int divisor = 30, string roundingMode = "")
    {
        var repo = typeof(PayRunRepository); var sourceType = repo.GetNestedType("PayRunSourceEmployee", BindingFlags.NonPublic)!;
        var source = Activator.CreateInstance(sourceType)!;
        void Set(string name, object value) => sourceType.GetProperty(name)!.SetValue(source, value);
        Set("Id", 1); Set("ClientId", 11); Set("EmployeeCode", "TEST1"); Set("FirstName", "Test"); Set("SalaryStructureId", "1"); Set("AnnualCtc", 214380m); Set("PersonalJson", personalJson);
        if (period is not null) Set("PfPolicyPeriod", period);
        object Component(string id, string code, string category, string type, bool proRata, int priority) => new { id, code, name = code, category, componentRole = category == "Benefit" ? "Employer Contribution" : category == "Deduction" ? "Statutory Deduction" : "Regular Earning", statutoryType = type, proRata, priority, active = true, calculationType = "Formula", formula = "0" };
        object Line(string id, string formula, string proRataOverride = "") => new { componentId = id, calculationType = "Formula", formula, proRataOverride, roundingMode };
        var components = new[] { Component("101", "BASIC", "Earning", "None", true, 10), Component("109", "PF", reclassifyPf ? "Benefit" : "Deduction", "PF Employee", true, 110), Component("110", "ESIC", "Deduction", "ESI Employee", false, 120), Component("201", "EPF_ER", "Benefit", "PF Employer", true, 210), Component("202", "EPS", "Benefit", "EPS", true, 220) };
        string PfFormula(string formula) => checkRevision ? $"IF(SKILL_IS_FIXED, 0, {formula})" : formula;
        var lines = new List<object> { Line("101", basic.ToString(System.Globalization.CultureInfo.InvariantCulture)), Line("110", "BASIC * PAYABLE_DAYS / PAYROLL_DAYS * 0.75%"), Line("201", PfFormula(employerFormula)), Line("202", "BASIC * PAYABLE_DAYS / PAYROLL_DAYS * 3.25%") };
        if (!removePf) lines.Add(Line("109", PfFormula(employeeFormula), "false"));
        var setup = JsonSerializer.Serialize(new { salaryComponents = components, salaryStructures = new[] { new { id = "1", clientId = "11", active = true, annualCtc = "214380", pfCappingEnabled, lines } } });
        const BindingFlags privateStatic = BindingFlags.NonPublic | BindingFlags.Static;
        var parsed = repo.GetMethod("ReadPayrollSetup", privateStatic)!.Invoke(null, [setup])!;
        if (globalCeilings is not null)
        {
            var structures = (System.Collections.IList)parsed.GetType().GetProperty("Structures")!.GetValue(parsed)!;
            var versions = (IReadOnlyList<PfPolicyVersion>)repo.GetMethod("ApplicableGlobalPfVersions", privateStatic)!
                .Invoke(null, [parsed, structures[0], globalCeilings, Start, End, null])!;
            Set("PfPolicyPeriod", new PfPolicyPeriod(Start, End, versions, Days(defaultPaid: paid == 0 ? 0 : 1)));
        }
        var run = (PayRunEmployee)repo.GetMethod("BuildEmployee", privateStatic)!.Invoke(null, [0, source, setup, "2026-09", divisor, paid, paid, Array.Empty<PayrollAdjustment>(), 0m, 0m, 0m, false, "TDS"])!;
        if (checkRevision || previews is not null)
        {
            var revision = ((decimal Ctc, decimal Net, decimal Gross))repo.GetMethod("CalculateRevisionCompensation", privateStatic)!
                .Invoke(null, [source, parsed, new LocationSalaryRulesDocument { ClientId = 11 }, new Dictionary<int, WorkLocation>(), "2026-09", divisor, null, previews])!;
            if (!checkRevision) return run;
            Assert.Equal(run.GrossPay, revision.Gross);
            Assert.Equal(run.NetPay, revision.Net);
            using var details = JsonDocument.Parse(run.DetailsJson);
            var employerBenefits = details.RootElement.EnumerateArray()
                .Where(line => line.GetProperty("Id").GetString() is "EPS" or "EPF_ER").Sum(line => line.GetProperty("amount").GetDecimal());
            Assert.Equal(run.GrossPay + employerBenefits, revision.Ctc);
        }
        return run;
    }
}
