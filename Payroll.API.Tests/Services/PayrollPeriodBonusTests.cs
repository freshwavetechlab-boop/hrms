using System.Reflection;
using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

public class PayrollPeriodBonusTests
{
    [Theory]
    [InlineData(false, "BASIC * 0.5%", 150)]
    [InlineData(true, "BASIC * 0.5%", 75)]
    [InlineData(true, "BASIC_EARNED * 0.5%", 75)]
    [InlineData(true, "BASIC_MONTHLY * 0.5%", 150)]
    public void Selected_bonus_uses_monthly_or_earned_pay_once(bool prorata, string formula, decimal expected)
    {
        var row = Calculate(2, prorata, formula);
        Assert.Equal(30000m, row.MonthlyGross);
        Assert.Equal(15000m, row.GrossPay);
        Assert.Equal(expected, row.OneTimeEarnings);
        Assert.Equal(15000m + expected, row.NetPay);
        using var details = JsonDocument.Parse(row.DetailsJson);
        var bonus = Assert.Single(details.RootElement.EnumerateArray(), line => line.GetProperty("Id").GetString() == "PERIOD_BONUS");
        Assert.Equal("Performance bonus", bonus.GetProperty("Name").GetString());
        Assert.Equal(expected, bonus.GetProperty("amount").GetDecimal());
        Assert.Equal(formula, bonus.GetProperty("periodBonus").GetProperty("Formula").GetString());
        var taxable = Assert.Single(details.RootElement.EnumerateArray(), line => line.GetProperty("Id").GetString() == "TAXABLE_PAY");
        Assert.Equal(15000m + expected, taxable.GetProperty("amount").GetDecimal());
    }

    [Fact]
    public void Bonus_defaults_off_and_keeps_existing_earnings_and_recoveries()
    {
        Assert.Equal(0m, Calculate(null).OneTimeEarnings);
        var manualBonus = new PayrollAdjustment { ComponentId = 2, ComponentCode = "PERIOD_BONUS", AdjustmentType = "Earning", Amount = 100 };
        Assert.Equal(100m, Calculate(2, adjustments: [manualBonus]).OneTimeEarnings);

        var recovery = new PayrollAdjustment { ComponentId = 2, ComponentCode = "PERIOD_BONUS", AdjustmentType = "Deduction", Amount = 25 };
        var row = Calculate(2, adjustments: [recovery]);
        Assert.Equal(150m, row.OneTimeEarnings);
        Assert.Equal(25m, row.OneTimeDeductions);

        var recurring = Calculate(2, recurring: true);
        Assert.Equal(0m, recurring.OneTimeEarnings);
        Assert.Equal(15150m, recurring.GrossPay);
    }

    private static PayRunEmployee Calculate(long? selectedBonus, bool prorata = false, string formula = "BASIC * 0.5%",
        bool recurring = false, PayrollAdjustment[]? adjustments = null)
    {
        var repository = typeof(PayRunRepository);
        var employeeType = repository.GetNestedType("PayRunSourceEmployee", BindingFlags.NonPublic)!;
        var employee = Activator.CreateInstance(employeeType)!;
        employeeType.GetProperty("Id")!.SetValue(employee, 1);
        employeeType.GetProperty("ClientId")!.SetValue(employee, 10);
        employeeType.GetProperty("EmployeeCode")!.SetValue(employee, "TEST");
        employeeType.GetProperty("AnnualCtc")!.SetValue(employee, 360000m);
        employeeType.GetProperty("SalaryStructureId")!.SetValue(employee, "1");
        var components = new[]
        {
            new { id = "1", code = "BASIC", name = "Basic", calculationType = "Fixed Amount", formula = "30000", proRata = true },
            new { id = "2", code = "PERIOD_BONUS", name = "Performance bonus", calculationType = "Formula", formula, proRata = prorata },
        };
        var lines = components.Take(recurring ? 2 : 1).Select(component => new { componentId = component.id });
        var setup = JsonSerializer.Serialize(new { salaryComponents = components,
            salaryStructures = new[] { new { id = "1", clientId = "10", active = true, lines } } });
        const BindingFlags flags = BindingFlags.NonPublic | BindingFlags.Static;
        var bonus = repository.GetMethod("ResolvePeriodBonus", flags)!.Invoke(null, [selectedBonus, "Regular", setup]);
        return (PayRunEmployee)repository.GetMethod("BuildEmployeeForPeriod", flags)!.Invoke(null,
            [1, employee, setup, "2026-12", 30, 15m, 15m, adjustments ?? [], 0m, 0m, -1m, false, "TDS", bonus])!;
    }
}
