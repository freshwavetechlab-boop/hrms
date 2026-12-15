using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentQuickRepository
{
    private sealed record BulkPostingWindow(DateTime? OpensAtUtc, DateTime? ClosesAtUtc, string Street, string State);
    private sealed record BulkHiringRole(int RowNumber, SaveRecruitmentQuickRole Role, BulkPostingWindow Window, BulkSavedHiring? Existing);

    public async Task<RecruitmentQuickBulkResult> BulkRolesAsync(int clientId, RecruitmentQuickBulkRequest request, AuthUser user,
        bool confirm, CancellationToken cancellationToken)
    {
        RequireAccess(clientId, user);
        if (!RecruitmentPermissions.CanPublishJobs(user)) throw new UnauthorizedAccessException();
        if (request.BatchKey == Guid.Empty || request.Rows is not { Count: > 0 })
            throw new InvalidOperationException("Download the Bulk Hiring Needs template and fill at least one hiring row.");
        if (request.Rows.Any(row => row is null || row.RowNumber < 2 || row.Cells is null)
            || request.Rows.Select(row => row.RowNumber).Distinct().Count() != request.Rows.Count)
            throw new InvalidOperationException("The workbook contains invalid row references. Download a new template.");
        if (!request.UpdateExisting && request.Rows.Any(row => string.IsNullOrWhiteSpace(row.Cells.GetValueOrDefault("requestCode")))
            && string.IsNullOrWhiteSpace(urls.ResolveBaseUrl(null)))
            throw new InvalidOperationException("The public Careers URL is unavailable. Check the candidate portal deployment before publishing.");

        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var clientName = await db.ExecuteScalarAsync<string?>("SELECT Name FROM clients WHERE Id=@ClientId AND IsActive=TRUE", new { ClientId = clientId })
            ?? throw new InvalidOperationException("Select an active client.");
        var requesters = (await requests.GetRequestersAsync(clientId, user))
            .ToLookup(row => row.Email.Trim(), StringComparer.OrdinalIgnoreCase);
        var permittedLocationIds = (await RecruitmentAccessScope.WorkLocationsAsync(db, user, clientId)).Select(location => location.Id).ToHashSet();
        var locations = await ReadBulkWorkLocationsAsync(db, clientId);
        var states = (await db.QueryAsync<string>("SELECT Value FROM dropdownmasters WHERE ClientId=0 AND Type='State' AND IsActive=TRUE"))
            .ToLookup(value => Clean(value), StringComparer.OrdinalIgnoreCase);
        var departments = (await db.QueryAsync<DropdownMaster>(@"
SELECT Value,IsActive FROM dropdownmasters WHERE ClientId IN (0,@ClientId) AND Type='Department'
ORDER BY IsActive DESC,(ClientId=@ClientId) DESC,Id", new { ClientId = clientId }))
            .ToLookup(row => row.Value.Trim(), StringComparer.OrdinalIgnoreCase);
        var codes = request.Rows.Select(row => Clean(row.Cells.GetValueOrDefault("requestCode")))
            .Where(code => code.Length is > 0 and <= 80).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var existingRows = (await ReadBulkHiringAsync(db, clientId, user, codes, cancellationToken))
            .ToDictionary(row => row.RfrNumber, StringComparer.OrdinalIgnoreCase);
        await db.CloseAsync();

        var issues = new List<RecruitmentQuickBulkIssue>();
        var roles = new List<BulkHiringRole>(request.Rows.Count);
        var seenCodes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        bool restrictedLocation = RecruitmentAccessScope.IsRestricted(user);
        foreach (var row in request.Rows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            int before = issues.Count;
            string Cell(string key) => Clean(row.Cells.GetValueOrDefault(key));
            void Issue(string column, string message) => issues.Add(new(row.RowNumber, column, message));
            string Text(string key, string column, int max, bool required = true)
            {
                var value = Cell(key);
                if (required && value.Length == 0) Issue(column, "Enter a value.");
                else if (value.Length > max) Issue(column, $"Use at most {max} characters.");
                return value;
            }
            int Number(string key, string column, int min, int max, int fallback)
            {
                var text = Cell(key);
                if (text.Length == 0) return fallback;
                if (decimal.TryParse(text, NumberStyles.Number, CultureInfo.InvariantCulture, out var number)
                    && number >= min && number <= max && number == decimal.Truncate(number)) return (int)number;
                Issue(column, $"Enter a whole number between {min} and {max}.");
                return fallback;
            }
            DateOnly? Date(string key, string column)
            {
                var text = Cell(key);
                if (text.Length == 0) return null;
                var date = ReadBulkDate(text);
                if (date is null) Issue(column, "Enter a valid date in DD-MM-YYYY, DD/MM/YYYY or DD.MM.YYYY format.");
                return date;
            }

            var client = Cell("client");
            if (client.Length > 0 && !client.Equals(clientName, StringComparison.OrdinalIgnoreCase))
                Issue("Client", "Use the client selected in Q mode.");
            var code = Cell("requestCode");
            var jobCode = Cell("jobCode");
            var existing = existingRows.GetValueOrDefault(code);
            if ((request.UpdateExisting || jobCode.Length > 0) && code.Length == 0 || code.Length > 0 && existing is null)
                Issue("Hiring Request No.", "Keep the original request number from the downloaded file. Check that you can edit this hiring need.");
            if (code.Length > 0 && !seenCodes.Add(code))
                Issue("Hiring Request No.", "Keep just one row for this hiring need.");
            if (existing is not null && !string.Equals(jobCode, existing.JobCode, StringComparison.OrdinalIgnoreCase))
                Issue("Job Code", "Keep the original Job Code. If the job has changed, download the latest template.");
            var title = Text("title", "Role needed", 180);
            var department = Text("department", "Team / Department", 120, required: existing is null || existing.Department.Length > 0);
            var masterDepartment = departments[department].FirstOrDefault();
            if (masterDepartment is { IsActive: false } && department != existing?.Department)
                Issue("Team / Department", "Choose an active department or have it reactivated.");
            var city = Text("city", "City", 160, required: existing is null || existing.JobLocation.Length > 0);
            var street = Text("street", "Street", 500, required: false);
            var stateInput = Text("state", "State", 100, required: false);
            var state = states[stateInput].FirstOrDefault() ?? "";
            if (stateInput.Length > 0 && state.Length == 0 && stateInput != existing?.State)
                Issue("State", "Choose a state or union territory from the dropdown.");
            if (city.Length > 0 && (stateInput.Length == 0 || state.Length > 0) &&
                (existing is null || city != existing.JobLocation || street != existing.Street || stateInput != existing.State))
            {
                var (_, column, locationError) = MatchBulkWorkLocation(locations, permittedLocationIds, restrictedLocation, city, street, state);
                if (locationError.Length > 0) Issue(column, locationError);
            }
            var requesterEmail = Cell("requester");
            var matchingRequesters = requesters[requesterEmail].ToList();
            if (existing is null && matchingRequesters.Count != 1)
                Issue("Requested by (Email)", "Enter the email of a requester for this client.");
            else if (existing is not null && !requesterEmail.Equals(existing.RequesterEmail, StringComparison.OrdinalIgnoreCase))
                Issue("Requested by (Email)", "Keep the original requester on an existing hiring need.");
            var priority = Cell("priority").ToUpperInvariant() switch
            {
                "URGENT" or "HIGH" => "High",
                "CAN WAIT" or "LOW" => "Low",
                "" or "NORMAL" => "Normal",
                _ => ""
            };
            if (priority.Length == 0) Issue("How urgent?", "Choose Urgent, Normal or Can wait.");
            var openings = Number("openings", "How many people?", 1, 999, 1);
            if (existing is not null && openings < existing.UsedOpenings)
                Issue("How many people?", $"Enter at least {existing.UsedOpenings}. That many openings are already in use.");
            decimal? Years(string key, string label)
            {
                var value = Cell(key);
                if (value.Length == 0) return null;
                if (decimal.TryParse(value, NumberStyles.Number, CultureInfo.InvariantCulture, out var years)
                    && years is >= 0 and <= 60 && decimal.Round(years, 2) == years) return years;
                Issue(label, "Enter years from 0 to 60, with up to two decimal places.");
                return null;
            }
            var minYears = Years("minYears", "Min Experience Years");
            var minMonths = Number("minMonths", "Min Experience Months", 0, 11, 0);
            var maxYears = Years("maxYears", "Max Experience Years");
            var maxMonths = Number("maxMonths", "Max Experience Months", 0, 11, 0);
            var minExperience = minYears.HasValue || minMonths != 0 ? Math.Round((minYears ?? 0) + minMonths / 12m, 2) : (decimal?)null;
            var maxExperience = maxYears.HasValue || maxMonths != 0 ? Math.Round((maxYears ?? 0) + maxMonths / 12m, 2) : (decimal?)null;
            if (existing is null)
            {
                minExperience ??= 0;
                maxExperience ??= 0;
            }
            if (minExperience > 60) Issue("Min Experience Years", "Total minimum experience cannot exceed 60 years.");
            if (maxExperience > 60 || maxExperience < minExperience)
                Issue("Max Experience Years", "Total maximum experience must be at least the minimum and at most 60 years.");
            var (salaryMin, salaryMax) = ReadBulkSalary(Cell("salary"));
            if (!ValidSalary(salaryMin, salaryMax) && !(existing is { SalaryMin: 0, SalaryMax: 0 } && Cell("salary") == "0"))
                Issue("Salary Budget (INR/year)", "Enter an annual amount above zero, such as 480000, or a range such as 4–6 LPA.");
            var notes = Text("notes", "Notes", 2000, required: false);
            var description = Text("description", "About the Job", 8000, required: false);
            if (WordCount(description) < 30 && description != existing?.BusinessJustification.Trim())
                Issue("About the Job", "Enter at least 30 words about the job.");
            var passScore = Number("ats", "ATS Threshold (%)", 1, 100, 60);
            var start = Date("start", "Start Date (DD-MM-YYYY)");
            var end = Date("end", "End Date (DD-MM-YYYY)");
            if (start.HasValue && end.HasValue && end < start)
                Issue("End Date (DD-MM-YYYY)", "End date cannot be before the start date.");
            if (existing is not null && existing.PostingId is null && (start.HasValue || end.HasValue))
                Issue("Start / End Date", "Publish this job before changing its dates.");
            if (issues.Count != before) continue;

            var rowKey = new Guid(SHA256.HashData(Encoding.UTF8.GetBytes($"{clientId}:{request.BatchKey:N}:{row.RowNumber}")).AsSpan(0, 16));
            var role = new SaveRecruitmentQuickRole
            {
                ClientId = clientId, RequestKey = rowKey, Title = title, Location = city,
                Department = department == existing?.Department ? department : masterDepartment?.Value ?? department.ToUpperInvariant(),
                RequesterUserId = existing is null ? matchingRequesters[0].UserId : existing.RequesterUserId,
                Priority = priority, Openings = openings, SalaryMin = salaryMin, SalaryMax = salaryMax,
                ExperienceMin = minExperience, ExperienceMax = maxExperience,
                Description = description, Notes = notes, PassScore = passScore, RejectScore = Math.Min(30, passScore - 1)
            };
            roles.Add(new(row.RowNumber, role, new BulkPostingWindow(
                existing is not null && start == BulkWindowDate(existing.OpensAtUtc, false) ? existing.OpensAtUtc : BulkIndiaMidnight(start),
                existing is not null && end == BulkWindowDate(existing.ClosesAtUtc, true) ? existing.ClosesAtUtc : BulkIndiaMidnight(end?.AddDays(1)),
                street, existing is not null && stateInput == existing.State ? existing.State : state), existing));
        }

        int published = 0;
        int updated = 0;
        if (!confirm || issues.Count > 0) return new(request.Rows.Count, published, issues);
        foreach (var item in roles)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                if (item.Existing is not null)
                {
                    await UpdateBulkHiringAsync(clientId, item, user, cancellationToken);
                    updated++;
                    continue;
                }
                var result = await SaveRoleAsync(clientId, item.Role, user, item.Window);
                if (result.Job?.Status == "Published" && result.Error.Length == 0) published++;
                else issues.Add(new(item.RowNumber, "Publish", result.Error.Length > 0 ? result.Error : "The job could not be published."));
            }
            catch (InvalidOperationException error)
            {
                issues.Add(new(item.RowNumber, item.Existing is null ? "Publish" : "Update", error.Message));
            }
            catch (UnauthorizedAccessException)
            {
                issues.Add(new(item.RowNumber, "Hiring Request No.", "You do not have access to edit this hiring need."));
            }
        }
        return new(request.Rows.Count, published, issues, updated);
    }

    private static async Task<List<WorkLocation>> ReadBulkWorkLocationsAsync(MySqlConnector.MySqlConnection db, int clientId) =>
        (await db.QueryAsync<WorkLocation>("SELECT Id,Name,City,State,Address,IsActive FROM worklocations WHERE ClientId=@ClientId", new { ClientId = clientId })).AsList();

    private static (WorkLocation? Location, string Column, string Error) MatchBulkWorkLocation(List<WorkLocation> locations,
        HashSet<int> permittedIds, bool restricted, string city, string street, string state)
    {
        static bool Equal(string? left, string right) => string.Equals(Clean(left), right, StringComparison.OrdinalIgnoreCase);
        static bool Compatible(string? existing, string requested) => requested.Length == 0 || string.IsNullOrWhiteSpace(existing) || Equal(existing, requested);

        var matches = locations.Where(location => Equal(location.Name, city)).ToList();
        if (matches.Count == 0) matches = locations.Where(location => Equal(location.City, city)).ToList();
        if (matches.Count == 0)
        {
            if (restricted) return (null, "City", "Choose an active work location you can access for this client.");
            if (city.Length > 100) return (null, "City", "Use at most 100 characters when creating a new city.");
            return (null, "", "");
        }
        var active = matches.Where(location => location.IsActive && permittedIds.Contains(location.Id)).ToList();
        if (active.Count == 0) return (null, "City", "Choose an active work location you can access for this client.");
        var inState = active.Where(location => Compatible(location.State, state)).ToList();
        if (inState.Count == 0) return (null, "State", "This state differs from the existing Work Location Master. Check the city and state.");
        var inStreet = inState.Where(location => Compatible(location.Address, street)).ToList();
        if (inStreet.Count == 0) return (null, "Street", "This street differs from the existing Work Location Master address. Check the street or enter the exact work location name.");
        var best = inStreet.GroupBy(location => (street.Length > 0 && Equal(location.Address, street) ? 1 : 0)
            + (state.Length > 0 && Equal(location.State, state) ? 1 : 0)).MaxBy(group => group.Key)!;
        return best.Count() == 1 ? (best.Single(), "", "") : (null, "City", "More than one work location matches. Enter the exact Work Location Master name.");
    }

    private async Task<(int Id, string Name)> ResolveBulkWorkLocationAsync(MySqlConnector.MySqlConnection db, SaveRecruitmentQuickRole role, BulkPostingWindow window, AuthUser user)
    {
        var locations = await ReadBulkWorkLocationsAsync(db, role.ClientId);
        var permittedIds = (await RecruitmentAccessScope.WorkLocationsAsync(db, user, role.ClientId)).Select(location => location.Id).ToHashSet();
        var (location, _, error) = MatchBulkWorkLocation(locations, permittedIds, RecruitmentAccessScope.IsRestricted(user), role.Location, window.Street, window.State);
        if (error.Length > 0) throw new InvalidOperationException(error);
        if (location is not null)
        {
            if (window.Street.Length > 0 && string.IsNullOrWhiteSpace(location.Address) || window.State.Length > 0 && string.IsNullOrWhiteSpace(location.State))
                await OrganizationRepository.FillWorkLocationAddressAsync(db, role.ClientId, location.Id, window.Street, window.State);
            return (location.Id, location.Name);
        }
        var id = await organization.SaveWorkLocationAsync(new WorkLocation
        {
            ClientId = role.ClientId, Name = role.Location, City = role.Location, Address = window.Street, State = window.State,
        }, user.Id);
        return (id, role.Location);
    }

    private static DateTime? BulkIndiaMidnight(DateOnly? date) => date is { } value
        ? new DateTimeOffset(value.ToDateTime(TimeOnly.MinValue), TimeSpan.FromMinutes(330)).UtcDateTime : null;

    internal static DateOnly? ReadBulkDate(string text)
    {
        if (DateOnly.TryParseExact(text, ["d-M-yyyy", "d/M/yyyy", "d.M.yyyy", "yyyy-MM-dd"],
            CultureInfo.InvariantCulture, DateTimeStyles.None, out var day))
            return day.Year is >= 1900 and < 9999 ? day : null;
        if (double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var serial)
            && serial is >= 61 and < 2_958_100 && serial == Math.Truncate(serial))
            return DateOnly.FromDateTime(DateTime.FromOADate(serial));
        return null;
    }

    private static (decimal Min, decimal Max) ReadBulkSalary(string text)
    {
        var match = Regex.Match(text.Replace(",", ""), @"^\s*(?:INR|₹|RS\.?)?\s*([0-9]+(?:\.[0-9]+)?)\s*(LPA|LAKHS?|L)?(?:\s*[-–—]\s*(?:INR|₹|RS\.?)?\s*([0-9]+(?:\.[0-9]+)?)\s*(LPA|LAKHS?|L)?)?\s*$",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        if (!match.Success || !decimal.TryParse(match.Groups[1].Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var min)
            || min > MaximumAnnualSalary) return (0, 0);
        if (!match.Groups[3].Success)
        {
            if (match.Groups[2].Success) min *= 100_000;
            return (min, min);
        }
        if (!decimal.TryParse(match.Groups[3].Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var max)
            || max > MaximumAnnualSalary) return (0, 0);
        if (match.Groups[2].Success || match.Groups[4].Success) min *= 100_000;
        if (match.Groups[4].Success || match.Groups[2].Success) max *= 100_000;
        return (min, max);
    }
}
