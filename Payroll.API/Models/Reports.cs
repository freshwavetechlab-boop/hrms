using System.Text.Json.Serialization;

namespace Payroll.API.Models;

public class ReportFilter
{
    public int ClientId { get; set; }
    public string? EmploymentType { get; set; }
    public string? EmployeeCategory { get; set; }
    public bool ActiveOnly { get; set; }
    public string? Department { get; set; }
    public int? WorkLocationId { get; set; }
    public int? BillingRegionId { get; set; }
    public string? BillingState { get; set; }
    public string? FromDate { get; set; }
    public string? ToDate { get; set; }
    public string? Month { get; set; }
    public int? PayRunId { get; set; }
    public int? EmployeeId { get; set; }
    public string? ComponentCode { get; set; }
    internal bool IncludeEmployeeMasterColumns { get; init; }
    internal bool IncludeEmployeeFormColumns { get; init; }
    internal string[] EmployeeFields { get; init; } = [];
}

public class ReportResult
{
    public string Title { get; set; } = string.Empty;
    public List<string> Columns { get; set; } = [];
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<string>? OptionalColumns { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<string>? EmployeeColumns { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<string>? SalaryComponentColumns { get; init; }
    public List<Dictionary<string, object?>> Rows { get; set; } = [];
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<string>? BillingIssues { get; set; }
}
