namespace Payroll.API.Models;

// Use strings on the wire so that BIGINT history keys round-trip through the browser.
public sealed record SalarySplitPeriod(string ProfileId, DateOnly Start, DateOnly End, decimal PayableDays);
public sealed record MonthlySalarySplit(List<SalarySplitPeriod> Rows);
public sealed record SalarySplitView(long Revision, bool Automatic, bool Saved, bool NeedsReview,
    List<SalarySplitPeriod> Rows);
public sealed record SaveSalarySplitRequest(int ClientId, int EmployeeId, string Month, long Revision,
    decimal? ExpectedPayable, int PayrollDays, bool AllowBeforeJoiningDate, List<SalarySplitPeriod> Rows);
