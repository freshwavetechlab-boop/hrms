using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class PayrollSimulationTests
{
    private static PayrollReviewComponent Wage(string value = "15414") => new("1", "WAGES", "Earning", "Regular Earning", "None", "Fixed Amount", value, "", "", true, true, true, 100, "Fixed Pay");
    private static PayrollReviewComponent Deduction(string formula = "MIN(WAGES_EARNED,15000)*12%") => new("2", "EPF", "Deduction", "Statutory Deduction", "PF Employee", "Formula", "", formula, "", false, false, true, 1, "Fixed Pay");
    private static PayrollSimulationRequest Request(params PayrollReviewComponent[] components) => new()
    {
        ClientId = 11, TemplateId = "1", PayrollDays = 30, PresentDays = 14, PayableDays = 14, AnnualCtc = 184968,
        Snapshot = new("Template", 11, "", 184968, components.ToList(), components.Select(c => new PayrollReviewLine(c.Id)).ToList())
    };

    [Theory]
    [InlineData("TemplateRupee", "64.50", 65)]
    [InlineData("TemplateRupee", "65.40", 65)]
    [InlineData("TemplateRupee", "65.499", 65)]
    [InlineData("TemplateRupee", "65.50", 66)]
    [InlineData("TemplateRupee", "65.90", 66)]
    [InlineData("TemplatePaise", "65.405", 65.41)]
    [InlineData("", "65.405", 65.40)]
    public void TemplateAndAdvisorRoundTheSameWay(string mode, string amount, decimal expected)
    {
        var request = Request(Wage(amount));
        request.PresentDays = request.PayableDays = 30;
        request.Snapshot!.Lines[0] = new("1", RoundingMode: mode);
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        Assert.Equal(expected, result.Net);
        Assert.Equal(expected, Assert.Single(PayRunRepository.PreviewAdvisorTemplate(request.Snapshot, 30, 30)).Earned);
    }

    [Fact]
    public void RoundingUsesUnroundedProrationThenExposesPostedAmountToDependents()
    {
        var request = Request(Wage("100.50"), Deduction("WAGES_EARNED * 50%"));
        request.PresentDays = request.PayableDays = 15;
        request.Snapshot!.Lines[0] = new("1", RoundingMode: "TemplateRupee");
        request.Snapshot.Lines[1] = new("2", RoundingMode: "TemplateRupee");
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete);
        Assert.Equal(101m, result.Lines.Single(l => l.Code == "WAGES").Monthly);
        Assert.Equal(50m, result.Gross);
        Assert.Equal(25m, result.Net);
    }

    [Fact]
    public void SplitLocationDoesNotRoundUpTheSameHalfRupeeTwice()
    {
        var request = Request(Wage("65"));
        request.PayPeriod = "2026-11";
        request.PresentDays = request.PayableDays = 30;
        request.Snapshot!.Lines[0] = new("1", RoundingMode: "TemplateRupee");
        request.LocationInputs = [new(1, 15, 15), new(2, 15, 15)];
        var sites = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 11, Name = $"Site {id}" });
        var result = PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, sites);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        Assert.Equal(65m, result.Net);
        Assert.Equal(new decimal[] { 33, 32 }, Assert.Single(result.Lines).LocationParts!.Select(p => p.Earned));
    }

    [Theory]
    [InlineData(false, false, 15000, 20000)]
    [InlineData(false, true, 15000, 20975)]
    [InlineData(true, false, 15000, 20000)]
    [InlineData(true, true, 25000, 20975)]
    public void MonthlyPfInputsUseEmployeeInclusionAndFullCeilingBeforeProration(bool split, bool off, int cap, int basic)
    {
        var request = Request(Wage() with { CalculationType = "Formula", Value = "",
            Formula = "(MONTHLY_CTC - IF(PF_INCLUDED, ROUND(MIN(MONTHLY_CTC / 2.13, PF_MONTHLY_CEILING) * 13%, 0), 0)) / 2" });
        request.PayPeriod = "2026-07";
        request.AnnualCtc = 41950 * 12;
        request.PfFormulaCeiling = cap;
        request.PresentDays = request.PayableDays = 15;
        var personal = off ? """{"pfApplicable":false}""" : """{"pfCappingEnabled":false}""";
        var sites = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 11, Name = $"Site {id}" });
        if (split) request.LocationInputs = [new(1, 5, 5), new(2, 10, 10)];
        var result = split
            ? PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, sites, personalJson: personal)
            : PayRunRepository.SimulateTemplate(request, personalJson: personal);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
        Assert.Equal(off ? 0m : 1m, Assert.Single(result.Inputs, i => i.Name == "PF_INCLUDED").Value);
        Assert.Equal((decimal)cap, Assert.Single(result.Inputs, i => i.Name == "PF_MONTHLY_CEILING").Value);
        Assert.Equal(basic / 2m, result.Net);
    }

    [Fact]
    public void MonthlyPfCeilingSelectsLastEffectiveRateAndDoesNotInventMissingRates()
    {
        PfWageCeilingVersion[] history = [new("2", 2, new(2026, 9, 17), 25000), new("1", 1, new(2026, 4, 1), 15000)];
        Assert.Null(PayRunRepository.MonthlyPfCeiling(history, "2026-03"));
        Assert.Equal(15000m, PayRunRepository.MonthlyPfCeiling(history, "2026-07"));
        Assert.Equal(25000m, PayRunRepository.MonthlyPfCeiling(history, "2026-09"));
        var request = Request(Wage() with { CalculationType = "Formula", Value = "", Formula = "PF_MONTHLY_CEILING" });
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.False(result.Complete);
        Assert.Contains(result.Issues, issue => issue.Message.Contains("PF_MONTHLY_CEILING"));
    }

    [Theory]
    [InlineData("2000-02-29", "2026-02", 1)]
    [InlineData("2000-02-29", "2026-03", 0)]
    [InlineData("2001-02-29", "2026-02", 0)]
    [InlineData(null, "2026-02", 0)]
    public void BirthdayFlagUsesPayrollMonthInTemplateAndLocationPreview(string? dob, string period, int eligible)
    {
        var request = Request(Wage() with { CalculationType = "Formula", Formula = "IF(BIRTHDAY_MONTH_ELIGIBLE, 300, 0)" });
        request.DateOfBirth = dob;
        request.PayPeriod = period;
        var template = PayRunRepository.SimulateTemplate(request);
        request.LocationInputs = [new(1, 7, 7), new(2, 7, 7)];
        var sites = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 11, Name = $"Site {id}" });
        var locations = PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, sites);
        foreach (var result in new[] { template, locations })
        {
            Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
            Assert.Equal(eligible, Assert.Single(result.Inputs, input => input.Name == "BIRTHDAY_MONTH_ELIGIBLE").Value);
            Assert.Equal(eligible * 140m, result.Net);
        }
    }

    [Theory]
    [InlineData("2026-11", null, 750)]
    [InlineData("2026-11", false, 0)]
    [InlineData("2026-11", true, 750)]
    [InlineData("2026-10", true, 0)]
    [InlineData("2026-12", null, 0)]
    public void BirthdayAllowanceUsesProfileAndIsOneCashEarningAcrossSites(string period, bool? include, int expected)
    {
        var request = Request(Wage("0") with { Category = "Benefit", Code = "CUSTOM_GIFT",
            CalculationType = "Formula", Formula = "BIRTHDAY_MONTH_ELIGIBLE * 750", ProRata = false });
        request.DateOfBirth = "1990-11-18";
        request.PayPeriod = period;
        var employee = new Employee { PersonalJson = "{}" };
        PayrollDataTableStore.SetEmployeeStatutoryCoverage(employee, include.HasValue ? """{"birthdayAllowanceIncluded":false}""" : "{}", null,
            birthdayAllowanceIncluded: include);
        var template = PayRunRepository.SimulateTemplate(request, personalJson: employee.PersonalJson);
        request.LocationInputs = [new(1, 7, 7), new(2, 7, 7)];
        var sites = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 11, Name = $"Site {id}" });
        var split = PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, sites, personalJson: employee.PersonalJson);
        foreach (var result in new[] { template, split })
        {
            Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
            Assert.Equal("Earning", Assert.Single(result.Lines).Category);
            Assert.Equal(expected, result.Gross);
            Assert.Equal(expected, result.Net);
            Assert.Equal(0, result.Benefits);
        }
    }

    private const string AdvanceGift = "IF(DOB_MONTH = IF(PAYROLL_MONTH = 12, 1, PAYROLL_MONTH + 1), 750, 0)";
    private const string CurrentGift = "IF(DOB_MONTH = PAYROLL_MONTH, 750, 0)";

    [Theory]
    [InlineData(AdvanceGift, "2000-12-21", "2026-11", true, 750)]
    [InlineData(AdvanceGift, "2000-11-21", "2026-11", true, 0)]
    [InlineData(AdvanceGift, "2000-01-01", "2026-12", true, 750)]
    [InlineData(AdvanceGift, "2000-12-21", "2026-11", false, 0)]
    [InlineData(AdvanceGift, null, "2026-11", true, 0)]
    [InlineData(CurrentGift, "2000-11-21", "2026-11", true, 750)]
    [InlineData(CurrentGift, "2000-11-21", "2026-11", false, 0)]
    [InlineData(CurrentGift, "2000-12-21", "2026-11", true, 0)]
    [InlineData(CurrentGift, "bad", "2026-11", true, 0)]
    public void MonthTokensWorkForEmployeeAndSplitPreview(string formula, string? dob, string period, bool included, int expected)
    {
        var request = Request(Wage("0") with { Category = "Benefit", Code = "GIFT",
            CalculationType = "Formula", Formula = formula, ProRata = false });
        request.DateOfBirth = dob;
        request.PayPeriod = period;
        var personal = included ? "{}" : """{"birthdayAllowanceIncluded":false}""";
        var template = PayRunRepository.SimulateTemplate(request, personalJson: personal);
        request.LocationInputs = [new(1, 7, 7), new(2, 7, 7)];
        var sites = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 11, Name = $"Site {id}" });
        var split = PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, sites, personalJson: personal);
        foreach (var result in new[] { template, split })
        {
            Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
            Assert.Equal(DateOnly.TryParse(dob, out var date) ? date.Month : 0, Assert.Single(result.Inputs, i => i.Name == "DOB_MONTH").Value);
            Assert.Equal(int.Parse(period[5..]), Assert.Single(result.Inputs, i => i.Name == "PAYROLL_MONTH").Value);
            Assert.Equal("Earning", Assert.Single(result.Lines).Category);
            Assert.Equal(expected, result.Net);
        }
    }

    [Fact]
    public void StoredEsicExclusionOverridesBothConfiguredAmounts()
    {
        var employeeEsic = Deduction("WAGES_EARNED*0.75%") with { Code = "CUSTOM_ESIC", StatutoryType = "ESI Employee" };
        var employerEsic = Deduction("WAGES_EARNED*3.25%") with { Id = "3", Code = "CUSTOM_ESIC_ER", Category = "Benefit", StatutoryType = "ESI Employer" };
        var included = PayRunRepository.SimulateTemplate(Request(Wage(), employeeEsic, employerEsic));
        Assert.True(included.Complete);
        Assert.All(included.Lines.Where(line => line.ComponentId is "2" or "3"), line => Assert.True(line.Earned > 0));

        var excluded = PayRunRepository.SimulateTemplate(Request(Wage(), employeeEsic, employerEsic),
            personalJson: """{"statutoryDeductions":{"2":false}}""");
        Assert.True(excluded.Complete);
        Assert.Equal(excluded.Gross, excluded.Net);
        Assert.Equal(0, excluded.Benefits);
        Assert.Equal(2, excluded.Lines.Count(line => line.Source == EmployeeStatutorySelections.ExclusionSource && line.Earned == 0));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public void MonthlyPfReferencesUseTheFullCappedWageAndOnlyProrateTheAllowanceOnce(bool split, bool off)
    {
        var basic = Wage("40000") with { Code = "BASIC", Priority = 1 };
        var pf = Deduction("BASIC_MONTHLY * 12%") with { Code = "PF", Priority = 2 };
        var employer = pf with { Id = "3", Code = "EPF_ER", Category = "Benefit", StatutoryType = "PF Employer", Priority = 3 };
        var fee = employer with { Id = "4", Code = "EPF_ADMIN", StatutoryType = "None", Formula = "ROUND(EPF_ER / 24, 0)", Priority = 4 };
        var allowance = basic with { Id = "6", Code = "SPECIAL", CalculationType = "Formula", Value = "",
            Formula = "MONTHLY_CTC - BASIC - EPF_ER_MONTHLY - EPF_ADMIN_MONTHLY - EPF_EDLI_MONTHLY" };
        var request = Request(basic, allowance, pf, employer, fee, fee with { Id = "5", Code = "EPF_EDLI" });
        request.PayPeriod = "2026-11";
        request.PresentDays = request.PayableDays = 15;
        request.AnnualCtc = 48000 * 12;
        var version = new PfPolicyVersion { EffectiveFrom = new(2026, 11, 1), BaseComponentCode = "BASIC", CeilingBasis = "CalendarDays",
            Contributions = [
                new() { ComponentId = "2", ComponentCode = "PF", StatutoryType = "PF Employee", RatePercent = 12, MonthlyWageCeiling = 25000 },
                new() { ComponentId = "3", ComponentCode = "EPF_ER", StatutoryType = "PF Employer", RatePercent = 12, MonthlyWageCeiling = 25000 }
            ] };
        var period = new PfPolicyPeriod(new(2026, 11, 1), new(2026, 11, 30), [version], []);
        var saved = off ? """{"pfApplicable":false}""" : "{}";
        var sites = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 11, Name = $"Site {id}", State = "Delhi" });
        if (split) request.LocationInputs = [new(1, 5, 5), new(2, 10, 10)];
        var result = split
            ? PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, sites, period, personalJson: saved, splitSetupJson: "{}")
            : PayRunRepository.SimulateTemplate(request, pfPeriod: period, personalJson: saved);
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        decimal Earned(string code) => result.Lines.Single(line => line.Code == code).Earned;
        Assert.Equal(off ? 0m : 2400m, Earned("PF"));
        Assert.Equal(off ? 0m : 2400m, Earned("EPF_ER"));
        Assert.Equal(off ? 0m : 100m, Earned("EPF_ADMIN"));
        Assert.Equal(off ? 0m : 100m, Earned("EPF_EDLI"));
        Assert.Equal(off ? 4000m : 2375m, Earned("SPECIAL"));
        Assert.Equal(off ? 24000m : 19975m, result.Net);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void EmployeeCappingUsesStatutoryTypesAcrossSitesWithoutChangingTheNextPreview(bool split)
    {
        var wages = Wage("40000") with { Priority = 1 };
        var employee = Deduction("WAGES*12%") with { Id = "87", Code = "STAFF_SHARE", Priority = 2 };
        var company = employee with { Id = "99", Code = "CO_SHARE", Category = "Benefit", StatutoryType = "PF Employer", Priority = 3 };
        var version = new PfPolicyVersion { ClientId = 11, EffectiveFrom = new(2026, 11, 1), BaseComponentCode = "WAGES", CeilingBasis = "CalendarDays",
            Contributions = [new() { ComponentId = "87", ComponentCode = "STAFF_SHARE", StatutoryType = "PF Employee", RatePercent = 12, MonthlyWageCeiling = 25000 },
                new() { ComponentId = "99", ComponentCode = "CO_SHARE", StatutoryType = "PF Employer", RatePercent = 12, MonthlyWageCeiling = 25000 }] };
        var period = new PfPolicyPeriod(new(2026, 11, 1), new(2026, 11, 30), [version], []);
        var sites = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 11, Name = $"Site {id}", State = "Delhi" });
        foreach (var (saved, expected, status) in new[] {
            ("""{"pfCappingEnabled":false}""", 4800, "OFF"),
            ("{}", 3000, "ON"),
            ("""{"pfApplicable":false,"pfCappingEnabled":false}""", 0, "OFF") })
        {
            var request = Request(wages, employee, company);
            request.Snapshot = request.Snapshot! with { PfCappingEnabled = true };
            request.PayPeriod = "2026-11";
            request.PresentDays = request.PayableDays = 30;
            if (split) request.LocationInputs = [new(1, 10, 10), new(2, 20, 20)];
            var result = split
                ? PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, sites, period, personalJson: saved, splitSetupJson: "{}")
                : PayRunRepository.SimulateTemplate(request, pfPeriod: period, personalJson: saved);
            Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
            Assert.Equal(status, result.PfCappingStatus);
            Assert.Equal(expected, result.Deductions);
            Assert.Equal(expected, result.Benefits);
            Assert.Equal(40000m - expected, result.Net);
            Assert.All(version.Contributions, rule => Assert.Equal(25000m, rule.MonthlyWageCeiling));
        }
    }

    [Fact]
    public void MonthlyPfReferenceUsesBothEffectivePoliciesWithoutChangingPaidDays()
    {
        var allowance = Wage() with { Id = "3", Code = "SPECIAL", CalculationType = "Formula", Value = "",
            Formula = "3000 - EPF_MONTHLY" };
        var request = Request(Wage("30000") with { Priority = 1 }, Deduction("WAGES * 12%") with { Priority = 2 }, allowance);
        request.PayPeriod = "2026-11";
        request.PresentDays = request.PayableDays = 10;
        request.PfPayableDaysBeforeChange = 5;
        PfPolicyVersion Policy(int day, int cap) => new() { EffectiveFrom = new(2026, 11, day),
            BaseComponentCode = "WAGES", CeilingBasis = "PayableDays",
            Contributions = [new() { ComponentId = "2", ComponentCode = "EPF", StatutoryType = "PF Employee", RatePercent = 12, MonthlyWageCeiling = cap }] };
        var period = new PfPolicyPeriod(new(2026, 11, 1), new(2026, 11, 30), [Policy(1, 15000), Policy(16, 25000)], []);
        var result = PayRunRepository.SimulateTemplate(request, pfPeriod: period);
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(800m, result.Deductions);
        Assert.Equal(200m, result.Lines.Single(line => line.Code == "SPECIAL").Earned);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void ExcludedDeductionsAndPairedBenefitsAreZeroInDependentFormulas(bool split)
    {
        var esic = Deduction("WAGES_EARNED * 0.75%") with { Code = "ESIC", StatutoryType = "ESI Employee" };
        var employer = esic with { Id = "3", Code = "ESIC_ER", Category = "Benefit", StatutoryType = "ESI Employer", Formula = "WAGES_EARNED * 3.25%" };
        var recovery = esic with { Id = "4", Code = "RECOVERY", StatutoryType = "None", CalculationType = "Fixed Amount", Value = "500", Formula = "" };
        var allowance = Wage() with { Id = "5", Code = "OTHER", CalculationType = "Formula", Value = "",
            Formula = "1000 - ESIC + ESIC_ER_MONTHLY - RECOVERY" };
        var request = Request(Wage("15000"), esic, employer, recovery, allowance);
        request.PayPeriod = "2026-11";
        request.PresentDays = request.PayableDays = 15;
        request.AmountOverrides["4"] = 600;
        const string saved = """{"statutoryDeductions":{"2":false,"4":false}}""";
        var sites = new[] { 1, 2 }.ToDictionary(id => id, id => new WorkLocation { Id = id, ClientId = 11, Name = $"Site {id}", State = "Delhi" });
        if (split) request.LocationInputs = [new(1, 5, 5), new(2, 10, 10)];
        var result = split
            ? PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, sites, personalJson: saved, splitSetupJson: "{}")
            : PayRunRepository.SimulateTemplate(request, personalJson: saved);
        Assert.True(result.Complete, string.Join(" / ", result.Issues.Select(i => i.Message)));
        Assert.Equal(0m, result.Deductions);
        Assert.Equal(0m, result.Benefits);
        Assert.Equal(8000m, result.Net);
    }

    [Fact]
    public void CentrallySelectedBonusIsReservedForRegularRun()
    {
        var bonus = Wage("1000") with { Id = "4", Code = "STAT_BONUS", ProRata = false };
        var request = Request(Wage(), bonus);
        Assert.Equal(1000, PayRunRepository.SimulateTemplate(request).Lines.Single(row => row.ComponentId == "4").Earned);

        var withCentralPolicy = PayRunRepository.SimulateTemplate(request, statutoryBonusId: "4");
        Assert.True(withCentralPolicy.Complete);
        Assert.Equal(0, withCentralPolicy.Lines.Single(row => row.ComponentId == "4").Earned);
    }

    private const string MaharashtraPtSetup = """
        { "statutory": { "pt": true, "ptStateSlabs": [
          { "state": "Maharashtra", "gender": "Male", "salaryFrom": "10000.01", "deductionAmount": "200", "effectiveTo": "2027-01-31" },
          { "state": "Maharashtra", "gender": "Male", "salaryFrom": "10000.01", "deductionAmount": "300", "effectiveFrom": "2027-02-01", "effectiveTo": "2027-02-28" },
          { "state": "Maharashtra", "gender": "Female", "salaryFrom": "25000.01", "deductionAmount": "200", "effectiveTo": "2027-01-31" }
        ] } }
        """;

    [Theory]
    [InlineData("2026-11", "Male", 15414, 200)]
    [InlineData("2026-11", "Female", 15414, 0)]
    [InlineData("2026-11", "Female", 26000, 200)]
    [InlineData("2027-02", "Male", 15414, 300)]
    public void ProfessionalTaxPreviewUsesEarnedGrossGenderAndEffectiveDates(string month, string gender, int gross, int deduction)
    {
        var request = Request(Wage((gross * 2).ToString(System.Globalization.CultureInfo.InvariantCulture)));
        request.PayPeriod = month;
        request.PresentDays = 15;
        request.PayableDays = 15;
        var result = PayRunRepository.SimulateTemplate(request);

        PayRunRepository.ApplySimulationProfessionalTax(result, request, MaharashtraPtSetup, "Maharashtra", gender);

        Assert.Equal(gross, result.Gross);
        Assert.Equal(deduction, result.Deductions);
        Assert.Equal(gross - deduction, result.Net);
        Assert.Equal(deduction, Assert.Single(result.Lines, line => line.Code == "PT").Earned);
    }

    [Fact]
    public void ProfessionalTaxPreviewDoesNotAddASlabOnTopOfTheTemplateDeduction()
    {
        var existing = Deduction() with { Code = "CUSTOM_PT", StatutoryType = "Professional Tax", Formula = "85" };
        var request = Request(Wage("35000"), existing);
        request.PayPeriod = "2026-11";
        var result = PayRunRepository.SimulateTemplate(request);

        PayRunRepository.ApplySimulationProfessionalTax(result, request, MaharashtraPtSetup, "Maharashtra", "Male");

        Assert.True(result.Complete);
        Assert.Equal(85, result.Deductions);
        Assert.DoesNotContain(result.Lines, line => line.Code == "PT");
    }

    [Fact]
    public void ProfessionalTaxPreviewRetainsAZeroRowWhenExcluded()
    {
        var request = Request(Wage("35000"));
        request.PayPeriod = "2026-11";
        var result = PayRunRepository.SimulateTemplate(request);

        PayRunRepository.ApplySimulationProfessionalTax(result, request, MaharashtraPtSetup, "Maharashtra", "Male", excluded: true);

        Assert.Equal(0, result.Deductions);
        Assert.Equal(result.Gross, result.Net);
        Assert.Equal(0, Assert.Single(result.Lines, line => line.Code == "PT").Earned);
    }

    [Theory]
    [InlineData("2026-01", 31)]
    [InlineData("2026-02", 28)]
    [InlineData("2028-02", 29)]
    [InlineData("2026-11", 30)]
    public void DailyAttendanceDoesNotSetTheInteractiveDivisor(string month, int expected)
    {
        var request = Request(Wage("31000"));
        request.PayPeriod = month;
        request.PayrollDays = null;
        var daily = new PayRunRepository.PayRunAttendance { WorkingDays = 4, PresentDays = 0, PayableDays = 4 };
        var (days, source) = PayRunRepository.InteractiveSimulationDivisor(request, daily);
        Assert.Equal(expected, days);
        Assert.Equal("Calendar month", source);
        request.PresentDays = daily.PresentDays;
        request.PayableDays = daily.PayableDays;
        var result = PayRunRepository.SimulateTemplate(request, interactive: true);
        Assert.True(result.Complete);
        Assert.Equal(decimal.Round(31000m * 4 / expected, 2), result.Gross);
        Assert.Equal(expected, result.Inputs.Single(i => i.Name == "PAYROLL_DAYS").Value);
        Assert.Equal(0, result.Inputs.Single(i => i.Name == "PRESENT_DAYS").Value);
        Assert.Equal(4, result.Inputs.Single(i => i.Name == "PAYABLE_DAYS").Value);
        // Evidence calculations still require the exact divisor from their caller.
        Assert.False(PayRunRepository.SimulateTemplate(request).Complete);
    }

    [Fact]
    public void InteractiveDivisorUsesEmployeeMonthlySnapshotAndSupportsTemporaryOverride()
    {
        var request = Request(Wage());
        request.PayPeriod = "2026-11";
        request.PayrollDays = null;
        var snapshot = new PayRunRepository.PayRunAttendance { FromMonthlySnapshot = true, WorkingDays = 26 };
        Assert.Equal((26, "Saved monthly attendance divisor"), PayRunRepository.InteractiveSimulationDivisor(request, snapshot));
        request.PayrollDays = 24;
        Assert.Equal((24, "Temporary what-if input"), PayRunRepository.InteractiveSimulationDivisor(request, snapshot));
        Assert.Equal(26, snapshot.WorkingDays);
        request.PayrollDays = null;
        Assert.Equal(26, PayRunRepository.InteractiveSimulationDivisor(request, snapshot).Days);
        snapshot.WorkingDays = 32;
        Assert.Equal(30, PayRunRepository.InteractiveSimulationDivisor(request, snapshot).Days);
        snapshot.WorkingDays = 26.5m;
        Assert.Equal(30, PayRunRepository.InteractiveSimulationDivisor(request, snapshot).Days);
    }

    [Theory]
    [InlineData(30, 30000)]
    [InlineData(29, 29000)]
    public void CrossMonthCycleUsesItsActualDaysForProratedEarnings(int payableDays, int expectedGross)
    {
        var request = Request(Wage("30000"));
        request.PayPeriod = "2026-12";
        request.PayrollDays = null;
        request.PresentDays = 22;
        request.PayableDays = payableDays;
        var cycleDays = MonthlyPayrollCalendar.CycleDays(request.PayPeriod, 26, 25);

        var result = PayRunRepository.SimulateTemplate(request, interactive: true, policyDivisor: cycleDays);

        Assert.True(result.Complete);
        Assert.Equal(30, result.Inputs.Single(input => input.Name == "PAYROLL_DAYS").Value);
        Assert.Equal(expectedGross, result.Gross);
    }
    [Fact] public void CatalogueOnlyAdvertisesImplementedSystemInputs()
    {
        var values = PayrollValueCatalogue.Resolve(25000, 30, 20, 22.5m, new() { ["EARNINGS_BEFORE_THIS"] = 18000, ["FIXED_EARNINGS_BEFORE_THIS"] = 18000, ["FIXED_EARNINGS"] = 18000, ["WAGE_RATE"] = 512, ["PF_INCLUDED"] = 0, ["PF_MONTHLY_CEILING"] = 15000, ["GROSS"] = 14000, ["GROSS_EARNED"] = 13500 });
        Assert.All(PayrollValueCatalogue.SystemValues, value => Assert.True(values.ContainsKey(value.Token), value.Token));
        Assert.Equal(512, values["WAGE_RATE"]);
        Assert.Equal(0m, values["PF_INCLUDED"]);
        Assert.Equal(15000m, values["PF_MONTHLY_CEILING"]);
        Assert.DoesNotContain("OVERTIME_HOURS", values.Keys);
        Assert.Equal(25000, values["MONTHLY_CTC"]); Assert.Equal(14000, values["GROSS"]); Assert.Equal(13500, values["EARNED_EARNINGS_BEFORE_THIS"]);
    }
    [Fact] public void CatalogueMarksMissingDependenciesAndExcludesSelfAndInactive()
    {
        var result = PayrollValueCatalogue.Build(new([new("1", "WAGES", "Wages", true), new("2", "PF", "PF", true), new("3", "OLD", "Old", false)], [], "2"));
        Assert.Contains(result, x => x.Token == "WAGES_EARNED" && x.Availability.StartsWith("Missing"));
        Assert.DoesNotContain(result, x => x.Token is "PF" or "PF_EARNED" or "PF_MONTHLY" || x.Token.StartsWith("OLD"));
        Assert.Contains(result, x => x.Token == "PF_INCLUDED" && x.ComponentId == null);
        Assert.Contains(result, x => x.Token == "PF_MONTHLY_CEILING" && x.ComponentId == null);
        Assert.Contains(result, x => x.Token == "GROSS" && !x.Legacy);
    }
    [Fact]
    public void ZeroTemplateInputsRecalculateAllComponentCategoriesInThePreview()
    {
        var input = Wage("0") with { CalculationType = "Formula", Formula = "0", ProRata = false };
        var request = Request(input, input with { Id = "2", Code = "RECOVERY", Category = "Deduction" },
            input with { Id = "3", Code = "COST", Category = "Benefit" },
            input with { Id = "4", Code = "RATE_INPUT", Category = "Correction" },
            input with { Id = "5", Code = "ALLOWANCE", Formula = "RATE_INPUT * 2" });
        request.AmountOverrides = new() { ["1"] = 1000m, ["2"] = 100m, ["3"] = 200m, ["4"] = 50m };
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        Assert.Equal(1100, result.Gross);
        Assert.Equal(100, result.Deductions);
        Assert.Equal(200, result.Benefits);
        Assert.Equal(1000, result.Net);
    }

    [Fact]
    public void GrossReadsFinalPayableEarningsRegardlessOfOrderOrCtc()
    {
        var request = Request(Wage("30000"), Deduction("GROSS * 10%"),
            Wage("1500") with { Id = "3", Code = "PHONE", Category = "Reimbursement", ProRata = false });
        request.AnnualCtc = null;
        request.PayableDays = request.PresentDays = 15;
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        Assert.Equal(16500, result.Gross);
        Assert.Equal(result.Gross, result.Lines.Single(l => l.Code == "EPF").Inputs["GROSS"]);
        Assert.Equal(1650, result.Deductions);
    }

    [Theory]
    [InlineData(12251, 60000, 30000)]
    [InlineData(0, 8709.11, 4354.56)]
    public void GrossBasedBasicReconcilesRoundedAllowances(int other, decimal gross, decimal basic)
    {
        PayrollReviewComponent Line(string id, string code, string formula) =>
            Wage() with { Id = id, Code = code, CalculationType = "Formula", Formula = formula };
        var request = Request(Line("1", "BASIC", "GROSS*50%"), Line("2", "HRA", "BASIC*0.40"),
            Line("3", "MED_ALLOW", "1250"), Line("4", "OTHER_ALLOW", "0"), Line("5", "STAT_BONUS", "BASIC*8.33%"),
            Line("6", "TEL_ALLOW", "IF(BASIC>21000,2000,1000)"));
        request.AnnualCtc = 62200 * 12;
        request.PayableDays = request.PresentDays = request.PayrollDays = 31;
        request.AmountOverrides["4"] = other;
        request.PayPeriod = "2026-10";
        var plain = PayRunRepository.SimulateTemplate(request);
        request.LocationInputs = [new(1, 31, 31)];
        var sites = new Dictionary<int, WorkLocation> { [1] = new() { Id = 1, ClientId = 11, Name = "Test site" } };
        var location = PayRunRepository.SimulateManagedTemplate(request, new() { ClientId = 11 }, sites);
        foreach (var result in new[] { plain, location })
        {
            Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
            Assert.Equal(gross, result.Gross);
            Assert.Equal(gross, result.Lines.Sum(l => l.Earned));
            Assert.Equal(basic, result.Lines.Single(l => l.Code == "BASIC").Earned);
            Assert.All(result.Lines, l => Assert.Equal(decimal.Round(l.Earned, 2), l.Earned));
        }
    }

    [Fact]
    public void DifferentGrossBracketsOnePaisaApartStillRequireAnIndependentTarget()
    {
        var request = Request(Wage() with { CalculationType = "Formula", Formula = "IF(GROSS<100,99.99,100)", ProRata = false });
        Assert.Contains(PayRunRepository.SimulateTemplate(request).Issues, issue => issue.Message.Contains("independent"));
    }

    [Fact]
    public void GrossPercentageEarningReconcilesAndSelfBalancingGrossIsRejected()
    {
        var basic = Wage() with { Code = "BASIC", CalculationType = "Formula", Formula = "GROSS * 50%", ProRata = false };
        var allowance = Wage("10000") with { Id = "3", Code = "ALLOWANCE", ProRata = false };
        var request = Request(basic, allowance);
        var result = PayRunRepository.SimulateTemplate(request);
        Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(i => i.Message)));
        Assert.Equal(20000, result.Gross);
        Assert.Equal(10000, result.Lines.Single(l => l.Code == "BASIC").Earned);
        request = Request(basic, allowance with { CalculationType = "Formula", Formula = "GROSS - BASIC" });
        Assert.Contains(PayRunRepository.SimulateTemplate(request).Issues, error => error.Message.Contains("independent"));
    }

    [Fact] public void ServerSimulationShowsResolvedValuesAndActualRounding()
    {
        var result = PayRunRepository.SimulateTemplate(Request(Wage(), Deduction()));
        Assert.True(result.Complete); Assert.Equal(7193.20m, result.Gross); Assert.Equal(863.18m, result.Deductions); Assert.Equal(6330.02m, result.Net);
        var pf = result.Lines.Single(l => l.Code == "EPF");
        Assert.Equal(7193.20m, pf.Inputs["WAGES_EARNED"]); Assert.Contains("7193.2", pf.Substituted); Assert.Equal(863.184m, pf.Raw);
        Assert.Equal("WAGES", result.Lines[0].Code);
    }
    [Fact]
    public void NativeTemplatePreviewAppliesTheEffectivePfCeiling()
    {
        var basic = Wage() with { Code = "BASIC", Priority = 1 };
        var employeePf = Deduction("BASIC * 12%") with { Code = "PF", Priority = 2 };
        var employerPf = employeePf with { Id = "3", Code = "EPF_ER", Category = "Benefit",
            StatutoryType = "PF Employer", Formula = "BASIC * 13%", Priority = 3 };
        var esic = Deduction("BASIC_EARNED * 0.75%") with { Id = "4", Code = "ESIC", StatutoryType = "ESI Employee",
            Priority = 4, ProRata = false };
        var request = Request(basic, employeePf, employerPf, esic);
        request.PayPeriod = "2026-08";
        request.PayrollDays = 31;
        request.PresentDays = 31;
        request.PayableDays = 31;
        var version = new PfPolicyVersion
        {
            EffectiveFrom = new(2014, 9, 1), BaseComponentCode = "BASIC", CeilingBasis = "CalendarDays",
            Contributions =
            [
                new() { ComponentId = "2", ComponentCode = "PF", StatutoryType = "PF Employee", RatePercent = 12, MonthlyWageCeiling = 15000 },
                new() { ComponentId = "3", ComponentCode = "EPF_ER", StatutoryType = "PF Employer", RatePercent = 13, MonthlyWageCeiling = 15000 }
            ]
        };
        var result = PayRunRepository.SimulateTemplate(request, pfPeriod: new(new(2026, 8, 1), new(2026, 8, 31), [version], []));

        Assert.True(result.Complete);
        Assert.Equal(1800m, result.Lines.Single(line => line.Code == "PF").Earned);
        Assert.Equal(1950m, result.Benefits);
        Assert.Equal(13498.40m, result.Net);
        Assert.Equal(13448.72m, PayRunRepository.SimulateTemplate(request).Net);

        var excluded = PayRunRepository.SimulateTemplate(request, excludePf: true);
        Assert.True(excluded.Complete);
        Assert.Equal(0m, excluded.Lines.Single(line => line.Code == "PF").Earned);
        Assert.Equal(0m, excluded.Lines.Single(line => line.Code == "EPF_ER").Earned);
        Assert.Equal(result.Net + 1800m, excluded.Net);
        Assert.Equal(EmployeePfCoverage.ExclusionSource, excluded.Lines.Single(line => line.Code == "PF").Source);
    }

    [Theory]
    [InlineData("2026-10", "Fixed Amount", "")]
    [InlineData("2026-11", "Formula", "MISSING_WAGES * 12%")]
    public void EmployeeSimulationSkipsBothPfLinesEvenWhenTheirFormulaIsMissingOrUnusable(string month, string method, string formula)
    {
        var employeePf = Deduction(formula) with { Code = "PF", CalculationType = method };
        var employerPf = employeePf with { Id = "3", Code = "EPF_ER", Category = "Benefit", StatutoryType = "PF Employer" };
        var request = Request(Wage(), employeePf, employerPf);
        request.PayPeriod = month;

        Assert.False(PayRunRepository.SimulateTemplate(request).Complete);
        Assert.Empty(PayRunRepository.ResolveEmployeeTemplateComponentInputs(request, new Dictionary<string, decimal>(), "Saved", excludePf: true)
            .Where(input => input.Key is "2" or "3"));
        var excluded = PayRunRepository.SimulateTemplate(request, excludePf: true);
        Assert.True(excluded.Complete);
        Assert.Equal(0m, excluded.Lines.Single(line => line.Code == "PF").Earned);
        Assert.Equal(0m, excluded.Lines.Single(line => line.Code == "EPF_ER").Earned);
        Assert.Equal(excluded.Gross, excluded.Net);
    }

    [Fact] public void ZeroPayableDaysIsDifferentFromMissingDays()
    {
        var request = Request(Wage(), Deduction()); request.PayableDays = 0;
        Assert.Equal(0, PayRunRepository.SimulateTemplate(request).Net);
        request.PayableDays = null; var missing = PayRunRepository.SimulateTemplate(request);
        Assert.False(missing.Complete); Assert.Null(missing.Net); Assert.Empty(missing.Lines);
    }
    [Theory] [InlineData(32)] [InlineData(-1)]
    public void InvalidDaysRejected(decimal days) { var r = Request(Wage()); r.PayableDays = days; Assert.Throws<InvalidOperationException>(() => PayRunRepository.SimulateTemplate(r)); }
    [Fact] public void DayCountsCannotExceedDenominator() { var r = Request(Wage()); r.PayrollDays = 10; Assert.False(PayRunRepository.SimulateTemplate(r).Complete); }
    [Fact] public void MissingAmountIsNotZero()
    {
        Assert.False(PayRunRepository.SimulateTemplate(Request(Wage(""))).Complete);
        Assert.Equal(0, PayRunRepository.SimulateTemplate(Request(Wage("0"))).Gross);
        var r = Request(Wage("")); r.AmountOverrides["1"] = 0;
        Assert.Equal(0, PayRunRepository.SimulateTemplate(r).Gross);
    }

    [Fact] public void EmployeeWhatIfUsesConfiguredLiteralUntilAnEmployeeSuppliesAnAmount()
    {
        var request = Request(Wage("500"), Deduction());
        request.Snapshot = request.Snapshot! with { Lines = [new("1", Value: "125"), new("2")] };
        var input = PayRunRepository.ResolveEmployeeTemplateComponentInputs(request, new Dictionary<string, decimal>(), "Employee amount");
        Assert.Single(input);
        Assert.Equal(125m, input["1"].Value);
        Assert.Equal("Component / template default", input["1"].Source);
        Assert.Equal(0m, PayRunRepository.ResolveEmployeeTemplateComponentInputs(request, new Dictionary<string, decimal> { ["1"] = 0 }, "Employee amount")["1"].Value);
        request.Snapshot = request.Snapshot with { Lines = [new("1", Value: "0"), new("2")] };
        Assert.Equal(0m, PayRunRepository.ResolveEmployeeTemplateComponentInputs(request, new Dictionary<string, decimal>(), "Employee amount")["1"].Value);
        request.ClearedComponentIds = ["1"];
        Assert.Null(PayRunRepository.ResolveEmployeeTemplateComponentInputs(request, new Dictionary<string, decimal>(), "Employee amount")["1"].Value);
    }
    [Fact] public void EmployeeWhatIfNeverDefaultsOverConflictingInputsOrTreatsMissingDefaultAsZero()
    {
        var request = Request(Wage("150"));
        var conflicting = PayRunRepository.ResolveEmployeeTemplateComponentInputs(request, new Dictionary<string, decimal> { ["1"] = 0, ["WAGES"] = 100 }, "Employee amount");
        Assert.Null(conflicting["1"].Value);
        Assert.Null(PayRunRepository.ResolveEmployeeTemplateComponentInputs(Request(Wage("")), new Dictionary<string, decimal>(), "Employee amount")["1"].Value);
        request.AmountOverrides["1"] = 0;
        Assert.Equal(0m, PayRunRepository.ResolveEmployeeTemplateComponentInputs(request, new Dictionary<string, decimal> { ["1"] = 100 }, "Employee amount")["1"].Value);
    }
    [Fact] public void OverrideFlowsThroughDependentFormulas()
    {
        var r = Request(Wage(), Deduction()); r.AmountOverrides["1"] = 18000; r.PayableDays = 15;
        var result = PayRunRepository.SimulateTemplate(r); Assert.Equal(9000, result.Gross); Assert.Equal(1080, result.Deductions);
        Assert.Contains("override", result.Lines[0].Source);
    }
    [Fact] public void DailyRateCanComeFromExplicitOverrideWithMissingDefault()
    {
        var r = Request(Wage("") with { CalculationType = "Daily Rate", ProRata = false }); r.AmountOverrides["1"] = 700; r.PayableDays = 22.5m;
        var result = PayRunRepository.SimulateTemplate(r); Assert.True(result.Complete); Assert.Equal(15750, result.Gross);
    }
    [Theory] [InlineData("UNKNOWN*10%")] [InlineData("EPF*10%")] [InlineData("WAGES/0")]
    public void UnresolvedOrInvalidFormulaDoesNotReturnPlausibleTotals(string formula)
    { var result = PayRunRepository.SimulateTemplate(Request(Wage(), Deduction(formula))); Assert.False(result.Complete); Assert.Null(result.Net); }
    [Fact] public void MissingReferencedComponentIsActionable()
    { var r = PayRunRepository.SimulateTemplate(Request(Deduction())); Assert.Contains(r.Issues, i => i.Component == "EPF" && i.Message.Contains("WAGES_EARNED") && i.Action.Contains("Add")); }
    [Fact] public void MissingCtcIsNotSilentlyZero()
    {
        var r = Request(Wage() with { CalculationType = "Formula", Formula = "CTC*50%" }); r.AnnualCtc = null;
        Assert.False(PayRunRepository.SimulateTemplate(r).Complete); r.AnnualCtc = 0;
        Assert.Equal(0, PayRunRepository.SimulateTemplate(r).Gross);
    }
    [Fact] public void LegacyAndClearAggregateNamesHaveSameValue()
    {
        var a = PayRunRepository.SimulateTemplate(Request(Wage(), Deduction("GROSS_EARNED*5%") with { Priority = 200 }));
        var b = PayRunRepository.SimulateTemplate(Request(Wage(), Deduction("EARNED_EARNINGS_BEFORE_THIS*5%") with { Priority = 200 }));
        Assert.Equal(a.Net, b.Net); Assert.Contains(a.Issues, i => i.Message.Contains("Legacy")); Assert.True(b.Complete);
    }
    [Fact] public void BalanceTargetMustExistAndBeResolved()
    {
        var balance = Wage() with { Id = "3", Code = "BALANCE", CalculationType = "Residual / Balancing", BaseComponent = "MISSING", Value = "", Priority = 1 };
        Assert.False(PayRunRepository.SimulateTemplate(Request(Wage(), balance)).Complete);
        var result = PayRunRepository.SimulateTemplate(Request(Wage(), balance with { BaseComponent = "WAGES" }));
        Assert.True(result.Complete); Assert.Equal("WAGES", result.Lines[0].Code);
    }
    [Theory]
    [InlineData("payroll.run", 11, 11, true, true)]
    [InlineData("settings.manage", 11, 12, true, false)]
    [InlineData("client.settings.manage", 11, 11, false, true)]
    [InlineData("client.settings.manage", 11, 11, true, false)]
    [InlineData("ess.profile", 11, 11, true, false)]
    public void PermissionsAreClientScoped(string permission, int userClient, int requested, bool employee, bool expected) =>
        Assert.Equal(expected, PayrollCalculationEndpoints.CanAccess(new AuthUser { Id = 1, IsActive = true, ClientId = userClient, Permissions = [permission] }, requested, employee));
    [Fact] public void InactiveAndPasswordResetUsersCannotSimulate()
    {
        Assert.False(PayrollCalculationEndpoints.CanAccess(new AuthUser { Id = 1, IsActive = false, Permissions = ["settings.manage"] }));
        Assert.False(PayrollCalculationEndpoints.CanAccess(new AuthUser { Id = 1, IsActive = true, MustChangePassword = true, Permissions = ["settings.manage"] }));
    }
    [Fact] public void OutOfTemplateOverrideIsRejected()
    { var r = Request(Wage()); r.AmountOverrides["99"] = 500; Assert.Throws<InvalidOperationException>(() => PayRunRepository.SimulateTemplate(r)); }
}
