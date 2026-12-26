using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    private static readonly (string Header, string Type)[] ImportDropdowns =
    [
        ("Department", "Department"), ("Designation", "Designation"), ("Grade", "Employee Grade"),
        ("Employee Type", "Employment Type"), ("Employee Category", "Employee Category")
    ];

    internal sealed record ImportMasterValue(string Type, string Value, bool IsActive);
    internal sealed record ImportLocation(int Id, string Name, bool IsActive);
    internal sealed record ImportManager(int Id, int? EmployeeId, string Email, bool IsActive);

    private static async Task<BulkMasterReview?> ReviewEmployeeUploadAsync(MySqlConnection db, int clientId, List<List<string>> rows,
        Dictionary<string, int> map, List<Employee> existing, List<EmployeeImportPreflightRow> reviews, string mode, ImportMasterPlan? plan)
    {
        // One client-scoped lookup per master, independent of the number of employees.
        var catalog = new List<ImportMasterEntry>();
        if (ImportDropdowns.Any(field => HasHeader(map, field.Header)))
            catalog.AddRange((await db.QueryAsync<(int Id, int ClientId, string Type, string Value, bool IsActive)>(
                "SELECT Id, ClientId, Type, TRIM(Value), IsActive FROM dropdownmasters WHERE ClientId IN (0,@clientId) AND Type IN @types",
                new { clientId, types = ImportDropdowns.Select(field => field.Type).ToArray() }))
                .Select(m => new ImportMasterEntry(m.Id, m.ClientId, m.Type, m.Value, m.IsActive, "")));
        if (HasAnyHeader(map, "Work Location Id", "Work Location"))
            catalog.AddRange((await db.QueryAsync<(int Id, string Name, bool IsActive, string Detail)>(
                "SELECT Id,TRIM(Name),IsActive,CONCAT_WS(', ',NULLIF(City,''),NULLIF(State,'')) FROM worklocations WHERE ClientId=@clientId", new { clientId }))
                .Select(m => new ImportMasterEntry(m.Id, clientId, "Work Location", m.Name, m.IsActive, m.Detail)));
        var owners = MatchedMasterOwners(clientId, mode, existing, reviews);
        var masterReview = plan == null ? null : ResolveImportMasters(clientId, rows, reviews.Select(r => r.RowNumber), catalog, plan, owners);
        var approved = plan?.Approved.Where(m => m.Id > 0).Select(m => (m.Type == "Work Location", m.Id)).ToHashSet();
        var drops = catalog.Where(m => m.Type != "Work Location").Select(m => new ImportMasterValue(m.Type, m.Value, m.IsActive || approved?.Contains((false, m.Id)) == true));
        var locations = catalog.Where(m => m.Type == "Work Location").Select(m => new ImportLocation(m.Id, m.Value, m.IsActive || approved?.Contains((true, m.Id)) == true));
        CheckEmployeeUploadRows(rows, existing, reviews, drops, locations, mode, owners);

        if (HasAnyHeader(map, "Reporting Manager User Id", "Reporting Manager Email") && rows.Skip(1).Any(row => HasImportedManager(row, map)))
        {
            var managers = (await db.QueryAsync<ImportManager>("SELECT Id,EmployeeId,COALESCE(Email,'') Email,IsActive FROM authusers WHERE ClientId IS NULL OR ClientId=@clientId", new { clientId })).AsList();
            var links = await db.QueryAsync<(int Id, int ParentId)>("""
                SELECT e.Id, CASE WHEN COALESCE(e.ReportingManagerUserId,0)>0 THEN COALESCE(u.EmployeeId,0) ELSE e.ReportingManagerId END
                FROM employees e LEFT JOIN authusers u ON u.Id=e.ReportingManagerUserId WHERE e.ClientId=@clientId AND e.IsActive=TRUE
                """, new { clientId });
            CheckImportManagers(rows, reviews, managers, links.ToDictionary(item => item.Id, item => item.ParentId));
        }
        if (HasAnyHeader(map, "Salary Template Id", "Salary Template") &&
            !HasAnyHeader(map, SalaryInputDate, SalaryApplyMode, EntryLevelCtc) && !rows[0].Any(h => h.Contains(SalaryInputMarker, StringComparison.OrdinalIgnoreCase)))
        {
            var templates = ReadSalaryTemplates(await PayrollDataTableStore.GetSetupJsonAsync(db)).Where(t => TemplateForClient(t, clientId)).ToList();
            var ids = templates.ToDictionary(t => t.Id, StringComparer.OrdinalIgnoreCase);
            var names = templates.GroupBy(t => t.Name, StringComparer.OrdinalIgnoreCase).ToDictionary(g => g.Key, g => g.ToList(), StringComparer.OrdinalIgnoreCase);
            for (var i = 0; i < reviews.Count; i++)
            {
                var row = rows[reviews[i].RowNumber - 1];
                var id = Cell(row, map, "Salary Template Id");
                var name = Cell(row, map, "Salary Template");
                var errors = new List<string>();
                var template = ResolveSalaryTemplate(id, name, ids, names, errors, "Employees", reviews[i].RowNumber);
                if (errors.Count > 0)
                    reviews[i] = BlockSalaryRow(reviews[i], (id.Length > 0 ? "Salary Template Id" : "Salary Template") + " — " + errors[0].Split(": ", 2)[^1]);
                else if (template is not null && name.Length > 0 && !name.Equals(template.Name, StringComparison.OrdinalIgnoreCase))
                    reviews[i] = BlockSalaryRow(reviews[i], "Salary Template — The name and ID refer to different templates. Check both values.");
            }
        }
        return masterReview;
    }

    internal static void CheckImportManagers(List<List<string>> rows, List<EmployeeImportPreflightRow> reviews,
        List<ImportManager> managers, Dictionary<int, int> parents)
    {
        var map = HeaderMap(rows[0]);
        var byId = managers.Where(m => m.IsActive).ToDictionary(m => m.Id);
        var byEmail = byId.Values.ToLookup(m => m.Email.Trim(), StringComparer.OrdinalIgnoreCase);
        var assignments = new Dictionary<int, int>();
        for (var i = 0; i < reviews.Count; i++)
        {
            var review = reviews[i];
            var row = rows[review.RowNumber - 1];
            var id = Cell(row, map, "Reporting Manager User Id");
            var email = Cell(row, map, "Reporting Manager Email");
            if (id.Length == 0 && email.Length == 0) continue;
            var matches = id.Length > 0
                ? byId.TryGetValue(int.TryParse(id, out var key) ? key : 0, out var user) ? new[] { user } : []
                : byEmail[email].Take(2).ToArray();
            if (matches.Length != 1 || email.Length > 0 && !email.Equals(matches[0].Email.Trim(), StringComparison.OrdinalIgnoreCase))
            {
                reviews[i] = BlockSalaryRow(review, "Reporting Manager — Check the ID and email. They must match one active manager for this client.")
                    with { NeedsReportingManager = true };
                continue;
            }
            if (matches[0].EmployeeId is > 0 && review.MatchedEmployeeId is int employeeId)
            {
                assignments[i] = matches[0].EmployeeId!.Value;
                parents[employeeId] = assignments[i];
            }
        }
        foreach (var (i, managerId) in assignments)
        {
            try { EnsureReportingChain(managerId, [reviews[i].MatchedEmployeeId!.Value], parents); }
            catch (InvalidOperationException error) { reviews[i] = BlockSalaryRow(reviews[i], "Reporting Manager — " + error.Message); }
        }
    }

    // Never clear keys, amounts or saved Master values. Indexes refer to the submitted sheet,
    // whose aliases are normalized in place and whose generated headers are appended.
    internal static void CheckEmployeeUploadRows(List<List<string>> rows, IReadOnlyList<Employee> existing,
        List<EmployeeImportPreflightRow> reviews, IEnumerable<ImportMasterValue> drops, IEnumerable<ImportLocation> locations, string mode,
        IReadOnlyDictionary<int, Employee>? masterOwners = null)
    {
        var map = HeaderMap(rows[0]);
        var inactive = drops.Where(d => !d.Type.Equals("Employee Category", StringComparison.OrdinalIgnoreCase)
                || !SkillCategories.Contains(d.Value.Trim(), StringComparer.OrdinalIgnoreCase))
            .GroupBy(d => (Norm(d.Type), d.Value.Trim().ToUpperInvariant()))
            .Where(group => !group.Any(d => d.IsActive)).Select(group => group.Key).ToHashSet();
        var locationById = locations.Where(l => l.IsActive).ToDictionary(l => l.Id);
        var locationByName = locations.ToLookup(l => l.Name.Trim(), StringComparer.OrdinalIgnoreCase);
        var employeeByCode = BuildIdentityMap(existing, e => NormalizeCode(e.EmployeeCode));
        var optional = new (string Header, Func<Employee,string?> Saved, Func<string,string> Key)[]
        {
            ("PAN", e => e.PersonalDetails?.PanNumber, NormalizePan),
            ("Aadhaar", e => e.PersonalDetails?.AadhaarNumber, NormalizeAadhaar),
            ("Mobile", e => e.PersonalDetails?.Mobile, NormalizeMobile),
            ("UAN Number", e => e.PersonalDetails?.UanNumber, NormalizeDigits),
            ("ESIC Number", e => e.PersonalDetails?.EsicNumber, NormalizeDigits),
            ("Bank Account No", e => e.PaymentDetails?.BankAccountNo, NormalizeBankAccount),
            ("Work Email", e => e.WorkEmail, NormalizeCode)
        }.Where(f => HasHeader(map, f.Header)).Select(f => (
            f.Header, f.Key,
            Owners: BuildIdentityMap(existing, e => f.Key(f.Saved(e) ?? "")),
            Uploaded: reviews.ToLookup(r => {
                var text = Cell(rows[r.RowNumber - 1], map, f.Header);
                return text.Length > 0 && InvalidEmployeeCell(f.Header, text) is null ? f.Key(text) : "";
            }, r => r.RowNumber)
        )).ToArray();

        for (var i = 0; i < reviews.Count; i++)
        {
            var review = reviews[i];
            var row = rows[review.RowNumber - 1];
            string Value(string column) => Cell(row, map, column);
            var clear = new HashSet<int>();
            void Mark(string column) { if (map.TryGetValue(Norm(column), out var index)) clear.Add(index); }
            void Issue(string column, string message, bool clearable = false)
            {
                if (clearable) Mark(column);
                review = BlockSalaryRow(review, $"{column} — {message}");
            }
            foreach (var (header, type) in ImportDropdowns)
            {
                var value = Value(header);
                if (RetainsMasterLabel(masterOwners?.GetValueOrDefault(review.RowNumber), header, value)) continue;
                if (value.Length > 100) Issue(header, "Use at most 100 characters.");
                else if (value.Length > 0 && inactive.Contains((Norm(type), value.ToUpperInvariant())))
                    Issue(header, $"'{value}' is inactive. Activate it in Dropdown Masters or use an active value.");
            }
            foreach (var (field, max) in new[] { ("Employee Code", 50), ("First Name", 100), ("Last Name", 100), ("Work Email", 150) })
                if (Value(field).Length > max) Issue(field, $"Use at most {max} characters.", field == "Work Email");

            var id = Value("Work Location Id");
            var name = Value("Work Location");
            if (id.Length > 0)
            {
                if (!int.TryParse(id, out var number) || !locationById.TryGetValue(number, out var location))
                    Issue("Work Location Id", "This ID is inactive or does not belong to this client. Check Work Locations.", true);
                else if (name.Length > 0 && !name.Equals(location.Name.Trim(), StringComparison.OrdinalIgnoreCase))
                    Issue("Work Location Id", $"ID {id} is for '{location.Name}', not '{name}'. Clear the ID to use the name.", true);
            }
            if (name.Length > 200) Issue("Work Location", "Use at most 200 characters.");
            else if (name.Length > 0 && id.Length == 0)
            {
                var matches = locationByName[name];
                if (matches.Count(l => l.IsActive) > 1) Issue("Work Location", $"More than one location is named '{name}'. Enter the correct location ID.");
                else if (matches.Any() && !matches.Any(l => l.IsActive)) Issue("Work Location", $"'{name}' is inactive. Activate it or choose an active location.");
            }

            if (Value("Salary Json") is { Length: > 0 } salary && !TrySalaryMap(salary, out _))
                Issue("Salary Json", "Enter a number for each salary component.");
            if (Value("IFSC") is { Length: > 0 } ifsc && !Regex.IsMatch(ifsc.ToUpperInvariant(), @"^[A-Z]{4}0[A-Z0-9]{6}$"))
                Issue("IFSC", "Enter 4 letters, a zero and 6 letters or digits.", true);
            foreach (var date in new[] { "Date Of Birth", "Date Of Joining" })
                if (Value(date).Length > 0 && !TryDate(Value(date), out _)) Issue(date, "Enter a valid date like 25-12-2026.", true);
            if (Value("Gender") is { Length: > 0 } gender && !new[] { "Male", "Female", "Other" }.Contains(gender, StringComparer.OrdinalIgnoreCase))
                Issue("Gender", "Enter Male, Female or Other.", true);
            if (Value("Payment Mode") is { Length: > 0 } payment && !new[] { "Bank Transfer", "Cheque", "Cash" }.Contains(payment, StringComparer.OrdinalIgnoreCase))
                Issue("Payment Mode", "Enter Bank Transfer, Cheque or Cash.", true);
            if (Value("Reporting Manager Email") is { Length: > 0 } managerEmail && !EmailOk(managerEmail))
                Issue("Reporting Manager Email", "Enter a valid manager email address.", true);
            if (Value("Reporting Manager Phone") is { Length: > 0 } phone && NormalizeMobile(phone).Length == 0)
                Issue("Reporting Manager Phone", "Enter the manager's phone number.", true);

            var code = Value("Employee Code");
            int? explicitTarget = int.TryParse(Value("Employee ID"), out var employeeId) ? employeeId
                : LookupIdentity(employeeByCode, NormalizeCode(code)) is [var owner] ? owner.Id : null;
            var target = explicitTarget ?? (mode == InsertImportMode ? null : review.MatchedEmployeeId);
            foreach (var field in optional)
            {
                var value = Value(field.Header);
                if (value.Length == 0) continue;
                var key = field.Key(value);
                var invalid = InvalidEmployeeCell(field.Header, value);
                if (invalid is not null)
                {
                    Issue(field.Header, invalid, true);
                    continue;
                }
                if (key.Length == 0) continue;
                var others = field.Uploaded[key];
                var statutory = field.Header is "UAN Number" or "ESIC Number";
                if (others.Count() > 1)
                {
                    Mark(field.Header);
                    if (statutory)
                        review = BlockSalaryRow(review, $"{field.Header} is also supplied on workbook row(s) {string.Join(", ", others.Where(n => n != review.RowNumber))}.");
                }
                var owners = LookupIdentity(field.Owners, key);
                var other = owners.FirstOrDefault(e => e.Id != target);
                if (other is null) continue;
                if (statutory || mode == InsertImportMode && explicitTarget is null)
                    Issue(field.Header, $"Already used by employee {other.EmployeeCode}. Check the number.", true);
                else if (review.BlockingReasons.Count > 0 || review.CanResolveConflict)
                    Mark(field.Header);
            }
            reviews[i] = review with
            {
                ImportedEmployeeName = $"{Value("First Name")} {Value("Last Name")}".Trim(),
                ClearableColumns = clear.Count > 0 ? clear.Order().ToArray() : null
            };
        }
    }

    private static string? InvalidEmployeeCell(string field, string value)
    {
        var compact = Regex.Replace(value, @"[\s-]", "");
        return field switch
        {
            "PAN" when !Regex.IsMatch(Regex.Replace(value, @"\s", "").ToUpperInvariant(), @"^[A-Z]{5}[0-9]{4}[A-Z]$") => "Enter 5 letters, 4 digits and a final letter.",
            "Mobile" when AuthRepository.NormalizeEmployeeLoginPhone(value).Length == 0 => "Enter a valid 10-digit Indian mobile number, optionally with +91.",
            "Aadhaar" when !Regex.IsMatch(compact, @"^[2-9][0-9]{11}$") || compact.Distinct().Count() == 1 => "Enter 12 digits starting with 2 to 9.",
            "UAN Number" when !Regex.IsMatch(compact, @"^[0-9]{12}$") || compact.Distinct().Count() == 1 => "Enter a valid 12-digit UAN.",
            "ESIC Number" when !Regex.IsMatch(compact, @"^[0-9]{10}$") || compact.Distinct().Count() == 1 => "Enter a valid 10-digit ESIC number.",
            "Work Email" when !EmailOk(value) => "Enter an email address like name@example.com.",
            "Bank Account No" when !Regex.IsMatch(Regex.Replace(value, @"\s", ""), @"^[0-9]{6,34}$") => "Enter all 6 to 34 account digits as text, including leading zeros.",
            _ => null
        };
    }
}
