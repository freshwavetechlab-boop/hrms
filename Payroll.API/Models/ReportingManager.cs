namespace Payroll.API.Models;

public sealed class ReportingManagerContact
{
    public string DisplayName { get; set; } = "";
    public string Email { get; set; } = "";
    public string Mobile { get; set; } = "";
}

public sealed class ReportingManagerEntry
{
    public int Id { get; set; }
    public string DisplayName { get; set; } = "";
    public string Email { get; set; } = "";
    public string Mobile { get; set; } = "";
    public int? EmployeeId { get; set; }
    public int AssignedCount { get; set; }
    public bool CanEdit { get; set; }
    public bool CanResetPassword { get; set; }
    public bool CanRemove { get; set; }
}
