using System.Text.Json.Serialization;

namespace Payroll.API.Models;

public sealed record PayrollLocationPayslipSummary(int EmployeeId, string EmployeeCode, string EmployeeName,
    string PartKey, int WorkLocationId, string WorkLocationName, decimal GrossPay, decimal TotalDeductions,
    decimal NetPay, decimal? PresentDays, decimal PayableDays);

public sealed record PayrollLocationPayslipSite(int WorkLocationId, string WorkLocationName, bool Selectable);
public sealed record PayrollLocationPayslipIssue(int EmployeeId, string EmployeeCode, string EmployeeName,
    IReadOnlyList<PayrollLocationPayslipSite> Locations, int MasterLocationId, string MasterLocationName, string? Version);
public sealed record PayrollLocationPayslipReview(IReadOnlyList<PayrollLocationPayslipSummary> Slips,
    IReadOnlyList<PayrollLocationPayslipIssue> Issues);

public sealed record PayslipLocationChoice(int EmployeeId, int WorkLocationId, string Version);
public sealed record SavePayslipLocationsRequest(int ClientId, string PayPeriod, bool Confirmed, List<PayslipLocationChoice> Rows);
public sealed record SavedPayslipLocations(int PayRunId, int ClientId, string PayPeriod, int SavedCount, int MasterChanges);

public sealed record PayrollLocationPayslipDocument(int EmployeeId, string EmployeeCode, string EmployeeName,
    string PartKey, int WorkLocationId, string WorkLocationName, decimal GrossPay, decimal TotalDeductions,
    decimal NetPay, decimal? PresentDays, decimal PayableDays, string FileName, string Html)
{
    [JsonIgnore] public ExcelPayslipRow PrintSnapshot { get; init; } = new();
}
