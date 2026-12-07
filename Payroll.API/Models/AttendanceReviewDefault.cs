namespace Payroll.API.Models;

public sealed class SaveAttendanceReviewDefaultRequest
{
    public int ClientId { get; init; }
    public required string? PolicyKey { get; init; }
}
