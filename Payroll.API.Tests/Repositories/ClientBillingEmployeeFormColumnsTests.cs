using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public class ClientBillingEmployeeFormColumnsTests
{
    [Fact]
    public void Custom_fields_use_readable_headings_and_keep_duplicates_distinct_from_payroll_and_master_fields()
    {
        EmployeeFieldColumn Field(string form, string label)
        {
            var field = new DynamicFormField { StableFieldCode = "DETAIL", Label = label };
            var code = EmployeeAttributeRepository.FieldKey(new() { FormCode = form, InfotypeCode = "0002" }, field);
            return new(code, $"{label} [{code}]", "0002", 1, field);
        }
        var unique = Field("OTHER", "Emergency contact");
        var first = Field("FORM_A", "Contact person");
        var second = Field("FORM_B", "Contact person");
        var payroll = Field("EXTRA", "Invoice");
        var master = Field("CUSTOM_ID", "Aadhaar");
        var columns = ReportingRepository.FinalEmployeeFormColumns([unique, first, second, payroll, master]);
        Assert.Equal(unique, columns["Emergency contact"]);
        foreach (var field in new[] { first, second, payroll, master })
            Assert.Equal(field.Code, columns[field.Header].Code);
    }

    [Fact]
    public void Report_filter_json_cannot_enable_access_to_employee_details()
    {
        var filter = System.Text.Json.JsonSerializer.Deserialize<ReportFilter>(
            """{"IncludeEmployeeMasterColumns":true,"IncludeEmployeeFormColumns":true,"EmployeeFields":["Aadhaar"]}""")!;
        Assert.False(filter.IncludeEmployeeMasterColumns);
        Assert.False(filter.IncludeEmployeeFormColumns);
        Assert.Empty(filter.EmployeeFields);
    }
}
