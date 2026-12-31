using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentQuickRepository
{
    private sealed class BulkSavedHiring : RecruitmentRequisition
    {
        public string RequesterEmail { get; set; } = "";
        public string Street { get; set; } = "";
        public string State { get; set; } = "";
        public string JobCode { get; set; } = "";
        public long? PostingId { get; set; }
        public DateTime? OpensAtUtc { get; set; }
        public DateTime? ClosesAtUtc { get; set; }
        public int UsedOpenings { get; set; }
    }

    internal async Task<List<Dictionary<string, string>>> ExportBulkHiringAsync(int clientId, AuthUser user, CancellationToken cancellationToken)
    {
        RequireAccess(clientId, user);
        if (!RecruitmentPermissions.CanPublishJobs(user)) throw new UnauthorizedAccessException();
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var rows = await ReadBulkHiringAsync(db, clientId, user, null, cancellationToken);
        return rows.Select(row =>
        {
            var (min, max, threshold) = SavedHiringScreening(row);
            return new Dictionary<string, string>
            {
                ["requestCode"] = row.RfrNumber, ["jobCode"] = row.JobCode, ["client"] = row.ClientName,
                ["title"] = row.PositionTitle, ["department"] = row.Department,
                ["openings"] = row.NumberOfOpenings.ToString(CultureInfo.InvariantCulture),
                ["city"] = row.JobLocation, ["street"] = row.Street, ["state"] = row.State,
                ["minYears"] = min?.ToString(CultureInfo.InvariantCulture) ?? "",
                ["maxYears"] = max?.ToString(CultureInfo.InvariantCulture) ?? "",
                ["salary"] = row.SalaryMin == row.SalaryMax ? FormattableString.Invariant($"{row.SalaryMin:0.##}")
                    : FormattableString.Invariant($"{row.SalaryMin:0.##} - {row.SalaryMax:0.##}"),
                ["priority"] = row.HiringPriority == "High" ? "Urgent" : row.HiringPriority == "Low" ? "Can wait" : "Normal",
                ["requester"] = row.RequesterEmail, ["notes"] = row.SourceNotes, ["description"] = row.BusinessJustification,
                ["ats"] = threshold.ToString(CultureInfo.InvariantCulture),
                ["start"] = BulkWindowDate(row.OpensAtUtc, false)?.ToString("dd-MM-yyyy", CultureInfo.InvariantCulture) ?? "",
                ["end"] = BulkWindowDate(row.ClosesAtUtc, true)?.ToString("dd-MM-yyyy", CultureInfo.InvariantCulture) ?? "",
            };
        }).ToList();
    }

    private static async Task<List<BulkSavedHiring>> ReadBulkHiringAsync(MySqlConnection db, int clientId, AuthUser user,
        string[]? codes, CancellationToken cancellationToken)
    {
        if (codes is { Length: 0 }) return [];
        var rows = await db.QueryAsync<BulkSavedHiring>(new CommandDefinition("""
            SELECT r.*,c.Name ClientName,COALESCE(requester.Email,'') RequesterEmail,
                   COALESCE(w.Address,'') Street,COALESCE(w.State,'') State,COALESCE(p.PositionCode,'') JobCode,
                   COALESCE(p.FilledPositions+p.OnHoldPositions+p.CancelledPositions,0) UsedOpenings,
                   posting.Id PostingId,posting.OpensAtUtc,posting.ClosesAtUtc
            FROM recruitment_requisitions r
            JOIN clients c ON c.Id=r.ClientId AND c.IsActive=TRUE
            LEFT JOIN authusers requester ON requester.Id=COALESCE(r.RequesterUserId,r.RequestedByUserId)
            LEFT JOIN worklocations w ON w.Id=r.BranchId AND w.ClientId=r.ClientId
            LEFT JOIN recruitment_open_positions p ON p.RequisitionId=r.Id AND p.ClientId=r.ClientId
            LEFT JOIN recruitment_job_postings posting ON posting.Id=(
                SELECT j.Id FROM recruitment_job_postings j WHERE j.PositionId=p.Id AND j.ClientId=r.ClientId
                ORDER BY (j.Status='Published') DESC,(j.Status='Draft') DESC,j.Id DESC LIMIT 1)
            WHERE r.ClientId=@ClientId AND r.Status IN ('Approved','Draft','Sent Back')
            """ + (codes is null ? "" : " AND r.RfrNumber IN @Codes") + " ORDER BY r.Id",
            new { ClientId = clientId, Codes = codes }, cancellationToken: cancellationToken));
        return (await RecruitmentAccessScope.FilterAsync(db, user,
            rows.Where(row => RecruitmentPermissions.CanEditRequisition(user, row)), row => row.ClientId, row => row.JobLocation)).ToList();
    }

    private static DateOnly? BulkWindowDate(DateTime? utc, bool isEnd)
    {
        if (!utc.HasValue) return null;
        var local = utc.Value.AddMinutes(330);
        return DateOnly.FromDateTime(isEnd && local.TimeOfDay == TimeSpan.Zero ? local.AddDays(-1) : local);
    }

    private static (decimal? Min, decimal? Max, int Threshold) SavedHiringScreening(BulkSavedHiring row)
    {
        var numbers = Regex.Matches(row.ExperienceRange, @"\d+(?:\.\d+)?");
        decimal? rangeMin = numbers.Count > 0 && decimal.TryParse(numbers[0].Value, CultureInfo.InvariantCulture, out var min) ? min : null;
        decimal? rangeMax = numbers.Count > 1 && decimal.TryParse(numbers[1].Value, CultureInfo.InvariantCulture, out var max) ? max : rangeMin;
        var metadata = BulkHiringMetadata(row.SourceParsedJson)["quickRecruitment"] as JsonObject;
        var savedMin = metadata?["experienceMin"] is JsonValue minValue && minValue.TryGetValue<decimal>(out var parsedMin) ? parsedMin : rangeMin;
        var savedMax = metadata?["experienceMax"] is JsonValue maxValue && maxValue.TryGetValue<decimal>(out var parsedMax) ? parsedMax : rangeMax;
        var threshold = metadata?["passScore"] is JsonValue passValue && passValue.TryGetValue<int>(out var pass) ? pass : 60;
        return (savedMin, savedMax, threshold);
    }

    private static JsonObject BulkHiringMetadata(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return new();
        try { return JsonNode.Parse(raw) as JsonObject ?? new(); }
        catch (JsonException) { return new(); }
    }

    private Task<RecruitmentQuickRoleResult> UpdateBulkHiringAsync(int clientId, BulkHiringRole item, AuthUser user, CancellationToken cancellationToken) =>
        WithClientLockAsync(clientId, async db =>
        {
            var existing = item.Existing ?? throw new InvalidOperationException("Download the latest template to edit this hiring need.");
            var current = (await ReadBulkHiringAsync(db, clientId, user, [existing.RfrNumber], cancellationToken)).SingleOrDefault()
                ?? throw new InvalidOperationException("You can no longer edit this hiring need. Download the latest template.");
            if (current.Id != existing.Id || current.UpdatedAt != existing.UpdatedAt || current.PostingId != existing.PostingId)
                throw new InvalidOperationException("This hiring need changed while you were importing. Download the latest template.");
            var role = item.Role;
            var (savedMin, savedMax, savedThreshold) = SavedHiringScreening(current);
            var sameExperience = role.ExperienceMin == savedMin && role.ExperienceMax == savedMax;
            var sameLocation = string.Equals(role.Location, current.JobLocation, StringComparison.OrdinalIgnoreCase)
                && item.Window.Street == current.Street && item.Window.State == current.State;
            if (sameExperience && sameLocation && savedThreshold == role.PassScore && current.PositionTitle == role.Title
                && current.Department == role.Department && current.NumberOfOpenings == role.Openings && current.SalaryMin == role.SalaryMin
                && current.SalaryMax == role.SalaryMax && current.HiringPriority == role.Priority && current.SourceNotes == role.Notes
                && current.BusinessJustification == role.Description && current.OpensAtUtc == item.Window.OpensAtUtc && current.ClosesAtUtc == item.Window.ClosesAtUtc)
                return new(current);
            var (locationId, location) = sameLocation ? (current.BranchId, current.JobLocation)
                : await ResolveBulkWorkLocationAsync(db, role, item.Window, user);
            var metadata = BulkHiringMetadata(current.SourceParsedJson);
            if (current.BusinessJustification != role.Description && metadata.ContainsKey("responsibilities"))
                metadata["responsibilities"] = JsonSerializer.SerializeToNode(SplitDuties(role.Description));
            if (metadata["quickRecruitment"] is not JsonObject screening)
            {
                screening = new();
                metadata["quickRecruitment"] = screening;
            }
            screening["passScore"] = role.PassScore;
            if (role.PassScore != savedThreshold || screening["rejectScore"] is null) screening["rejectScore"] = role.RejectScore;
            screening["experienceMin"] = role.ExperienceMin;
            screening["experienceMax"] = role.ExperienceMax;
            var request = new SaveRecruitmentRequisition
            {
                Id = current.Id, ClientId = current.ClientId, BranchId = locationId, JobLocation = location,
                RequesterUserId = current.RequesterUserId, WorkOrderId = current.WorkOrderId, WorkOrderLineNumber = current.WorkOrderLineNumber,
                PositionTitle = role.Title, Department = role.Department, NumberOfOpenings = role.Openings,
                SalaryMin = role.SalaryMin, SalaryMax = role.SalaryMax, HiringPriority = role.Priority,
                ExperienceRange = sameExperience ? current.ExperienceRange : FormatExperience(role.ExperienceMin, role.ExperienceMax),
                BusinessJustification = role.Description, SourceNotes = role.Notes, SourceParsedJson = metadata.ToJsonString(),
                BusinessUnit = current.BusinessUnit, CostCenter = current.CostCenter, PositionCategory = current.PositionCategory,
                EmploymentType = current.EmploymentType, HiringType = current.HiringType, IsReplacement = current.IsReplacement,
                ReplacementEmployeeId = current.ReplacementEmployeeId, TargetJoiningDate = current.TargetJoiningDate,
                WorkMode = current.WorkMode, Project = current.Project, BudgetAvailable = current.BudgetAvailable, BudgetAmount = current.BudgetAmount,
                BudgetApproverUserId = current.BudgetApproverUserId, ReasonForHiring = current.ReasonForHiring, Qualification = current.Qualification,
                RequiredSkills = current.RequiredSkills, PreferredSkills = current.PreferredSkills, Certifications = current.Certifications,
                Languages = current.Languages, Currency = current.Currency, Benefits = current.Benefits, ExternalPositionCode = current.ExternalPositionCode,
                SourceType = current.SourceType, SourceReference = current.SourceReference, SourceDocumentName = current.SourceDocumentName,
                SourceDocumentDate = current.SourceDocumentDate, SourceAuthority = current.SourceAuthority, ExternalApprovalStatus = current.ExternalApprovalStatus,
                CtcFlexibilityPercent = current.CtcFlexibilityPercent, NegotiationSlaExtensionMinutes = current.NegotiationSlaExtensionMinutes,
            };
            var postingEdit = current.PostingId is long postingId
                ? new RecruitmentRepository.BulkPostingCorrection(postingId, current.OpenPositionId,
                    current.PositionTitle == role.Title ? null : role.Title, item.Window.OpensAtUtc, item.Window.ClosesAtUtc)
                : null;
            var (updated, error) = await requests.SaveQuickBulkEditAsync(request, current.UpdatedAt, postingEdit, user);
            return new(updated ?? throw new InvalidOperationException(error));
        });
}
