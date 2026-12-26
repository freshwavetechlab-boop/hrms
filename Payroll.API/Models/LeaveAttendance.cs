namespace Payroll.API.Models;

public class LeaveAttendanceSetup
{
    public int ClientId { get; set; }
    public bool IsEnabled { get; set; }
    public List<LeaveAttendanceSetupStep> Steps { get; set; } = [];
}

public class LeaveAttendanceSetupStep
{
    public string Code { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string Description { get; set; } = string.Empty;
    public string Status { get; set; } = "Not Started";
    public bool IsMandatory { get; set; }
    public bool CanDisable { get; set; } = true;
    public DateTime? UpdatedAt { get; set; }
}

public class UpdateLeaveAttendanceModuleRequest
{
    public int ClientId { get; set; }
    public bool IsEnabled { get; set; }
}

public class UpdateLeaveAttendanceStepRequest
{
    public int ClientId { get; set; }
    public string Status { get; set; } = string.Empty;
}

public class LeaveAttendancePreferences
{
    public int Id { get; set; }
    public int ClientId { get; set; }
    public int? WorkLocationId { get; set; }
    public string WorkLocationName { get; set; } = "All locations";
    public string WorkWeek { get; set; } = string.Empty;
    public int AttendanceCycleStartDay { get; set; } = 1;
    public int AttendanceCycleEndDay { get; set; } = 25;
    public int PayrollReportGenerationDay { get; set; } = 28;
    public bool IncludeLeaveEncashmentInPayRun { get; set; }
    public int? LeaveEncashmentSalaryComponentId { get; set; }
    public DateTime? CreatedAt { get; set; }
    public DateTime? UpdatedAt { get; set; }
}

public class SaveLeaveAttendancePreferencesRequest
{
    public int ClientId { get; set; }
    public int? WorkLocationId { get; set; }
    public string WorkWeek { get; set; } = string.Empty;
    public int AttendanceCycleStartDay { get; set; }
    public int AttendanceCycleEndDay { get; set; }
    public int PayrollReportGenerationDay { get; set; }
    public bool IncludeLeaveEncashmentInPayRun { get; set; }
    public int? LeaveEncashmentSalaryComponentId { get; set; }
}

public class AttendanceSettings
{
    public string? ResolutionError { get; set; }
    public bool RequiresPunches { get; set; }
    internal bool UsesClientGraceRules { get; set; }
    public int? ShiftId { get; set; }
    [System.Text.Json.Serialization.JsonIgnore]
    public AttendanceShift? Shift { get; set; }
    public AttendanceRules Rules { get; set; } = new();
    public int Id { get; set; }
    public int ClientId { get; set; }
    public TimeSpan CheckInTime { get; set; } = new(9, 0, 0);
    public TimeSpan CheckOutTime { get; set; } = new(18, 0, 0);
    public string WorkingHoursCalculation { get; set; } = "First check-in and last check-out";
    public decimal MinimumHoursForHalfDay { get; set; } = 4;
    public decimal MinimumHoursForFullDay { get; set; } = 8;
    public decimal MaximumHoursAllowedForFullDay { get; set; } = 12;
    public bool AllowRegularizationRequests { get; set; } = true;
    public string RegularizationWindow { get; set; } = "Anytime";
    public int PastDaysAllowed { get; set; } = 7;
    public bool RestrictRegularizationRequestsPerMonth { get; set; }
    public int MaxRegularizationRequestsPerMonth { get; set; } = 3;
    public DateTime? CreatedAt { get; set; }
    public DateTime? UpdatedAt { get; set; }
}

public class SaveAttendanceSettingsRequest : AttendanceSettings { }

public sealed record SaveDefaultAttendancePolicyRequest(int ClientId, string? From, string? To, string? WorkWeek = null,
    SaveAttendanceSettingsRequest? AttendanceRules = null, int? AttendanceCycleStartDay = null, int? AttendanceCycleEndDay = null)
{
    public SalaryDivisorPolicy? SalaryDivisorPolicy { get; init; }
    private int? attendanceCutoffDay;
    internal bool AttendanceCutoffDaySpecified { get; private set; }

    public int? AttendanceCutoffDay
    {
        get => attendanceCutoffDay;
        init
        {
            attendanceCutoffDay = value;
            AttendanceCutoffDaySpecified = true;
        }
    }
}

public sealed record DefaultAttendancePolicy(int ClientId, string From, string To, bool IsConfigured,
    string WorkWeek, int AttendanceCycleStartDay, int AttendanceCycleEndDay, AttendanceSettings AttendanceRules, int? AttendanceCutoffDay)
{
    public IReadOnlyList<SalaryDivisorPolicy> SalaryDivisorPolicies { get; init; } = [];
}

public sealed record SalaryDivisorPolicy(string EffectiveMonth, string Mode, int? FixedDays, List<SalaryDivisorCategoryRule> CategoryRules,
    bool AllowPayableAbovePayrollDays = false);
public sealed record EmployeePayableProfile(string EffectiveMonth, bool? AllowPayableAbovePayrollDays);
public sealed record EmployeeDivisorProfile(int EmployeeId, string EffectiveMonth, string Mode, int? FixedDays);
public sealed record EmployeeCycleProfile(string EffectiveMonth, int? StartDay, int? EndDay);
public sealed record SaveEmployeeDivisorRequest(int ClientId, int[] EmployeeIds, string EffectiveMonth, string Mode, int? FixedDays,
    bool UpdateCycle = false, int? CycleStartDay = null, int? CycleEndDay = null, bool UpdateDivisor = true,
    bool UpdatePayableRule = false, bool? AllowPayableAbovePayrollDays = null);
public sealed record SalaryDivisorCategoryRule(string Category, int? WorkLocationId, int FixedDays);

public class GeoFenceRule
{
    public int Id { get; set; }
    public int ClientId { get; set; }
    public string Name { get; set; } = string.Empty;
    public string ScopeType { get; set; } = "Work Location";
    public int? WorkLocationId { get; set; }
    public string WorkLocationName { get; set; } = string.Empty;
    public List<int> EmployeeIds { get; set; } = [];
    public string EmployeeNames { get; set; } = string.Empty;
    public decimal Latitude { get; set; }
    public decimal Longitude { get; set; }
    public int RadiusMeters { get; set; } = 100;
    public int GpsToleranceMeters { get; set; } = 30;
    public string Strictness { get; set; } = "Block outside fence";
    public bool AllowCheckIn { get; set; } = true;
    public bool AllowCheckOut { get; set; } = true;
    public DateTime EffectiveFrom { get; set; } = DateTime.Today;
    public DateTime? EffectiveTo { get; set; }
    public bool IsActive { get; set; } = true;
    public int Priority { get; set; } = 20;
    public DateTime? CreatedAt { get; set; }
    public DateTime? UpdatedAt { get; set; }
}

public class SaveGeoFenceRuleRequest : GeoFenceRule { }

public class GeoFenceEmployeeOption
{
    public int Id { get; set; }
    public int ClientId { get; set; }
    public int WorkLocationId { get; set; }
    public string EmployeeCode { get; set; } = string.Empty;
    public string FirstName { get; set; } = string.Empty;
    public string LastName { get; set; } = string.Empty;
    public string Department { get; set; } = string.Empty;
    public string Designation { get; set; } = string.Empty;
}

public class AttendanceGroup : AttendancePolicyShiftConfig
{
    private int? _attendanceCutoffDay;

    public int? ShiftId { get; set; }
    public string ShiftName { get; set; } = string.Empty;
    public int Id { get; set; }
    public int ClientId { get; set; }
    public string ClientName { get; set; } = string.Empty;
    public string PolicyBatchId { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public int WorkLocationId { get; set; }
    public string WorkLocationName { get; set; } = string.Empty;
    public string Department { get; set; } = string.Empty;
    public string Designation { get; set; } = string.Empty;
    public string WorkWeek { get; set; } = string.Empty;
    public int AttendanceCycleStartDay { get; set; } = 1;
    public int AttendanceCycleEndDay { get; set; } = 25;
    public int PayrollReportGenerationDay { get; set; } = 28;
    public int? AttendanceCutoffDay
    {
        get => _attendanceCutoffDay;
        set { _attendanceCutoffDay = value; AttendanceCutoffDaySpecified = true; }
    }
    internal bool AttendanceCutoffDaySpecified { get; private set; }
    public bool IsActive { get; set; } = true;
    public List<int> EmployeeIds { get; set; } = [];
    public string EmployeeNames { get; set; } = string.Empty;
    public int EmployeeCount { get; set; }
    public DateTime? CreatedAt { get; set; }
    public DateTime? UpdatedAt { get; set; }
}

public class AttendancePolicyReassignment
{
    public int EmployeeId { get; set; }
    public List<int> FromGroupIds { get; set; } = [];
}

public class SaveAttendanceGroupRequest : AttendanceGroup
{
    public List<AttendancePolicyReassignment> Reassignments { get; set; } = [];
}

public class SaveAttendanceGroupBatchRequest : AttendancePolicyShiftConfig
{
    private int? _attendanceCutoffDay;

    public int? ExistingGroupId { get; set; }
    public int? ShiftId { get; set; }
    public string PolicyBatchId { get; set; } = string.Empty;
    public int ClientId { get; set; }
    public string Name { get; set; } = string.Empty;
    public List<int> WorkLocationIds { get; set; } = [];
    public List<string> Departments { get; set; } = [];
    public List<string> Designations { get; set; } = [];
    public string WorkWeek { get; set; } = string.Empty;
    public int AttendanceCycleStartDay { get; set; } = 1;
    public int AttendanceCycleEndDay { get; set; } = 25;
    public int PayrollReportGenerationDay { get; set; } = 28;
    public int? AttendanceCutoffDay
    {
        get => _attendanceCutoffDay;
        set { _attendanceCutoffDay = value; AttendanceCutoffDaySpecified = true; }
    }
    internal bool AttendanceCutoffDaySpecified { get; private set; }
    public bool IsActive { get; set; } = true;
    public List<int> EmployeeIds { get; set; } = [];
    public List<AttendancePolicyReassignment> Reassignments { get; set; } = [];
}

public sealed record MonthlyOvertimeImport(decimal PayableDays, decimal ConvertedHours, decimal Hours, decimal ExpectedHours);

public class EmployeeMonthlyAttendance
{
    public bool AllowPayableAbovePayrollDays { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public MonthlyOvertimeImport? OvertimeImport { get; set; }
    public bool? OvertimeEnabled { get; set; }
    public decimal? ApprovedOvertimeHours { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public decimal? ImportedOvertimeHours { get; set; }
    public decimal? OvertimeShiftHours { get; set; }
    public string SkillCategory { get; set; } = string.Empty;
    public int? PolicyPayrollDays { get; set; }
    public int? PayrollDaysOverride { get; set; }
    public bool UsePolicyPayrollDays { get; set; }
    public int? AttendanceCycleDays { get; set; }
    public string? PayrollDaysIssue { get; set; }
    public int EmployeeId { get; set; }
    public string EmployeeCode { get; set; } = string.Empty;
    public string EmployeeName { get; set; } = string.Empty;
    public string Department { get; set; } = string.Empty;
    public int WorkLocationId { get; set; }
    public int? AttendanceGroupId { get; set; }
    public string AttendanceGroupName { get; set; } = string.Empty;
    public string WorkWeek { get; set; } = string.Empty;
    public int? AttendanceCycleStartDay { get; set; }
    public int? AttendanceCycleEndDay { get; set; }
    public int? PayrollReportGenerationDay { get; set; }
    public string Month { get; set; } = string.Empty;
    public decimal WorkingDays { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public decimal? PayrollDays { get; set; }
    public decimal? PresentDays { get; set; }
    public bool ActualPresenceKnown => PresentDays.HasValue;
    public decimal PayableDays { get; set; }
    public decimal LopDays { get; set; }
    public string SourceType { get; set; } = "Monthly";
    public string Remarks { get; set; } = string.Empty;
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public decimal[]? SplitPayableDays { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public SalarySplitView? SalarySplit { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public MonthlyPresentCalculation? PresentCalculation { get; set; }
    [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    public IReadOnlyList<AttendancePolicyTiming>? PolicyTimings { get; set; }
}

public sealed record AttendancePolicyTiming(TimeSpan CheckIn, TimeSpan CheckOut);

public sealed record MonthlyPresentCalculation(decimal PaidNonWorkDays, decimal WeeklyOffDays, decimal HolidayDays,
    decimal PaidLeaveDays, int EligibleDays, decimal? ActualPresentDays = null, decimal? ActualPayableDays = null,
    string? UnavailableReason = null);

public class SaveMonthlyAttendanceRequest
{
    public int ClientId { get; set; }
    public string Month { get; set; } = string.Empty;
    public List<EmployeeMonthlyAttendance> Rows { get; set; } = [];
    public bool AllowBeforeJoiningDate { get; set; }
}

public class EmployeeDailyAttendance
{
    public int Id { get; set; }
    public int ClientId { get; set; }
    public int EmployeeId { get; set; }
    public DateTime AttendanceDate { get; set; }
    public string Status { get; set; } = "Present";
    public decimal PayableValue { get; set; } = 1;
    public TimeSpan? CheckInTime { get; set; }
    public TimeSpan? CheckOutTime { get; set; }
    public decimal TotalHours { get; set; }
    public string Remarks { get; set; } = string.Empty;
}

public class SaveDailyAttendanceRequest
{
    public int ClientId { get; set; }
    public int EmployeeId { get; set; }
    public string Month { get; set; } = string.Empty;
    public List<EmployeeDailyAttendance> Rows { get; set; } = [];
}

public class SaveDailyAttendanceBatchRequest
{
    public int ClientId { get; set; }
    public string Month { get; set; } = string.Empty;
    public List<EmployeeDailyAttendance> Rows { get; set; } = [];
    public List<int>? RollupEmployeeIds { get; set; }
    public bool ReopenCurrentPunchOnAbsent { get; set; }
}

public class AttendanceBatchJobStatus
{
    public Guid JobId { get; set; }
    public int ClientId { get; set; }
    public string Month { get; set; } = string.Empty;
    public string State { get; set; } = "Queued";
    public string Stage { get; set; } = "Queued";
    public int TotalRows { get; set; }
    public int CompletedRows { get; set; }
    public int SavedRows { get; set; }
    public List<string> Errors { get; set; } = [];
    public DateTime CreatedAt { get; set; }
    public DateTime? StartedAt { get; set; }
    public DateTime? CompletedAt { get; set; }
}

public class ClientAttendanceSchedule
{
    public string WorkWeek { get; set; } = string.Empty;
    public string SalaryDays { get; set; } = "Actual days";
    public string FixedDays { get; set; } = "30";
    public string PayDay { get; set; } = "Last working day";
    public string FirstPayPeriod { get; set; } = string.Empty;
}

public class EmployeeLeaveBalanceSummary
{
    public int EmployeeId { get; set; }
    public int LeaveTypeId { get; set; }
    public string LeaveTypeCode { get; set; } = string.Empty;
    public string LeaveTypeName { get; set; } = string.Empty;
    public decimal Balance { get; set; }
    public DateTime BalanceDate { get; set; }
    public bool AllowNegativeLeaveBalance { get; set; }
}

public class AttendanceReviewContext
{
    public List<AttendanceShift> Shifts { get; set; } = [];
    public List<AttendanceShiftAssignment> ShiftAssignments { get; set; } = [];
    public List<EmployeeShiftPolicy> ShiftPolicies { get; set; } = [];
    public IReadOnlyDictionary<int, int> EmployeeShiftIds { get; set; } = new Dictionary<int, int>();
    public int ClientId { get; set; }
    public string ClientName { get; set; } = string.Empty;
    public string AccessScope { get; set; } = "DirectReports";
    public AttendanceSettings Settings { get; set; } = new();
    public ClientAttendanceSchedule Schedule { get; set; } = new();
    public LeaveAttendancePreferences Preferences { get; set; } = new();
    public List<Holiday> Holidays { get; set; } = [];
    public List<EmployeeLeaveBalanceSummary> LeaveBalances { get; set; } = [];
}

public class LeaveType
{
    public int Id { get; set; }
    public int ClientId { get; set; }
    public string Name { get; set; } = string.Empty;
    public string Code { get; set; } = string.Empty;
    public string Type { get; set; } = "Paid";
    public string Description { get; set; } = string.Empty;
    public decimal Entitlement { get; set; }
    public string EntitlementPeriod { get; set; } = "Yearly";
    public bool ProRateForNewJoinees { get; set; }
    public bool ResetEnabled { get; set; }
    public string ResetFrequency { get; set; } = "Yearly";
    public bool CarryForwardUnusedLeaves { get; set; }
    public decimal? MaxCarryForwardLimit { get; set; }
    public bool EncashUnusedLeaves { get; set; }
    public decimal? MaxEncashmentLimit { get; set; }
    public bool AllowNegativeLeaveBalance { get; set; }
    public bool AllowHalfDay { get; set; } = true;
    public string NegativeBalanceHandling { get; set; } = "Mark as LOP";
    public string AttendanceAction { get; set; } = "Mark as leave";
    public bool AllowPastDates { get; set; }
    public string PastDateLimitType { get; set; } = "No limit";
    public int? PastDateLimitDays { get; set; }
    public bool AllowFutureDates { get; set; }
    public string FutureDateLimitType { get; set; } = "No limit";
    public int? FutureDateLimitDays { get; set; }
    public string ApplicabilityMode { get; set; } = "All employees";
    public string WorkLocation { get; set; } = string.Empty;
    public string Department { get; set; } = string.Empty;
    public string Designation { get; set; } = string.Empty;
    public string Gender { get; set; } = string.Empty;
    public DateTime EffectiveFrom { get; set; } = DateTime.Today;
    public DateTime? ExpiresOn { get; set; }
    public bool PostponeCreditsForNewEmployees { get; set; }
    public int? PostponeCreditValue { get; set; }
    public string PostponeCreditUnit { get; set; } = "Days";
    public bool IsActive { get; set; } = true;
    public DateTime? CreatedAt { get; set; }
    public DateTime? UpdatedAt { get; set; }
}

public class SaveLeaveTypeRequest : LeaveType { }

public class Holiday
{
    public int Id { get; set; }
    public int ClientId { get; set; }
    public string Name { get; set; } = string.Empty;
    public string HolidayType { get; set; } = "Holiday";
    public DateTime StartDate { get; set; } = DateTime.Today;
    public DateTime EndDate { get; set; } = DateTime.Today;
    public string Description { get; set; } = string.Empty;
    public bool AllLocations { get; set; } = true;
    public List<int> WorkLocationIds { get; set; } = [];
    public string worklocations { get; set; } = "All locations";
    public DateTime? CreatedAt { get; set; }
    public DateTime? UpdatedAt { get; set; }
}

public class SaveHolidayRequest : Holiday { }

public class LeaveBalanceImportMapping
{
    public string EmployeeNumber { get; set; } = string.Empty;
    public string LeaveType { get; set; } = string.Empty;
    public string Date { get; set; } = string.Empty;
    public string Count { get; set; } = string.Empty;
}

public class LeaveBalanceImportRow
{
    public int RowNumber { get; set; }
    public string EmployeeNumber { get; set; } = string.Empty;
    public string LeaveType { get; set; } = string.Empty;
    public string Date { get; set; } = string.Empty;
    public string Count { get; set; } = string.Empty;
    public bool IsValid { get; set; }
    public List<string> Errors { get; set; } = [];
}

public class LeaveBalanceImportPreview
{
    public string FileName { get; set; } = string.Empty;
    public List<string> Columns { get; set; } = [];
    public LeaveBalanceImportMapping Mapping { get; set; } = new();
    public List<string> UnmappedFields { get; set; } = [];
    public List<LeaveBalanceImportRow> ValidRecords { get; set; } = [];
    public List<LeaveBalanceImportRow> ErrorRecords { get; set; } = [];
}

public class FinalizeLeaveBalanceImportRequest
{
    public int ClientId { get; set; }
    public string FileName { get; set; } = string.Empty;
    public string Encoding { get; set; } = "UTF-8";
    public LeaveBalanceImportMapping Mapping { get; set; } = new();
    public List<LeaveBalanceImportRow> ValidRecords { get; set; } = [];
    public List<LeaveBalanceImportRow> ErrorRecords { get; set; } = [];
}

public class LeaveBalanceImportResult
{
    public int LogId { get; set; }
    public int ImportedCount { get; set; }
    public int SkippedCount { get; set; }
}
