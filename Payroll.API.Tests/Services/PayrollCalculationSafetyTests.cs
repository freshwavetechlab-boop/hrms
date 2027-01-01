using System.Reflection;
using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class PayrollCalculationSafetyTests
{
    private static object Component(string id, string code, string formula, string category = "Earning", int priority = 10, bool prorata = false, bool taxable = true, string statutory = "None", string calculation = "Formula") =>
        new { id, code, name = code, formula, value = formula, category, priority, proRata = prorata, taxable, statutoryType = statutory, calculationType = calculation, active = true, payType = "Fixed Pay" };

    private static PayRunEmployee Calculate(object[] components, decimal days = 30, Dictionary<string, decimal>? overrides = null, decimal tds = -1, decimal seedTds = 0, PayrollAdjustment[]? adjustments = null, string client = "11", decimal annualCtc = 360000m, int payrollDays = 30, PfPolicyPeriod? pfPeriod = null, string salaryStructureId = "1", object? statutory = null, bool bulkSalaryInputs = false, string? salaryInputTemplateId = null, string? skillCategory = null, string? dob = null, string? designation = null, string? employmentType = null, CategoryWages? wages = null, string? personalJson = null, decimal? pfCeiling = null, string roundingMode = "")
    {
        var repo = typeof(PayRunRepository);
        var type = repo.GetNestedType("PayRunSourceEmployee", BindingFlags.NonPublic)!;
        var employee = Activator.CreateInstance(type)!;
        void Set(string name, object value) => type.GetProperty(name)!.SetValue(employee, value);
        Set("Id", 1); Set("ClientId", 11); Set("EmployeeCode", "TEST"); Set("FirstName", "Test"); Set("AnnualCtc", annualCtc); Set("SalaryStructureId", salaryStructureId);
        Set("IsBulkSalaryInput", bulkSalaryInputs);
        if (personalJson is not null) Set("PersonalJson", personalJson);
        if (wages is not null) Set("Wages", wages);
        if (pfCeiling.HasValue) Set("PfFormulaCeiling", pfCeiling.Value);
        if (designation is not null) Set("Designation", designation);
        if (skillCategory is not null || dob is not null || employmentType is not null) Set("PersonalJson", JsonSerializer.Serialize(new { skillCategory, dob, employmentType }));
        if (salaryInputTemplateId is not null) Set("SalaryInputTemplateId", salaryInputTemplateId);
        if (pfPeriod is not null) Set("PfPolicyPeriod", pfPeriod);
        Set("SalaryComponents", overrides ?? []); Set("HasPersonalDetails", true); Set("Tds", seedTds);
        var lines = components.Select(component => new { componentId = component.GetType().GetProperty("id")!.GetValue(component), roundingMode });
        var json = JsonSerializer.Serialize(new { salaryComponents = components, salaryStructures = new[] { new { id = "1", clientId = client, active = true, lines } },statutory });
        try { return (PayRunEmployee)repo.GetMethod("BuildEmployee", BindingFlags.Static | BindingFlags.NonPublic)!.Invoke(null, [1, employee, json, "2026-09", payrollDays, days, days, adjustments ?? [], 0m, 0m, tds, false, "TDS"])!; }
        catch (TargetInvocationException exception) { throw exception.InnerException!; }
    }

    [Theory]
    [InlineData("TemplateRupee", 35873, 3195, 3461, 32470)]
    [InlineData("TemplatePaise", 35873.30, 3194.88, 3461.12, 32470.42)]
    [InlineData("", 35873.30, 3194.88, 3461.12, 32470.42)]
    public void TemplateRoundingPostsConsistentWagesBenefitsAndNet(string mode, decimal gross, decimal pf, decimal employer, decimal net)
    {
        var row = Calculate([Component("1", "BASIC", "1024 * 26"), Component("2", "ALLOW", "7500"),
            Component("3", "BONUS", "1749.30"), Component("4", "EMP_PF", "BASIC_EARNED * 12%", "Deduction"),
            Component("5", "ER_PF", "BASIC_EARNED * 13%", "Benefit"), Component("6", "TAX", "208", "Deduction")],
            roundingMode: mode);
        Assert.Equal(gross, row.GrossPay);
        Assert.Equal(pf, Amount(row, "EMP_PF"));
        Assert.Equal(employer, Amount(row, "ER_PF"));
        Assert.Equal(net, row.NetPay);
    }

    [Fact]
    public void TemplateRoundingDoesNotRoundADailyRateOrChangeACorrectionInput()
    {
        var row = Calculate([Component("1", "RATE", "6.55", "Correction", calculation: "Fixed Amount"),
            Component("2", "DAILY", "6.55", calculation: "Daily Rate"),
            Component("3", "ALLOW", "RATE * 10", priority: 20)], days: 10, roundingMode: "TemplateRupee");
        Assert.Equal(66m, Amount(row, "DAILY"));
        Assert.Equal(66m, Amount(row, "ALLOW"));
        Assert.Equal(132m, row.NetPay);
    }

    private static decimal Amount(PayRunEmployee row, string code)
    {
        using var doc = JsonDocument.Parse(row.DetailsJson);
        return doc.RootElement.EnumerateArray().Where(line => line.GetProperty("Id").GetString() == code).Sum(line => line.GetProperty("amount").GetDecimal());
    }

    [Theory]
    [InlineData(25, 1000, 100)]
    [InlineData(1, 1000, 100)]
    [InlineData(0, 0, 0)]
    public void RegularPayrollUsesPersonalEarningBeforeEarnedReferences(int days, int phone, int linked)
    {
        object[] components = [Component("1", "PHONE", "1000", prorata: true),
            Component("2", "LINKED", "PHONE_EARNED * 10%", priority: 20)];
        var row = Calculate(components, days: days, personalJson: """{"earningProRata":{"1":{"2026-09":false},"2":{"2026-09":true}}}""");
        Assert.Equal(phone, Amount(row, "PHONE"));
        Assert.Equal(linked, Amount(row, "LINKED"));
        Assert.Equal(phone + linked, row.NetPay);
    }

    [Theory]
    [InlineData(false, 10000, 13000)]
    [InlineData(true, 10487.5, 13633.75)]
    public void RegularPayrollRecalculatesPfDependentWagesDespiteLegacyMonthlyAmounts(bool off, decimal basic, decimal net)
    {
        object[] components = [
            Component("1", "BASIC", "(MONTHLY_CTC - IF(PF_INCLUDED, ROUND(MIN(MONTHLY_CTC / 2.13, PF_MONTHLY_CEILING) * 13%, 0), 0)) / 2", prorata: true),
            Component("2", "HRA", "BASIC * 30%", prorata: true, priority: 20)];
        var row = Calculate(components, days: 15, annualCtc: 41950 * 12, pfCeiling: 15000,
            personalJson: off ? """{"pfApplicable":false}""" : "{}",
            overrides: new() { ["1"] = 100, ["2"] = 30 });
        Assert.Equal(basic, Amount(row, "BASIC"));
        Assert.Equal(net, row.NetPay);
    }

    [Fact]
    public void RegularPayrollAppliesTheEmployeeCategoryRateOnceToPartTimeBasicAndDependentPay()
    {
        var rates = new LocationSalaryRulesDocument { ClientId = 11, WageRates = [new("Skilled", new(2026, 9, 1), 1024)] };
        var wages = CategoryWages.ForPeriod(rates, 11, "Skilled", "2026-09");
        object[] components = [Component("1", "BASIC", "WAGE_RATE * PAYROLL_DAYS / IF(EMPLOYEE_TYPE_IS_PART_TIME,2,1)", prorata: true),
            Component("2", "HRA", "BASIC * 10%", prorata: true)];
        var pay = Calculate(components, days: 15, annualCtc: 0, skillCategory: "Skilled", employmentType: "Part-Time", wages: wages);
        Assert.Equal(7680, Amount(pay, "BASIC"));
        Assert.Equal(8448, pay.NetPay);
    }

    [Fact]
    public void SavedEmployeeTypeUsesHalfTheSkillRateExactlyOnce()
    {
        object[] components = [Component("1", "BASIC", "IF(SKILL_IS_SEMI_SKILLED, 933, 1024) * PAYABLE_DAYS / IF(EMPLOYEE_TYPE_IS_PART_TIME, 2, 1)")];
        var part = Calculate(components, days: 21, payrollDays: 31, skillCategory: "Semi-skilled", employmentType: "Part-Time");
        Assert.Equal(9796.50m, Amount(part, "BASIC"));
        var full = Calculate(components, days: 21, payrollDays: 31, skillCategory: "Semi-skilled", employmentType: "Full Time");
        Assert.Equal(19593m, Amount(full, "BASIC"));
    }

    [Fact]
    public void SavedDesignationRecalculatesProratedPayAndDependentsInRegularPayroll()
    {
        object[] components =
        [
            Component("1", "ALLOWANCE", "IF(DESIGNATION_IS_TEAM_LEADER, 8000, 1200)", prorata: true),
            Component("2", "LINKED", "ALLOWANCE * 10%", prorata: true)
        ];
        var stored = new Dictionary<string, decimal> { ["ALLOWANCE"] = 250, ["LINKED"] = 25 };
        var leader = Calculate(components, days: 15, overrides: stored, skillCategory: "Regular", designation: "Team Leader");
        Assert.Equal(4000, Amount(leader, "ALLOWANCE"));
        Assert.Equal(400, Amount(leader, "LINKED"));
        var other = Calculate(components, days: 15, overrides: stored, skillCategory: "Team Leader", designation: "Engineer");
        Assert.Equal(600, Amount(other, "ALLOWANCE"));
        Assert.Equal(60, Amount(other, "LINKED"));
    }

    [Fact]
    public void RegularRunGrossIncludesPeriodEarningsAndIgnoresStaleFormulaAmounts()
    {
        object[] components = [Component("1", "BASIC", "GROSS * 50%"), Component("2", "ALLOWANCE", "6000", calculation: "Fixed Amount"),
            Component("3", "RECOVERY", "GROSS * 10%", category: "Deduction"),
            Component("4", "ER", "GROSS * 5%", category: "Benefit")];
        var row = Calculate(components, overrides: new() { ["BASIC"] = 18000m, ["RECOVERY"] = 123m },
            adjustments: [new() { ComponentId = 5, ComponentCode = "EXTRA_PAY", AdjustmentType = "Earning", Amount = 4000m }]);
        Assert.Equal(20000m, row.GrossPay + row.OneTimeEarnings);
        Assert.Equal(10000m, Amount(row, "BASIC"));
        Assert.Equal(2000m, Amount(row, "RECOVERY"));
        Assert.Equal(1000m, Amount(row, "ER"));
        Assert.Equal(18000m, row.NetPay);
    }

    [Fact]
    public void RegularRunResolvesGrossRoundingWithAnEmployeeAllowanceInput()
    {
        object[] components = [Component("1", "BASIC", "GROSS * 50%"), Component("2", "HRA", "BASIC * 0.40"),
            Component("3", "STAT_BONUS", "BASIC * 8.33%"), Component("4", "MED_ALLOW", "1250"),
            Component("5", "TEL_ALLOW", "IF(BASIC>21000,2000,1000)"), Component("6", "OTHER_ALLOW", "0"),
            Component("7", "FEE", "GROSS * 1%", category: "Deduction")];
        var row = Calculate(components, days: 31, payrollDays: 31, annualCtc: 62200m * 12,
            salaryInputTemplateId: "1", overrides: new() { ["6"] = 12251m });
        Assert.Equal(60000m, row.GrossPay);
        Assert.Equal(30000m, Amount(row, "BASIC"));
        Assert.Equal(2499m, Amount(row, "STAT_BONUS"));
        Assert.Equal(59400m, row.NetPay);
    }

    [Fact]
    public void IndependentSalaryTargetBalancesBasicAndOtherAllowanceWithOldAmountsOnFile()
    {
        object[] components = [Component("1", "BASIC", "GROSS * 50%"),
            Component("2", "HRA", "BASIC * 40%"),
            Component("3", "OTHER", "MONTHLY_CTC - 2000 - EARNINGS_BEFORE_THIS")];
        var row = Calculate(components, annualCtc: 624000m, overrides: new() { ["OTHER"] = 19000 });
        Assert.Equal(50000, row.GrossPay);
        Assert.Equal(25000, Amount(row, "BASIC"));
        Assert.Equal(10000, Amount(row, "HRA"));
        Assert.Equal(15000, Amount(row, "OTHER"));
    }

    [Fact]
    public void BirthdayFormulaAndDependentsIgnoreSavedAmountsFromOtherMonths()
    {
        object[] components = [Component("1", "GIFT", "BIRTHDAY_MONTH_ELIGIBLE * 500"), Component("2", "EXTRA", "GIFT * 10%")];
        var stored = new Dictionary<string, decimal> { ["GIFT"] = 700, ["EXTRA"] = 70 };
        Assert.Equal(550, Calculate(components, overrides: stored, dob: "30/09/1990").NetPay);
        Assert.Equal(0, Calculate(components, overrides: stored, dob: "1990-10-01").NetPay);
        Assert.Equal(0, Calculate(components, overrides: stored).NetPay);
    }

    [Fact]
    public void PayrollUsesRealMonthNumbersAndRecomputesPreviousSalaryAmounts()
    {
        object[] components = [Component("1", "GIFT", "IF(DOB_MONTH = IF(PAYROLL_MONTH = 12, 1, PAYROLL_MONTH + 1), 750, 0)"),
            Component("2", "EXTRA", "GIFT * 10%"), Component("3", "PERIOD", "PAYROLL_MONTH")];
        var stored = new Dictionary<string, decimal> { ["GIFT"] = 100, ["EXTRA"] = 10, ["PERIOD"] = 1 };
        Assert.Equal(834, Calculate(components, overrides: stored, dob: "1990-10-01").NetPay);
        Assert.Equal(9, Calculate(components, overrides: stored, dob: "1990-09-30").NetPay);
        Assert.Equal(9, Calculate(components, overrides: stored).NetPay);
    }

    [Fact]
    public void StoredEmployeeCategoryDrivesRegularPayrollAndItsDependentComponents()
    {
        var oldAmounts = new Dictionary<string, decimal> { ["BASIC"] = 2000, ["HRA"] = 999, ["FIXED"] = 50 };
        object[] components =
        [
            Component("1", "BASIC", "MONTHLY_CTC * IF(SKILL_IS_SEMI_SKILLED, 14%, 13%)", prorata: true),
            Component("2", "HRA", "BASIC * 10%", prorata: true),
            Component("3", "FIXED", "1000", calculation: "Fixed Amount")
        ];
        var row = Calculate(components, days: 15, annualCtc: 120000, overrides: oldAmounts, skillCategory: "Semi Skilled");
        Assert.Equal(700, Amount(row, "BASIC"));
        Assert.Equal(70, Amount(row, "HRA"));
        Assert.Equal(50, Amount(row, "FIXED"));
    }

    [Theory]
    [InlineData(false, 0, 125, 25)]
    [InlineData(true, 0, 0, 0)]
    [InlineData(true, 2000, 2000, 400)]
    public void Dated_bulk_inputs_respect_defaults_explicit_zero_and_derived_formulas(bool hasEmployeeAmount, decimal employeeAmount, decimal basic, decimal hra)
    {
        var amounts = new Dictionary<string, decimal> { ["2"] = 777 };
        if (hasEmployeeAmount) amounts["1"] = employeeAmount;
        var row = Calculate([Component("1", "BASIC", "125", calculation: "Fixed Amount"), Component("2", "HRA", "BASIC * 20%")],
            overrides: amounts, annualCtc: 0, bulkSalaryInputs: true);
        Assert.Equal(basic, Amount(row, "BASIC"));
        Assert.Equal(hra, Amount(row, "HRA"));
        Assert.Equal(basic + hra, row.NetPay);
    }

    [Fact]
    public void Assigned_policy_uses_period_manual_inputs_and_explicit_zero_but_recalculates_old_formula_outputs()
    {
        var oldInputs = new Dictionary<string, decimal> { ["BASIC"] = 20000, ["HRA"] = 999, ["TEL"] = 0 };
        object[] components = [Component("1", "BASIC", "0", calculation: "Fixed Amount"),
            Component("2", "HRA", "BASIC * 5%"), Component("3", "TEL", "1000", calculation: "Fixed Amount")];
        var row = Calculate(components, overrides: oldInputs, annualCtc: 0, salaryInputTemplateId: "october-reviewed");
        Assert.Equal(20000, Amount(row, "BASIC"));
        Assert.Equal(1000, Amount(row, "HRA"));
        Assert.Equal(0, Amount(row, "TEL"));
        Assert.Equal(21000, row.NetPay);
        var noSalaryData = Calculate(components, annualCtc: 0, salaryInputTemplateId: "");
        Assert.Equal(1000, noSalaryData.NetPay);
    }

    [Fact]
    public void New_assignment_runs_zero_constant_and_formulas_without_existing_employee_amounts_or_ctc()
    {
        var row = Calculate([Component("1", "BASIC", "0"), Component("2", "HRA", "BASIC + 2")],
            overrides: [], annualCtc: 0, bulkSalaryInputs: true);
        Assert.Equal(0m, Amount(row, "BASIC"));
        Assert.Equal(2m, Amount(row, "HRA"));
    }

    [Fact]
    public void Employee_can_override_a_positive_daily_rate_with_zero()
    {
        var daily = Component("1", "DAILY", "625", calculation: "Daily Rate");
        var row = Calculate([daily], days: 10, overrides: new() { ["1"] = 0 }, annualCtc: 0, bulkSalaryInputs: true);
        Assert.Equal(0m, Amount(row, "DAILY"));
        Assert.Equal(0m, row.NetPay);
    }

    [Theory]
    [InlineData("208", "Professional Tax", 208)]
    [InlineData("0", "Professional Tax", 0)]
    [InlineData("208", "None", 408)]
    public void ExplicitProfessionalTaxTypePreventsASecondAutomaticPolicyCharge(string formula,string statutoryType,decimal expected)
    {
        var policy=new{pt=true,ptState="Synthetic state",ptStateSlabs=new[]{new{state="Synthetic state",salaryFrom="0",salaryTo="9999999",deductionAmount="200",active=true}}};
        var row=Calculate([Component("1","WAGE","30000"),Component("2","CUSTOM_CHARGE",formula,"Deduction",statutory:statutoryType)],tds:0,statutory:policy);
        Assert.Equal(expected,row.StatutoryDeductions);
        Assert.Equal(30000-expected,row.NetPay);
        Assert.Equal(statutoryType=="Professional Tax"?0:200,Amount(row,"PT"));
    }

    [Fact]
    public void PeriodEmployerBenefitsStayOutsideCashEarningsNetAndTaxablePay()
    {
        var row=Calculate([Component("1","WAGE","1000"),Component("2","PF","100","Deduction"),Component("3","ER","50","Benefit")],tds:0,
            adjustments:[new(){ComponentCode="EXTRA",AdjustmentType="Earning",Amount=100,Taxable=true},new(){ComponentCode="REIMB",AdjustmentType="Reimbursement",Amount=40,Taxable=true},new(){ComponentCode="REC",AdjustmentType="Deduction",Amount=30},new(){ComponentCode="ER",AdjustmentType="Benefit",Amount=20,Taxable=true}]);
        Assert.Equal(1000,row.GrossPay);Assert.Equal(140,row.OneTimeEarnings);Assert.Equal(30,row.OneTimeDeductions);Assert.Equal(1010,row.NetPay);
        Assert.Equal(70,Amount(row,"ER"));Assert.Equal(1140,Amount(row,"TAXABLE_PAY"));
    }

    [Theory]
    [InlineData("UNKNOWN + 1")]
    [InlineData("10 / 0")]
    [InlineData("MIN(10,20")]
    [InlineData("10 +")]
    [InlineData("10 20")]
    [InlineData("ROUND(10,99)")]
    [InlineData("BOGUS(10)")]
    [InlineData("")]
    public void InvalidFormulasFailInsteadOfPayingZero(string formula) => Assert.Throws<InvalidOperationException>(() => Calculate([Component("1", "WAGE", formula)]));

    [Fact]
    public void CircularDependenciesFail() => Assert.Throws<InvalidOperationException>(() => Calculate([Component("1", "A", "B"), Component("2", "B", "A")]));

    [Theory]
    [InlineData(0)]
    [InlineData(18000)]
    public void ExplicitEmployeeAmountWorksWithoutMasterDefault(decimal amount)
    {
        var row = Calculate([Component("1", "WAGE", "", prorata: true, calculation: "Fixed Amount")], 15, new() { ["1"] = amount });
        Assert.Equal(amount / 2, row.GrossPay);
    }

    [Fact]
    public void MissingFixedAmountCannotBecomeZero() => Assert.Throws<InvalidOperationException>(() => Calculate([Component("1", "WAGE", "", calculation: "Fixed Amount")]));

    [Fact]
    public void DependenciesAreResolvedBeforeTheirConsumers()
    {
        var row = Calculate([Component("1", "WAGE", "15414", priority: 100, prorata: true), Component("2", "PF", "MIN(WAGE_EARNED,15000)*12%", "Deduction", priority: 1)], 14);
        Assert.Equal(7193.20m, row.GrossPay);
        Assert.Equal(863.18m, Amount(row, "PF"));
    }

    [Fact]
    public void EarningsSumCountsEachEarningOnceAndExcludesDeductions()
    {
        var row = Calculate([Component("1", "BASIC", "10000"), Component("2", "RECOVERY", "1000", "Deduction", 20), Component("3", "FEE", "SUM(EARNINGS)*10%", "Deduction", 30)]);
        Assert.Equal(1000m, Amount(row, "FEE"));
    }

    [Fact]
    public void ResidualDoesNotCountMonthlyAndEarnedAliases()
    {
        var row = Calculate([Component("1", "BASIC", "10000"), Component("2", "ALLOWANCE", "", priority: 20, calculation: "Residual / Balancing")]);
        Assert.Equal(20000m, Amount(row, "ALLOWANCE"));
        Assert.Equal(30000m, row.GrossPay);
    }

    [Fact]
    public void EmployeeOverrideFlowsThroughEarnedDependencies()
    {
        var row = Calculate([Component("1", "WAGE", "10000", prorata: true, calculation: "Fixed Amount"), Component("2", "TAX", "WAGE_EARNED*10%", "Deduction", 20)], 15, new() { ["1"] = 20000, ["2"] = 2000 });
        Assert.Equal(10000m, row.GrossPay);
        Assert.Equal(1000m, Amount(row, "TAX"));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(300)]
    public void ProjectedTdsReplacesTemplateAndSeedEvenWhenZero(int projected)
    {
        var row = Calculate([Component("1", "WAGE", "10000"), Component("2", "CLIENT_TAX", "200", "Deduction", 20, statutory: "TDS")], tds: projected, seedTds: 100);
        Assert.Equal(projected, row.ManualTds);
        Assert.Equal(projected, row.StatutoryDeductions);
    }

    [Fact]
    public void ManualTdsTotalIncludesExistingTdsWhenProjectionIsDisabled()
    {
        var row = Calculate([Component("1", "WAGE", "10000")], seedTds: 100);
        Assert.Equal(100, row.ManualTds);
        Assert.Equal(100, row.StatutoryDeductions);
    }

    [Fact]
    public void TaxableSnapshotExcludesBenefitsAndNonTaxableReimbursements()
    {
        var row = Calculate([Component("1", "WAGE", "10000"), Component("2", "BENEFIT", "2000", "Benefit"), Component("3", "REIMBURSE", "1000", "Reimbursement", taxable: false)], adjustments: [new() { Amount = 500, Taxable = false, AdjustmentType = "Earning" }, new() { Amount = 250, Taxable = true, AdjustmentType = "Earning" }]);
        Assert.Equal(10250, Amount(row, "TAXABLE_PAY"));
    }

    [Fact]
    public void TemplateFromAnotherClientIsRejected() => Assert.Throws<InvalidOperationException>(() => Calculate([Component("1", "WAGE", "1000")], client: "12"));

    [Fact]
    public void SharedTemplateClientScopeIsSupported() => Assert.Equal(1000, Calculate([Component("1", "WAGE", "1000")], client: "12:Other;11:Test").GrossPay);

    [Fact]
    public void NumericPercentageUsesCtcRatherThanLiteralAmount() => Assert.Equal(3000, Calculate([Component("1", "WAGE", "10", calculation: "Percentage of CTC")]).GrossPay);

    [Fact]
    public void ComponentPercentageResolvesItsBaseFirst()
    {
        var row = Calculate([Component("1", "BASIC", "10000", priority: 100), Component("2", "HRA", "40%", priority: 1, calculation: "Percentage of Component")]);
        Assert.Equal(4000, Amount(row, "HRA"));
    }

    [Fact]
    public void LegacyRoundedDerivedAmountDoesNotBecomeAnOverride()
    {
        var row = Calculate([Component("1", "WAGE", "15414", prorata: true), Component("2", "ESI", "WAGE_EARNED*0.75%", "Deduction", 20)], 14, new() { ["1"] = 15414, ["2"] = 116 });
        Assert.Equal(53.95m, Amount(row, "ESI"));
    }

    [Theory]
    [InlineData(0, 30, 0)]
    [InlineData(22, 30, 15400)]
    [InlineData(22.5, 30, 15750)]
    [InlineData(28, 28, 19600)]
    [InlineData(31, 31, 21700)]
    public void DailyWagesUsePayableUnitsOnceWithoutCtc(decimal days, int payrollDays, decimal expected)
    {
        var row = Calculate([Component("1", "DAILY_WAGES", "700", prorata: true, calculation: "Daily Rate")], days, annualCtc: 0, payrollDays: payrollDays);
        Assert.Equal(expected, row.GrossPay);
        Assert.Equal(700 * payrollDays, row.MonthlyGross);
        using var doc = JsonDocument.Parse(row.DetailsJson);
        var line = doc.RootElement[0];
        Assert.Equal(700, line.GetProperty("rate").GetDecimal());
        Assert.Equal(days, line.GetProperty("units").GetDecimal());
        Assert.False(line.GetProperty("ProRata").GetBoolean());
    }

    [Theory]
    [InlineData(28)]
    [InlineData(30)]
    [InlineData(31)]
    public void EmployeeDailyRateAndEarnedFormulaDoNotFreezeMonthlyDeductions(int payrollDays)
    {
        var row = Calculate([Component("1", "DAILY_WAGES", "700", calculation: "Daily Rate"), Component("2", "DEDUCTION", "DAILY_WAGES_EARNED*5%", "Deduction", 20)], 22, new() { ["1"] = 850, ["2"] = 1275 }, annualCtc: 0, payrollDays: payrollDays);
        Assert.Equal(18700, row.GrossPay);
        Assert.Equal(935, Amount(row, "DEDUCTION"));
    }

    [Fact]
    public void DailyRateCanSupplyThePublishedPfMonthlyEquivalent()
    {
        var version = new PfPolicyVersion { Id = "daily-v1", ClientId = 11, SalaryStructureId = "1", BaseComponentCode = "DAILY_WAGES", EffectiveFrom = new(2026, 9, 1), CeilingBasis = "CalendarDays", Contributions = [new() { ComponentId = "2", ComponentCode = "PF", StatutoryType = "PF Employee", RatePercent = 12, MonthlyWageCeiling = null }] };
        var row = Calculate([Component("1", "DAILY_WAGES", "700", calculation: "Daily Rate"), Component("2", "PF", "0", "Deduction", 20, statutory: "PF Employee")], 22, annualCtc: 0, pfPeriod: new(new(2026, 9, 1), new(2026, 9, 30), [version], []));
        Assert.Equal(15400, row.GrossPay);
        Assert.Equal(1848, Amount(row, "PF"));
        Assert.Contains("pfPolicy", row.DetailsJson);
    }

    [Theory]
    [InlineData("0")]
    [InlineData("-700")]
    [InlineData("WAGE")]
    public void InvalidDailyRatesFail(string value) => Assert.Throws<InvalidOperationException>(() => Calculate([Component("1", "DAILY_WAGES", value, calculation: "Daily Rate")], annualCtc: 0));

    [Fact]
    public void DailyRateTemplateCannotBeSelectedAsImplicitClientFallback() => Assert.Throws<InvalidOperationException>(() => Calculate([Component("1", "DAILY_WAGES", "700", calculation: "Daily Rate")], salaryStructureId: ""));

    [Fact]
    public void ExistingMonthlyClientFallbackStillWorks() => Assert.Equal(18000, Calculate([Component("1", "WAGE", "18000", calculation: "Fixed Amount")], salaryStructureId: "").GrossPay);
}
