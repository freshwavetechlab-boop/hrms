using Dapper;

namespace Payroll.API.Repositories;

public partial class EssMssRepository
{
    internal async Task<IEnumerable<AttendanceAppDevice>> GetAttendanceAppDevicesAsync(int clientId, CancellationToken cancellationToken)
    {
        await using var db = Connection();
        var punches = await db.QueryAsync<AttendanceDevicePunch>(new CommandDefinition(@"
WITH LatestAppPunch AS (
    SELECT p.id, p.employee_id, p.captured_at, p.latitude, p.longitude, p.accuracy_meters,
           p.device_model, p.os_version,
           ROW_NUMBER() OVER (PARTITION BY p.employee_id, p.device_id ORDER BY p.captured_at DESC, p.id DESC) AS RowNumber
    FROM employee_attendance_punches p
    JOIN employees e ON e.Id=p.employee_id AND e.ClientId=p.client_id AND e.IsActive=TRUE AND e.PortalAccess=TRUE
    WHERE p.client_id=@ClientId AND p.device_id<>'' AND p.network_type<>'Machine' AND p.validation_status<>'RegisteredMachine'
      AND p.decision IN ('Accepted','AcceptedWithReason','SubmittedWithReason')
)
SELECT p.id AS Id,
       COALESCE(NULLIF(TRIM(p.device_model),''),NULLIF(TRIM(p.os_version),''),'ESS app') AS DeviceName,
       CONCAT_WS(' ',e.FirstName,e.LastName) AS EmployeeName,
       COALESCE(w.Name,'') AS WorkLocation,
       p.captured_at AS CapturedAt, p.latitude AS Latitude, p.longitude AS Longitude, p.accuracy_meters AS AccuracyMeters
FROM LatestAppPunch p
JOIN employees e ON e.Id=p.employee_id AND e.ClientId=@ClientId
LEFT JOIN worklocations w ON w.Id=e.WorkLocationId AND w.ClientId=e.ClientId
WHERE p.RowNumber=1
ORDER BY p.captured_at DESC,p.id DESC", new { ClientId = clientId }, cancellationToken: cancellationToken));
        return punches.Select(punch =>
        {
            var capturedAt = DateTime.SpecifyKind(punch.CapturedAt, DateTimeKind.Unspecified);
            var validLocation = punch.Latitude is >= -90 and <= 90 && punch.Longitude is >= -180 and <= 180
                && (punch.Latitude != 0 || punch.Longitude != 0);
            return new AttendanceAppDevice(punch.Id, punch.DeviceName, punch.EmployeeName, punch.WorkLocation,
                validLocation ? punch.Latitude : null, validLocation ? punch.Longitude : null,
                validLocation ? punch.AccuracyMeters : null,
                new DateTimeOffset(capturedAt, AttendanceTimeZone.GetUtcOffset(capturedAt)));
        }).ToArray();
    }

    private sealed record AttendanceDevicePunch(long Id, string DeviceName, string EmployeeName, string WorkLocation,
        DateTime CapturedAt, decimal Latitude, decimal Longitude, int AccuracyMeters);

    internal sealed record AttendanceAppDevice(long Id, string DeviceName, string EmployeeName, string WorkLocation,
        decimal? Latitude, decimal? Longitude, int? AccuracyMeters, DateTimeOffset LocationCapturedAt);
}
