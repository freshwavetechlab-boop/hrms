using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class SalaryTaxCalculationTests
{
    private static readonly TaxSlab[] Slabs =
    [
        new() { IncomeTo=400_000 },
        new() { IncomeFrom=400_000,IncomeTo=800_000,RatePercent=5 },
        new() { IncomeFrom=800_000,IncomeTo=1_200_000,RatePercent=10 },
        new() { IncomeFrom=1_200_000,IncomeTo=1_600_000,RatePercent=15 },
        new() { IncomeFrom=1_600_000,IncomeTo=2_000_000,RatePercent=20 },
        new() { IncomeFrom=2_000_000,IncomeTo=2_400_000,RatePercent=25 },
        new() { IncomeFrom=2_400_000,RatePercent=30 }
    ];

    [Theory]
    [InlineData(1_200_000, true, 0)]
    [InlineData(1_200_000, false, 60_000)]
    [InlineData(1_201_000, true, 1_000)]
    [InlineData(1_300_000, true, 75_000)]
    public void ResidentRebateAndMarginalReliefUseApplicableSlabs(int income,bool resident,int expected)
    {
        var tax=SalaryTaxCalculation.SlabTax(income,Slabs);
        var rule=new TaxRebateRule { IncomeLimit=1_200_000,RebateAmount=60_000 };
        Assert.Equal(expected,tax-SalaryTaxCalculation.Rebate(income,tax,rule,"New",resident));
    }

    [Fact]
    public void NewSurchargeContinuesAboveSharedScheduleAndReceivesThresholdRelief()
    {
        TaxSurcharge[] brackets =
        [
            new() { IncomeFrom=20_000_000.01m,IncomeTo=50_000_000,SurchargePercent=25 },
            new() { IncomeFrom=10_000_000.01m,IncomeTo=20_000_000,SurchargePercent=15 },
            new() { IncomeFrom=5_000_000.01m,IncomeTo=10_000_000,SurchargePercent=10 },
            new() { IncomeTo=5_000_000 }
        ];
        var highTax=SalaryTaxCalculation.SlabTax(60_000_000,Slabs);
        Assert.Equal((highTax/4,0m),SalaryTaxCalculation.Surcharge(60_000_000,highTax,"New",brackets,Slabs));
        var income=5_001_000m;
        var tax=SalaryTaxCalculation.SlabTax(income,Slabs);
        var (surcharge,relief)=SalaryTaxCalculation.Surcharge(income,tax,"New",brackets,Slabs);
        Assert.Equal(SalaryTaxCalculation.SlabTax(5_000_000,Slabs)+1_000,tax+surcharge-relief);
    }

    [Fact]
    public void HraUsesLeastOfReceivedSalaryLimitAndRentReduction()
    {
        var rule=new TaxHraRule();
        var period=new ReviewedHraPeriod(new(2026,4,1),new(2026,4,30),25_000,50_000,27_000,true);
        Assert.Equal(22_000,SalaryTaxCalculation.HraExemption(period,rule));
        Assert.Equal(20_000,SalaryTaxCalculation.HraExemption(period with { Metro=false },rule));
        Assert.Equal(0,SalaryTaxCalculation.HraExemption(period with { RentPaid=4_000 },rule));
    }

    [Theory]
    [InlineData("Old", true, 1967, 3, 31, 50_000)]
    [InlineData("Old", true, 1967, 4, 1, 50_000)]
    [InlineData("Old", true, 1967, 4, 2, 52_500)]
    [InlineData("Old", true, 1947, 3, 31, 40_000)]
    [InlineData("Old", false, 1947, 3, 31, 52_500)]
    [InlineData("New", true, 1947, 3, 31, 52_500)]
    public void OldRegimeAgeThresholdsUseResidenceAndAgeAtTaxYearEnd(string regime, bool resident, int year, int month, int day, int expected)
    {
        TaxSlab[] ordinarySlabs =
        [
            new() { IncomeTo=250_000 },
            new() { IncomeFrom=250_000, IncomeTo=500_000, RatePercent=5 },
            new() { IncomeFrom=500_000, IncomeTo=1_000_000, RatePercent=20 },
            new() { IncomeFrom=1_000_000, RatePercent=30 }
        ];
        var slabs = SalaryTaxCalculation.ApplyResidentOldAgeRelief(ordinarySlabs, regime, resident, new(year, month, day), new(2027, 3, 31));
        Assert.Equal(expected, SalaryTaxCalculation.SlabTax(700_000, slabs));
    }

    [Fact]
    public void AprilPaymentBelongsToNextTaxYearEvenForMarchPayroll()
    {
        var march=new DateTime(2026,3,31);
        var april=new DateTime(2026,4,1);
        Assert.Equal("2025-26",SalaryTaxCalculation.TaxYear(march));
        Assert.Equal("2026-27",SalaryTaxCalculation.TaxYear(april));
        Assert.False(SalaryTaxCalculation.SameWithholdingMonth(march,april));
        Assert.True(SelectedPayRunDraft.ValidSalaryPaymentDate(new CreatePayRunRequest { PayPeriod="2026-03",PayDate=new(2026,4,1) }));
        Assert.False(SelectedPayRunDraft.ValidSalaryPaymentDate(new CreatePayRunRequest { PayPeriod="2026-03",PayDate=new(2026,2,28) }));
    }

    [Fact]
    public void StatutoryRoundingUsesTenRupees()
    {
        Assert.Equal(1_200_000,SalaryTaxCalculation.RoundToTenRupees(1_200_004.99m));
        Assert.Equal(1_200_010,SalaryTaxCalculation.RoundToTenRupees(1_200_005m));
    }
}
