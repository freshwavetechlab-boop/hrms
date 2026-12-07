using static Payroll.API.Repositories.ReportingRepository;

namespace Payroll.API.Tests.Repositories;

public class ClientBillingSalaryColumnTests
{
    private static BillingComponentColumn Component(string code, string name, string category = "Earning") =>
        new(category, code, name, 1, name);

    [Fact]
    public void Template_components_are_selectable_even_before_a_month_has_approved_payroll()
    {
        var result = BuildFinalBillingReport([], [], [], false, [], [],
            [Component("HRA", "Housing"), Component("HRA", "Housing"), Component("EE_ESI", "ESIC", "Deduction")]);

        Assert.Equal(new[] { "Housing", "ESIC (EE_ESI)" }, result.SalaryComponentColumns);
        Assert.Contains("Housing", result.OptionalColumns!);
        Assert.DoesNotContain("Housing", result.Columns);
        Assert.Contains("ESIC", result.Columns);
        Assert.Empty(result.Rows);
    }

    [Fact]
    public void Saved_column_keeps_its_label_and_zero_while_configured_only_component_has_no_saved_amount()
    {
        var employee = new BillingEmployeeRow(1, "2026-07", "Test", "Regular", "Approved", 11, 1, "T1",
            "Test Employee", "", 31, 31, 0, 0, 0, 0, 0, "Client", 10, "Site", 14000, 31);
        var line = new BillingComponentLine(11, "BASIC", "Basic Pay", "Earning", "", "None", 0, 1);
        var result = BuildFinalBillingReport([employee], new() { [11] = [line] }, [Component("BASIC", "Basic Pay")],
            false, [], [], [Component("basic", "Renamed Basic Pay"), Component("ALLOW", "Basic Pay")]);

        Assert.Equal(new[] { "Basic Pay", "Basic Pay (ALLOW)" }, result.SalaryComponentColumns);
        Assert.Contains("Basic Pay", result.Columns);
        Assert.Contains("Basic Pay (ALLOW)", result.OptionalColumns!);
        var row = Assert.Single(result.Rows);
        Assert.Equal(0m, row["Basic Pay"]);
        Assert.Null(row.GetValueOrDefault("Basic Pay (ALLOW)"));
    }
}
