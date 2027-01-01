using System.Reflection;
using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using static Payroll.API.Repositories.PayRunRepository;

namespace Payroll.API.Tests.Services;

public sealed class SalaryProfileTests
{
    private static readonly EmployeeRepository.BulkSalaryRule TdsRule =
        new("123", 42, "", "112", "CUSTOM_TAX", "Withholding", "Fixed Amount", "0");

    [Theory]
    [InlineData(-70)]
    [InlineData(70)]
    public void TdsEditPreservesOtherBasicPayInputsAndAcceptsExplicitZero(long id)
    {
        var employee = new Employee { ClientId = 42, SalaryStructureId = "123", AnnualCtc = 1200000,
            SalaryComponents = new() { ["111"] = 208, ["INITIAL_CTC"] = 84000, ["CUSTOM_TAX"] = 9816.125m } };
        var edit = new SalaryProfileTdsChange(42, id, "123", "112", 9816.125m, 0m);
        EmployeeRepository.SetProfileTds(employee, edit, id, TdsRule, true);
        Assert.Equal(0m, employee.SalaryComponents["112"]);
        Assert.False(employee.SalaryComponents.ContainsKey("CUSTOM_TAX"));
        Assert.Equal(208m, employee.SalaryComponents["111"]);
        Assert.Equal(84000m, employee.SalaryComponents["INITIAL_CTC"]);
        Assert.Equal(1200000m, employee.AnnualCtc);
    }

    [Fact]
    public void TdsEditRejectsStaleProfileExcludedCalculatedAndInvalidAmounts()
    {
        var employee = new Employee { ClientId = 42, SalaryStructureId = "123" };
        var change = new SalaryProfileTdsChange(42, -3, "123", "112", null, 9816.125m);
        void Reject(SalaryProfileTdsChange edit, EmployeeRepository.BulkSalaryRule? rule, bool tds = true) =>
            Assert.Throws<InvalidOperationException>(() => EmployeeRepository.SetProfileTds(employee, edit, -3, rule, tds));
        Reject(change with { ProfileId = -4 }, TdsRule);
        Reject(change with { ClientId = 77 }, TdsRule);
        Reject(change with { TemplateId = "999" }, TdsRule);
        Reject(change with { ComponentId = "111" }, TdsRule);
        Reject(change with { ExpectedAmount = 0 }, TdsRule);
        Reject(change, null);
        Reject(change, TdsRule, false);
        Reject(change, TdsRule with { CalculationType = "Formula", Formula = "BASIC*10%" });
        foreach (var value in new decimal?[] { null, -1, 0.00001m, 1_000_000_001 })
            Reject(change with { Amount = value }, TdsRule);
        employee.PersonalJson = """{"statutoryDeductions":{"112":false}}""";
        Reject(change, TdsRule);
        Assert.Empty(employee.SalaryComponents);
        employee.PersonalJson = "{}";
        EmployeeRepository.SetProfileTds(employee, change, -3, TdsRule, true);
        Assert.Equal(9816.125m, employee.SalaryComponents["112"]);
        Reject(change, TdsRule);
    }

    private static readonly DateTime Start = new(2026, 11, 1);
    private static SalaryProfileCycle November() => new(Start, Start.AddDays(29), [
        new() { Id = 1, EffectiveFrom = Start, EffectiveTo = Start.AddDays(9), AnnualCtc = 360000, SalaryStructureId = "Main" },
        new() { Id = 2, EffectiveFrom = Start.AddDays(10), AnnualCtc = 540000, SalaryStructureId = "Main" }
    ]);

    private static PayrollSimulationRequest Scenario(SalaryProfileCycle profiles)
    {
        var basic = new PayrollReviewComponent("1", "BASIC", "Earning", "Regular Earning", "None",
            "Formula", "MONTHLY_CTC", "MONTHLY_CTC", "", true, true, true, 1, "Fixed Pay");
        var recovery = new PayrollReviewComponent("2", "RECOVERY", "Deduction", "Recovery", "None",
            "Fixed Amount", "200", "200", "", false, true, true, 2, "Fixed Pay");
        return new() { Mode = "Template", ClientId = 42, TemplateId = "Main", PayPeriod = "2026-11",
            PayrollDays = 30, PresentDays = 30, PayableDays = 30, AnnualCtc = 540000, SalaryProfiles = profiles,
            Snapshot = new("Template", 42, "", 0, [basic, recovery], [new("1"),new("2")]) };
    }

    [Fact]
    public void WeightedProfilesRoundOnceAfterCombiningPayableShares()
    {
        var request = Scenario(November());
        var snapshot = request.Snapshot!;
        snapshot.Lines[0] = new("1", Formula: "IF(MONTHLY_CTC < 40000, 300.49, 301.49)", RoundingMode: "TemplateRupee");
        snapshot.Lines[1] = new("2", RoundingMode: "TemplateRupee");
        var result = SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(301m, result.Gross);
        Assert.Equal(101m, result.Net);
    }

    [Theory]
    [InlineData(30, 30, 40000)]
    [InlineData(15, 30, 20000)]
    [InlineData(26, 26, 40000)]
    public void PreviewUsesBothRatesAndOnlyOneMonthlyRecovery(int paid, int divisor, int expected)
    {
        var request = Scenario(November());
        request.PayrollDays = divisor;
        request.PresentDays = request.PayableDays = paid;
        var result = SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(expected, result.Gross);
        Assert.Equal(200m, result.Deductions);
        Assert.Equal(expected - 200, result.Net);
    }

    [Theory]
    [InlineData(true, 40750, "1990-11-15", "BIRTHDAY_MONTH_ELIGIBLE * 750")]
    [InlineData(false, 40000, "1990-11-15", "BIRTHDAY_MONTH_ELIGIBLE * 750")]
    [InlineData(true, 40750, "1990-12-15", "IF(DOB_MONTH = IF(PAYROLL_MONTH = 12, 1, PAYROLL_MONTH + 1), 750, 0)")]
    [InlineData(false, 40000, "1990-12-15", "IF(DOB_MONTH = IF(PAYROLL_MONTH = 12, 1, PAYROLL_MONTH + 1), 750, 0)")]
    public void RegularPayrollPaysBirthdayOnceAcrossBothSalaryProfiles(bool included, int expected, string dob, string formula)
    {
        var type = typeof(PayRunRepository).GetNestedType("PayRunSourceEmployee", BindingFlags.NonPublic)!;
        var source = (Employee)Activator.CreateInstance(type)!;
        source.ClientId = 42; source.Id = 7; source.EmployeeCode = "TEST"; source.SalaryStructureId = "Main"; source.AnnualCtc = 540000;
        type.GetProperty("SalaryProfiles")!.SetValue(source, November());
        type.GetProperty("DateOfBirth")!.SetValue(source, dob);
        source.PersonalJson = included ? "{}" : """{"birthdayAllowanceIncluded":false}""";
        const string setup = """
            {"salaryComponents":[
                {"id":"1","code":"BASIC","category":"Earning","active":true,"calculationType":"Formula","formula":"MONTHLY_CTC","priority":1},
                {"id":"2","code":"GIFT","category":"Benefit","active":true,"statutoryType":"None","proRata":false,"calculationType":"Formula","formula":"GIFT_EXPRESSION","priority":2}],
             "salaryStructures":[{"id":"Main","clientId":"42","active":true,"lines":[{"componentId":"1"},{"componentId":"2"}]}]}
            """;
        var row = (PayRunEmployee)typeof(PayRunRepository).GetMethod("BuildEmployee", BindingFlags.Static | BindingFlags.NonPublic)!
            .Invoke(null, [0,source,setup.Replace("GIFT_EXPRESSION", formula),"2026-11",30,30m,30m,Array.Empty<PayrollAdjustment>(),0m,0m,-1m,false,"TDS"])!;
        Assert.Equal(expected, row.GrossPay);
        Assert.Equal(expected, row.NetPay);
    }

    [Fact]
    public void EmployeeOffStillWeightsTheTwoSalaryProfilesOnce()
    {
        var request = Scenario(November());
        request.PresentDays = request.PayableDays = 15;
        var result = SimulateTemplate(request, personalJson: """{"earningProRata":{"1":{"2026-11":false}}}""");
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(40000m, result.Gross);
        Assert.Equal(200m, result.Deductions);
    }

    [Fact]
    public void EmployeeExclusionWinsOverAmountsInBothSalaryProfiles()
    {
        var cycle = November();
        cycle.Profiles[0].SalaryJson = """{"2":300}""";
        cycle.Profiles[1].SalaryJson = """{"2":600}""";
        var request = Scenario(cycle);
        Assert.Equal(500m, SimulateTemplate(request).Deductions);
        var result = SimulateTemplate(request, personalJson: """{"statutoryDeductions":{"2":false}}""");
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(0m, result.Deductions);
        Assert.Equal(40000m, result.Net);
    }

    private static PayrollSimulationRequest MonthlyTaxScenario(string expression, string method = "Formula")
    {
        var cycle = November();
        cycle.Profiles[0].AnnualCtc = 120000;
        cycle.Profiles[1].AnnualCtc = 192000;
        cycle.Profiles[0].EffectiveTo = Start.AddDays(14);
        cycle.Profiles[1].EffectiveFrom = Start.AddDays(15);
        var request = Scenario(cycle);
        request.Snapshot!.Components[1] = request.Snapshot.Components[1] with
        {
            Code = "LOCAL_TAX", StatutoryType = "Professional Tax", ComponentRole = "Statutory Deduction",
            CalculationType = method, Formula = expression, Value = expression
        };
        return request;
    }

    [Theory]
    [InlineData("IF(BASIC_EARNED>12000,200,0)", "Formula")]
    [InlineData("IF(GROSS_EARNED>12000,200,0)", "Formula")]
    [InlineData("IF(GROSS>12000,200,0)", "Formula")]
    [InlineData("0-12000:0;12000.01+:200", "Slab Based")]
    public void SplitSalaryAssessesOneTaxOnTotalEarnedWages(string expression, string method)
    {
        var request = MonthlyTaxScenario(expression, method);
        var result = SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(13000m, result.Gross);
        Assert.Equal(12800m, result.Net);
        var tax = Assert.Single(result.Lines, l => l.Code == "LOCAL_TAX");
        Assert.Equal(200m, tax.Earned);
        Assert.Contains(13000m, tax.Inputs.Values);
        request.PresentDays = request.PayableDays = 24;
        var shortMonth = SimulateTemplate(request);
        Assert.Equal(10400m, shortMonth.Gross);
        Assert.Equal(0m, shortMonth.Deductions);
    }

    [Fact]
    public void MonthlySlabIncludesLaterEarningsWhileBasicOnlyRuleStillUsesWages()
    {
        var request = MonthlyTaxScenario("0-12000:0;12000.01+:200", "Slab Based");
        request.PresentDays = request.PayableDays = 24;
        var snapshot = request.Snapshot!;
        snapshot.Components.Add(new("3", "ALLOW", "Earning", "Regular Earning", "None",
            "Fixed Amount", "2000", "2000", "", false, true, true, 3, "Fixed Pay"));
        snapshot.Lines.Add(new("3"));
        var result = SimulateTemplate(request);
        Assert.Equal(12400m, result.Gross);
        Assert.Equal(200m, result.Deductions);
        snapshot.Components[1] = snapshot.Components[1] with
            { CalculationType = "Formula", Formula = "IF(BASIC_EARNED>12000,200,0)" };
        Assert.Equal(0m, SimulateTemplate(request).Deductions);
    }

    [Fact]
    public void ProfileTaxUsesOneEarnedBaseForManualAndDatedDaysAndHonoursExclusions()
    {
        var request = MonthlyTaxScenario("IF(BASIC_EARNED>12000,200,0)");
        var cycle = request.SalaryProfiles!;
        request.PresentDays = request.PayableDays = 28;
        request.SalaryProfiles = cycle with { SalarySplit = new([
            new("1", new(2026,11,1), new(2026,11,15), 15),
            new("2", new(2026,11,16), new(2026,11,30), 13)]) };
        Assert.Equal(0m, SimulateTemplate(request).Deductions);
        request.SalaryProfiles = request.SalaryProfiles with {
            Recorded = Enumerable.Range(2, 28).ToDictionary(i => DateOnly.FromDateTime(Start.AddDays(i)), _ => 1m)
        };
        Assert.Equal(200m, SimulateTemplate(request).Deductions);
        Assert.Equal(0m, SimulateTemplate(request, personalJson: """{"statutoryDeductions":{"2":false}}""").Deductions);
    }

    [Fact]
    public void ProfileWelfareRulesUseCombinedEarningsAndRetainDeductionMonths()
    {
        var request = MonthlyTaxScenario("IF(PAYROLL_MONTH=11,IF(BASIC_EARNED>12000,6,0),0)");
        var snapshot = request.Snapshot!;
        snapshot.Components[1] = snapshot.Components[1] with { Code = "FUND", StatutoryType = "LWF Employee" };
        snapshot.Components.Add(snapshot.Components[1] with { Id = "3", Code = "FUND_ER", Category = "Benefit",
            StatutoryType = "LWF Employer", Formula = "FUND*2", Priority = 3 });
        snapshot.Lines.Add(new("3"));
        var result = SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(6m, result.Deductions);
        Assert.Equal(12m, result.Lines.Single(l => l.Code == "FUND_ER").Earned);
        request.PayPeriod = "2026-12";
        Assert.Equal(0m, SimulateTemplate(request).Deductions);
    }

    [Fact]
    public void SplitEsicRoundsCombinedWagesOnlyForConsistentCoverage()
    {
        var request = MonthlyTaxScenario("ROUND(BASIC*0.75%,0)");
        var snapshot = request.Snapshot!;
        snapshot.Components[1] = snapshot.Components[1] with { Code = "ESIC", StatutoryType = "ESI Employee" };
        snapshot.Components.Add(snapshot.Components[1] with { Id = "3", Code = "ESIC_ER", Category = "Benefit",
            StatutoryType = "ESI Employer", Formula = "ROUND(BASIC*3.25%,0)", Priority = 3 });
        snapshot.Lines.Add(new("3"));
        var result = SimulateTemplate(request, esicPolicy: new(true, 21000));
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(98m, result.Deductions);
        Assert.Equal(423m, result.Benefits);
        Assert.Equal(37.5m, SimulateTemplate(request, esicPolicy: new(true, 12000)).Deductions);
    }

    [Fact]
    public void SingleProfileAndManualTaxAmountsKeepTheirExistingBehaviour()
    {
        var request = MonthlyTaxScenario("0");
        foreach (var profile in request.SalaryProfiles!.Profiles) profile.SalaryJson = """{"2":75}""";
        Assert.Equal(75m, SimulateTemplate(request).Deductions);
        request = MonthlyTaxScenario("IF(BASIC_EARNED>12000,200,0)");
        request.SalaryProfiles = null;
        request.AnnualCtc = 120000;
        Assert.Equal(0m, SimulateTemplate(request).Deductions);
        request.AnnualCtc = 192000;
        Assert.Equal(200m, SimulateTemplate(request).Deductions);
    }

    [Fact]
    public void RegularPayrollUsesTheSameMonthlyTaxAsPreview()
    {
        var request = MonthlyTaxScenario("IF(BASIC_EARNED>12000,200,0)");
        var type = typeof(PayRunRepository).GetNestedType("PayRunSourceEmployee", BindingFlags.NonPublic)!;
        var source = (Employee)Activator.CreateInstance(type)!;
        source.ClientId = 42; source.Id = 7; source.EmployeeCode = "TEST"; source.SalaryStructureId = "Main"; source.AnnualCtc = 192000;
        type.GetProperty("SalaryProfiles")!.SetValue(source, request.SalaryProfiles);
        const string setup = """
            {"salaryComponents":[
              {"id":"1","code":"BASIC","category":"Earning","active":true,"proRata":true,"calculationType":"Formula","formula":"MONTHLY_CTC","priority":1},
              {"id":"2","code":"LOCAL_TAX","category":"Deduction","statutoryType":"Professional Tax","active":true,"proRata":false,"calculationType":"Formula","formula":"IF(BASIC_EARNED>12000,200,0)","priority":2}],
             "salaryStructures":[{"id":"Main","clientId":"42","active":true,"lines":[{"componentId":"1"},{"componentId":"2"}]}]}
            """;
        var row = (PayRunEmployee)typeof(PayRunRepository).GetMethod("BuildEmployee", BindingFlags.Static | BindingFlags.NonPublic)!
            .Invoke(null, [0,source,setup,"2026-11",30,30m,30m,Array.Empty<PayrollAdjustment>(),0m,0m,-1m,false,"TDS"])!;
        Assert.Equal(12800m, row.NetPay);
        Assert.Equal(row.NetPay, SimulateTemplate(request).Net);
    }

    private static MonthlySalarySplit Split(decimal first, decimal second) => new([
        new("1", new(2026, 11, 1), new(2026, 11, 10), first),
        new("2", new(2026, 11, 11), new(2026, 11, 30), second)
    ]);

    [Fact]
    public void MonthlySplitUsesExactDaysAcrossCalendarMonthsAndDoesNotRepeatDeductions()
    {
        var cycle = new SalaryProfileCycle(new(2026, 10, 21), new(2026, 11, 20), [
            new() { Id = 11, EffectiveFrom = new(2025, 1, 1), EffectiveTo = new(2026, 10, 31), AnnualCtc = 210000, SalaryStructureId = "Main" },
            new() { Id = 22, EffectiveFrom = new(2026, 11, 1), AnnualCtc = 231000, SalaryStructureId = "Main" }
        ], SalarySplit: new([
            new("11", new(2026, 10, 21), new(2026, 10, 31), 11),
            new("22", new(2026, 11, 1), new(2026, 11, 20), 18.5m)
        ]));
        var request = Scenario(cycle);
        request.PayrollDays = 31;
        request.PresentDays = request.PayableDays = 29.5m;
        var result = SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(17697.58m, result.Gross);
        Assert.Equal(17497.58m, result.Net);
        request.PresentDays = request.PayableDays = 31;
        Assert.Equal(18629.03m, SimulateTemplate(request).Gross);
    }

    [Fact]
    public void SavedManualSplitIsScopedAndCheckedAgainstCurrentDates()
    {
        var doc = new ManualLocationAttendanceDocument { SalarySplits = { [4] = Split(10, 19.5m), [7] = Split(9.5m, 20) } };
        var copy = JsonSerializer.Deserialize<ManualLocationAttendanceDocument>(JsonSerializer.Serialize(doc))!;
        ManualLocationAttendance.SelectPayrollEmployees(copy, [4]);
        var saved = Assert.Single(copy.SalarySplits).Value;
        var periods = Split(0, 0).Rows;
        var view = SalarySplitRules.View(periods, 29.5m, new Dictionary<DateOnly, decimal>(), saved, 2, false);
        Assert.True(view.Saved && !view.NeedsReview && !view.Automatic);
        Assert.Equal(19.5m, view.Rows[1].PayableDays);
        Assert.Throws<InvalidOperationException>(() => SalarySplitRules.Validate(periods, saved.Rows, 29));
        Assert.Throws<InvalidOperationException>(() => SalarySplitRules.Validate(periods, Split(-1, 2).Rows, 1));
        Assert.Throws<InvalidOperationException>(() => SalarySplitRules.Validate(periods, Split(10.5m, 19).Rows, 29.5m, false));
        Assert.Throws<InvalidOperationException>(() => SalarySplitRules.Validate(periods, Split(9.999m, 19.501m).Rows, 29.5m));
        Assert.Throws<InvalidOperationException>(() => SalarySplitRules.Validate(periods, [saved.Rows[0], saved.Rows[0]], 20));
        var edited = November() with { SalarySplit = saved, SplitPayable = 29 };
        Assert.Throws<InvalidOperationException>(() => SalaryShares(edited, null, 29));
        Assert.Equal(10m / 30m, SalaryShares(edited, null, 29.5m)[0].Weight);
        saved.Rows[1] = saved.Rows[1] with { ProfileId = "3" };
        Assert.Throws<InvalidOperationException>(() => SalaryShares(November() with { SalarySplit = saved }, null, 29.5m));
    }

    [Fact]
    public void ScheduledDailyAttendanceExcludesNonWorkingDaysBeforeWeightingProfiles()
    {
        var dates = Enumerable.Range(0, 30).Select(i => Start.AddDays(i)).ToArray();
        var cycle = November() with {
            Recorded = dates.ToDictionary(d => DateOnly.FromDateTime(d), _ => 1m),
            ScheduledDates = dates.Skip(4).ToHashSet()
        };
        var shares = SalaryShares(cycle, null, 26);
        Assert.Equal(6m / 26m, shares[0].Weight);
        Assert.Equal(20m / 26m, shares[1].Weight);
    }

    [Fact]
    public void RecordedHalfDayReducesOnlyItsOwnSalaryProfile()
    {
        var days = Enumerable.Range(0,30).Select(i => new PayrollAttendanceDaySnapshot(DateOnly.FromDateTime(Start.AddDays(i)),
            "P", i == 0 ? 0.5m : 1m, null, null, "", "", "", null, null)).ToList();
        var cycle = November() with { Attendance = new(1, days[0].Date, days[^1].Date, "Daily", [], days), SalarySplit = Split(10, 19.5m) };
        var auto = SalarySplitRules.View(Split(0, 0).Rows, 29.5m, days.ToDictionary(d => d.Date, d => d.PayableValue), cycle.SalarySplit, 1, true);
        Assert.True(auto.Automatic);
        Assert.Equal(9.5m, auto.Rows[0].PayableDays);
        var request = Scenario(cycle);
        request.PresentDays = request.PayableDays = 29.5m;
        Assert.Equal(39500m, SimulateTemplate(request).Gross);
    }

    [Fact]
    public void RegularRunRecalculatesStoredFormulaResultsWhenBasicPayExcludesDeductions()
    {
        var type = typeof(PayRunRepository).GetNestedType("PayRunSourceEmployee", BindingFlags.NonPublic)!;
        var source = (Employee)Activator.CreateInstance(type)!;
        source.ClientId = 42; source.Id = 7; source.EmployeeCode = "TEST"; source.SalaryStructureId = "Main"; source.AnnualCtc = 540000;
        source.PersonalJson = """{"pfApplicable":false,"statutoryDeductions":{"3":false},"recovery":500}""";
        source.SalaryJson = """{"1":30000,"2":3600,"3":500,"4":10900}""";
        const string setup = """
            {"salaryComponents":[
              {"id":"1","code":"BASIC","category":"Earning","active":true,"proRata":true,"calculationType":"Fixed Amount","value":"0","priority":1},
              {"id":"2","code":"EPF_ER","category":"Benefit","active":true,"statutoryType":"PF Employer","calculationType":"Formula","formula":"BASIC * 12%","priority":2},
              {"id":"3","code":"RECOVERY","category":"Deduction","active":true,"calculationType":"Fixed Amount","value":"500","priority":3},
              {"id":"4","code":"SPECIAL","category":"Earning","active":true,"proRata":true,"calculationType":"Formula","formula":"MONTHLY_CTC - BASIC - EPF_ER - RECOVERY","priority":4}],
             "salaryStructures":[{"id":"Main","clientId":"42","active":true,"lines":[{"componentId":"1"},{"componentId":"2"},{"componentId":"3"},{"componentId":"4"}]}]}
            """;
        var row = (PayRunEmployee)typeof(PayRunRepository).GetMethod("BuildEmployee", BindingFlags.Static | BindingFlags.NonPublic)!
            .Invoke(null, [0,source,setup,"2026-11",30,15m,15m,Array.Empty<PayrollAdjustment>(),0m,0m,-1m,false,"TDS"])!;
        Assert.Equal(22500m, row.GrossPay);
        Assert.Equal(row.GrossPay, row.NetPay);
    }

    [Theory]
    [InlineData(30, 38000)]
    [InlineData(29.5, 37250)]
    [InlineData(10, 8000)]
    public void RegularRunUsesEachProfilesTemplateAndFixedInputs(decimal paid, decimal expected)
    {
        var cycle = November() with { SalarySplit = paid == 30 ? null : Split(10, paid - 10) };
        cycle.Profiles[0].SalaryStructureId = "Old";
        cycle.Profiles[0].SalaryJson = """{"1":24000}""";
        var type = typeof(PayRunRepository).GetNestedType("PayRunSourceEmployee", BindingFlags.NonPublic)!;
        var source = (Employee)Activator.CreateInstance(type)!;
        source.ClientId = 42; source.Id = 7; source.EmployeeCode = "TEST"; source.SalaryStructureId = "Main"; source.AnnualCtc = 540000;
        type.GetProperty("SalaryProfiles")!.SetValue(source, cycle);
        const string setup = """
            {"salaryComponents":[{"id":"1","code":"BASIC","name":"Basic","category":"Earning","active":true,"proRata":true,
                "calculationType":"Fixed Amount","statutoryType":"None","value":"0","priority":1,"payType":"Fixed Pay"}],
             "salaryStructures":[{"id":"Old","clientId":"42","active":true,"lines":[{"componentId":"1","value":"0"}]},
                {"id":"Main","clientId":"42","active":true,"lines":[{"componentId":"1","calculationType":"Formula","formula":"MONTHLY_CTC"}]}]}
            """;
        var row = (PayRunEmployee)typeof(PayRunRepository).GetMethod("BuildEmployee", BindingFlags.Static | BindingFlags.NonPublic)!
            .Invoke(null, [0,source,setup,"2026-11",30,paid,paid,Array.Empty<PayrollAdjustment>(),0m,0m,-1m,false,"TDS"])!;
        Assert.Equal(expected, row.GrossPay);
        Assert.Equal(row.GrossPay, row.NetPay);
        using var details = JsonDocument.Parse(row.DetailsJson);
        Assert.Single(details.RootElement.EnumerateArray(), line => line.GetProperty("Id").GetString() == "BASIC");
    }

    [Fact]
    public void EntryDatesAreInclusiveAndInvalidLegacyRowsNeverContribute()
    {
        var cycle = November();
        cycle.Profiles.Add(new() { EffectiveFrom = Start.AddDays(7), EffectiveTo = Start.AddDays(6) });
        Assert.Equal(2, SalaryShares(cycle, null, 30).Count);
        cycle.Profiles[0].EffectiveTo = Start.AddDays(10);
        Assert.Throws<InvalidOperationException>(() => SalaryShares(cycle, null, 30));
        cycle.Profiles[0].EffectiveTo = Start.AddDays(8);
        Assert.Throws<InvalidOperationException>(() => SalaryShares(cycle, null, 30));
    }

    [Fact]
    public void CutoffCycleIncludesPreviousMonthAndDoesNotDoubleProrateJoiners()
    {
        var cycle = November() with { Start = new(2026,10,26), End = new(2026,11,25) };
        cycle.Profiles[0].EffectiveFrom = cycle.Start;
        var shares = SalaryShares(cycle, null, 26);
        Assert.Equal(16m / 31, shares[0].Weight);
        Assert.Equal(15m / 31, shares[1].Weight);
        cycle.Profiles.RemoveAt(0);
        Assert.Equal(1m, Assert.Single(SalaryShares(cycle, null, 15)).Weight);
    }

    [Theory]
    [InlineData("MIN(BASIC,25000)*12%", 3000)]
    [InlineData("IF(BASIC>25000,3000,BASIC*12%)", 3000)]
    [InlineData("BASIC*12%", 4000)]
    public void TemplateCapIsAppliedOnceToCombinedWage(string formula, int expected)
    {
        var cycle = November();
        cycle.Profiles[0].AnnualCtc = 120000;
        var request = Scenario(cycle);
        request.Snapshot!.Components.Add(new("3", "PF", "Deduction", "Statutory Deduction", "PF Employee",
            "Formula", formula, formula, "", false, false, true, 3, "Fixed Pay"));
        request.Snapshot.Lines.Add(new("3"));
        var period = new PfPolicyPeriod(new(2026,11,1), new(2026,11,30), [new() {
            ClientId = 42, SalaryStructureId = "Main", BaseComponentCode = "BASIC", CeilingBasis = "CalendarDays", EffectiveFrom = new(2026,1,1),
            Contributions = [new() { ComponentId = "3", ComponentCode = "PF", StatutoryType = "PF Employee", RatePercent = 12, MonthlyWageCeiling = 15000 }]
        }], []);
        var result = SimulateTemplate(request, pfPeriod: period);
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(expected, result.Lines.Single(line => line.Code == "PF").Earned);
    }

    [Fact]
    public void TemplateChangeUsesEachTemplatesOwnPfRate()
    {
        var cycle = November();
        cycle.Profiles[0].SalaryStructureId = "Old";
        PfPolicyVersion Rule(string id, decimal rate) => new() {
            Id = id, SalaryStructureId = id, Status = "Published", BaseComponentCode = "BASIC",
            CeilingBasis = "CalendarDays", EffectiveFrom = new(2026,1,1),
            Contributions = [new() { ComponentId = "3", ComponentCode = "PF", StatutoryType = "PF Employee", RatePercent = rate }]
        };
        var request = Scenario(cycle with {
            PfRules = new([Rule("Old", 10)], []),
            SetupJson = """
                {"salaryStructures":[{"id":"Old","clientId":"42","active":true,"lines":[
                 {"componentId":"1","calculationType":"Formula","formula":"MONTHLY_CTC"},
                 {"componentId":"3","calculationType":"Formula","formula":"BASIC * 10%"}]}]}
                """
        });
        request.Snapshot!.Components.Add(new("3", "PF", "Deduction", "Statutory Deduction", "PF Employee",
            "Formula", "BASIC*12%", "BASIC*12%", "", false, false, true, 3, "Fixed Pay"));
        request.Snapshot.Lines.Add(new("3"));
        var result = SimulateTemplate(request, pfPeriod: new(new(2026,11,1), new(2026,11,30), [Rule("Main", 12)], []));
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(40000m, result.Gross);
        Assert.Equal(4600m, result.Lines.Single(line => line.Code == "PF").Earned);
    }

    [Fact]
    public void AddingClosesOnlyTheOpenPredecessorAndEditingRejectsOverlaps()
    {
        var old = new EmployeeRepository.ClosedSalaryHistoryRow { Id = 1, EffectiveFrom = Start };
        var request = new SalaryProfileRequest(42, null, Start.AddDays(10), null, "123", 540000, [], null);
        Assert.Same(old, EmployeeRepository.ValidateSalaryProfile(request, [old]));
        Assert.Throws<InvalidOperationException>(() => EmployeeRepository.ValidateSalaryProfile(request with { EffectiveTo = Start }, [old]));
        Assert.Throws<InvalidOperationException>(() => EmployeeRepository.ValidateSalaryProfile(request with { EffectiveFrom = Start }, [old]));
        Assert.Null(EmployeeRepository.ValidateSalaryProfile(request with { Id = 1 }, [old]));
        Assert.Throws<InvalidOperationException>(() => EmployeeRepository.ValidateSalaryProfile(request with { Id = 2 }, [old]));
    }
}
