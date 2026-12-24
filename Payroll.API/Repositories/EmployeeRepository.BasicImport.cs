using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    // Keep the identity review, reviewed field choices and persistence on the same headers.
    internal static void PrepareBasicEmployeeHeaders(EmployeeImportWorkbook workbook)
    {
        var rows = GetEmployeeDataSheet(workbook);
        if (rows.Count == 0 || HasDataSheet(workbook, "0001 Org Assignment", "0002 Personal Data", "0006 Addresses", "0008 Basic Pay", "0009 Bank Details")) return;
        var headers = rows[0];
        for (var i = 0; i < headers.Count; i++)
            headers[i] = Norm(headers[i]) switch
            {
                "empname" or "fullname" => "Employee Name",
                "empcode" => "Employee Code",
                "uan" => "UAN Number",
                "doj" => "Date Of Joining",
                "dob" => "Date Of Birth",
                "location" => "Work Location",
                "employeegrade" => "Grade",
                "skillcategory" or "employeecategory(skillcategory)" => "Employee Category",
                "ctcmonthly" => "Monthly CTC",
                "accountno" or "accountnumber" or "bankaccountnumber" => "Bank Account No",
                "ifsccode" => "IFSC",
                "mobileno" or "mobilenumber" => "Mobile",
                "emailid" or "email" => "Work Email",
                "panno" or "pannumber" => "PAN",
                "adharcard" or "aadharcard" or "aadhaarcard" or "aadhaarnumber" => "Aadhaar",
                "esic" or "esicno" => "ESIC Number",
                "reportingmanagermobile" or "reportingmanagerphonenumber" => "Reporting Manager Phone",
                "reportingmanagerworkemail" => "Reporting Manager Email",
                "entrylavelctc" or "initialctc" or "monthlyentrylevelctc" or "entrylevelmonthlyctc" or "entrylevelctc(monthly)" => "Entry Level CTC",
                _ => headers[i]
            };
        var map = HeaderMap(headers);
        if (HasHeader(map, "Employee Category"))
            foreach (var row in rows.Skip(1))
                SetImportCell(row, map, "Employee Category", EmployeeSkillFormula.CanonicalCategory(Cell(row, map, "Employee Category")));
        if (!HasHeader(map, "Employee Name")) return;
        EnsureImportHeader(rows, map, "First Name");
        EnsureImportHeader(rows, map, "Last Name");
        foreach (var row in rows.Skip(1))
        {
            var full = Cell(row, map, "Employee Name");
            if (full.Length == 0 || Cell(row, map, "First Name").Length > 0 || Cell(row, map, "Last Name").Length > 0) continue;
            var words = full.Split((char[]?)null, StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
            SetImportCell(row, map, "First Name", words.Length <= 1 ? full : string.Join(' ', words[..^1]));
            SetImportCell(row, map, "Last Name", words.Length <= 1 ? "" : words[^1]);
        }
    }

    private static void ApplyImportedEmployeeName(Employee employee, List<string> row, Dictionary<string,int> map)
    {
        var full = Cell(row, map, "Employee Name");
        if (full.Length == 0)
        {
            SetIfAny(value => employee.FirstName = value, Cell(row, map, "First Name"));
            SetIfAny(value => employee.LastName = value, Cell(row, map, "Last Name"));
        }
        else if (!string.Equals(full, $"{employee.FirstName} {employee.LastName}".Trim(), StringComparison.Ordinal))
        {
            employee.FirstName = Cell(row, map, "First Name");
            employee.LastName = Cell(row, map, "Last Name");
        }
    }

    private static bool UsesImportManagerDirectory(Dictionary<string,int> map) =>
        HasAnyHeader(map, "Reporting Manager Name", "Reporting Manager Phone") ||
        HasHeader(map, "Employee Name") && HasAnyHeader(map, "Reporting Manager Email", "Reporting Manager User Id");

    private static bool HasImportedManager(List<string> row, Dictionary<string,int> map) =>
        Cell(row, map, "Reporting Manager Name").Length > 0 || Cell(row, map, "Reporting Manager Phone").Length > 0 ||
        Cell(row, map, "Reporting Manager Email").Length > 0 || Cell(row, map, "Reporting Manager User Id").Length > 0;

    private static async Task<List<ReportingManagerEntry>> ReadImportManagersAsync(MySqlConnection db, MySqlTransaction? tx, int clientId, int? lockedId = null)
    {
        var query = $"""
            SELECT u.Id,u.EmployeeId,u.DisplayName,u.Email,u.Mobile FROM authusers u
            WHERE ({ReportingManagerEligibleSql})
            """ + (lockedId.HasValue ? " AND u.Id=@lockedId FOR UPDATE" : "");
        return (await db.QueryAsync<ReportingManagerEntry>(query, new { clientId, lockedId, today = EmployeeEmploymentRules.Today }, tx)).AsList();
    }

    private static ReportingManagerEntry? ResolveImportManager(List<string> row, Dictionary<string,int> map, List<ReportingManagerEntry> directory)
    {
        var name = Cell(row, map, "Reporting Manager Name");
        var email = Cell(row, map, "Reporting Manager Email");
        var phone = Cell(row, map, "Reporting Manager Phone");
        var id = Cell(row, map, "Reporting Manager User Id");
        if (name.Length == 0 && email.Length == 0 && phone.Length == 0 && id.Length == 0) return null;
        var phoneKey = NormalizeMobile(phone);
        if (phone.Length > 0 && phoneKey.Length == 0) throw new InvalidOperationException("Enter a valid reporting manager phone number.");
        if (email.Length > 0 && !EmailOk(email)) throw new InvalidOperationException("Enter a valid reporting manager email.");
        var matches = directory.Where(manager =>
               (id.Length == 0 || manager.Id.ToString() == id)
            && (email.Length == 0 || string.Equals(manager.Email?.Trim(), email, StringComparison.OrdinalIgnoreCase))
            && (name.Length == 0 || string.Equals(manager.DisplayName?.Trim(), name, StringComparison.OrdinalIgnoreCase))
            && (phone.Length == 0 || phoneKey == NormalizeMobile(manager.Mobile))).Take(2).ToList();
        if (matches.Count == 0) throw new InvalidOperationException("Reporting manager details do not match this client's directory. Check or add the contact in Department Head Assignments → Reporting managers.");
        if (matches.Count > 1) throw new InvalidOperationException("More than one reporting manager matches. Enter their work email or phone.");
        return matches[0];
    }

    private static async Task ReviewBasicEmployeeSheetAsync(MySqlConnection db, MySqlTransaction? tx, int clientId,
        EmployeeImportWorkbook workbook, List<List<string>> rows, Dictionary<string,int> map, List<Employee> existing,
        List<EmployeeImportPreflightRow> reviews, string mode, bool generateMissingCodes)
    {
        var hasFullName = HasHeader(map, "Employee Name");
        var usesManagers = UsesImportManagerDirectory(map);
        if (generateMissingCodes && (mode is InsertImportMode or UpsertImportMode) && reviews.Any(row => row.CanGenerateEmployeeCode))
        {
            var prefix = await db.ExecuteScalarAsync<string>("SELECT Code FROM clients WHERE Id=@clientId", new { clientId }, tx);
            ApplyGeneratedEmployeeCodes(workbook, reviews, existing, prefix, map);
        }
        if (!hasFullName && !usesManagers) return;
        var directory = usesManagers && rows.Skip(1).Any(row => HasImportedManager(row, map))
            ? await ReadImportManagersAsync(db, tx, clientId) : [];
        var currentById = existing.ToDictionary(employee => employee.Id);
        for (var i = 0; i < reviews.Count; i++)
        {
            var review = reviews[i];
            var source = rows[review.RowNumber - 1];
            var current = currentById.GetValueOrDefault(review.MatchedEmployeeId ?? 0);
            try
            {
                if (hasFullName && mode == UpdateImportMode && Cell(source, map, "Employee Code").Length == 0)
                    throw new InvalidOperationException("Enter the Employee Code from this client's Employee Master update sheet.");
                var full = Cell(source, map, "Employee Name");
                var split = $"{Cell(source, map, "First Name")} {Cell(source, map, "Last Name")}".Trim();
                if (hasFullName && current is null && full.Length == 0 && split.Length == 0)
                    throw new InvalidOperationException("Enter the employee name.");
                if (full.Length > 0 && NormalizeWords(full) != NormalizeWords(split))
                    throw new InvalidOperationException("Employee Name and the separate first/last name columns disagree.");
                if (current is not null && full.Length > 0 && full == $"{current.FirstName} {current.LastName}".Trim())
                    reviews[i] = review = review with { Changes = review.Changes.Where(change => change.Field is not ("firstName" or "lastName")).ToList() };
                if (!usesManagers) continue;
                ReportingManagerEntry? manager;
                try { manager = ResolveImportManager(source, map, directory); }
                catch (InvalidOperationException error)
                {
                    reviews[i] = BlockSalaryRow(review, error.Message) with { NeedsReportingManager = true };
                    continue;
                }
                if (manager is null) continue;
                if (manager.EmployeeId > 0 && current?.Id == manager.EmployeeId) throw new InvalidOperationException("An employee cannot report to themself.");
                if (current is not null && current.ReportingManagerUserId != manager.Id)
                    reviews[i] = review with { Changes = [..review.Changes.Where(change => change.Field != "reportingManagerUserId"),
                        new("reportingManagerUserId", "Reporting manager", directory.Find(item => item.Id == current.ReportingManagerUserId)?.DisplayName ?? "", manager.DisplayName, false, false)] };
                EnsureImportHeader(rows, map, "Reporting Manager User Id");
                SetImportCell(source, map, "Reporting Manager User Id", manager.Id.ToString());
            }
            catch (InvalidOperationException error) { reviews[i] = BlockSalaryRow(review, error.Message); }
        }
    }

    private static void BlockAmbiguousNewEmployeeNames(List<List<string>> rows, Dictionary<string, int> map, List<EmployeeImportPreflightRow> reviews)
    {
        string Name(List<string> row) => NormalizeWords($"{Cell(row, map, "First Name")} {Cell(row, map, "Last Name")}");
        var repeatedNames = reviews.Where(review => review.CanGenerateEmployeeCode || review.MatchStatus == "New")
            .GroupBy(review => Name(rows[review.RowNumber - 1]))
            .Where(group => group.Count() > 1).Select(group => group.Key).ToHashSet();
        for (var i = 0; i < reviews.Count; i++)
        {
            var review = reviews[i];
            var source = rows[review.RowNumber - 1];
            if (review.CanGenerateEmployeeCode && repeatedNames.Contains(Name(source)) &&
                !new[] { "Work Email", "Mobile", "PAN", "Aadhaar", "Bank Account No", "UAN Number" }.Any(field => Cell(source, map, field).Length > 0))
                reviews[i] = BlockSalaryRow(review, "This employee name occurs more than once in the upload. Enter a distinct identifier or an explicit employee code.");
        }
    }

    internal static void ApplyGeneratedEmployeeCodes(EmployeeImportWorkbook workbook,
        List<EmployeeImportPreflightRow> reviews, IReadOnlyList<Employee> existing, string? prefix, Dictionary<string, int>? map = null)
    {
        var rows = GetEmployeeDataSheet(workbook);
        map ??= HeaderMap(rows[0]);
        BlockAmbiguousNewEmployeeNames(rows, map, reviews);
        // Match the editable preview when the user imports without clicking Resolve.
        var suppliedPrefix = InferEmployeeCodePrefix(rows.Skip(1).Select(row => Cell(row, map, "Employee Code")));
        var resolutions = ResolveRosterCodes(workbook, reviews, existing, suppliedPrefix.Length > 0 ? suppliedPrefix : prefix)
            .Where(item => item.Kind == "Generated").ToDictionary(item => item.RowNumber);
        if (resolutions.Count == 0) return;
        EnsureImportHeader(rows, map, "Employee Code");
        for (var i = 0; i < reviews.Count; i++)
        {
            var review = reviews[i];
            if (!resolutions.TryGetValue(review.RowNumber, out var next)) continue;
            SetImportCell(rows[review.RowNumber - 1], map, "Employee Code", next.EmployeeCode);
            reviews[i] = review with { MatchStatus = "New", ProposedEmployeeCode = next.EmployeeCode, CanGenerateEmployeeCode = false, BlockingReasons = [] };
        }
    }

    private static async Task ValidateImportedManagerAssignmentAsync(MySqlConnection db, MySqlTransaction tx, int clientId, int employeeId, ReportingManagerEntry expected)
    {
        var manager = (await ReadImportManagersAsync(db, tx, clientId, expected.Id)).SingleOrDefault();
        if (manager is null || manager.EmployeeId != expected.EmployeeId || manager.Email != expected.Email
            || manager.Mobile != expected.Mobile || manager.DisplayName != expected.DisplayName)
            throw new InvalidOperationException("The reporting manager changed. Refresh the import preview before applying.");
        if (employeeId == 0 || manager.EmployeeId is not > 0) return;
        var links = await db.QueryAsync<(int Id, int ParentId)>("""
            SELECT e.Id, CASE WHEN COALESCE(e.ReportingManagerUserId,0)>0 THEN COALESCE(u.EmployeeId,0) ELSE e.ReportingManagerId END
            FROM employees e LEFT JOIN authusers u ON u.Id=e.ReportingManagerUserId WHERE e.ClientId=@clientId AND e.IsActive=TRUE
            """, new { clientId }, tx);
        EnsureReportingChain(manager.EmployeeId.Value, [employeeId], links.ToDictionary(item => item.Id, item => item.ParentId));
    }
}
