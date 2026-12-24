using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EssMssRepository
{
    public async Task<IReadOnlyList<PayrollLocationPayslipSummary>> GetLocationPayslipSummariesAsync(int clientId, int payRunId, int workLocationId)
    {
        await using var db = Connection(); await db.OpenAsync();
        var parts = await ReadLocationPayslipPartsAsync(db, null, clientId, payRunId, workLocationId);
        return parts.Select(part => part.Summary).ToArray();
    }

    public async Task<PayrollLocationPayslipReview> GetLocationPayslipReviewAsync(int clientId, int payRunId, int workLocationId)
    {
        await using var db = Connection(); await db.OpenAsync();
        var issues = new List<PayrollLocationPayslipIssue>();
        var parts = await ReadLocationPayslipPartsAsync(db, null, clientId, payRunId, workLocationId, reviewIssues: issues);
        return new(parts.Select(part => part.Summary).ToArray(), issues);
    }

    public async Task<IReadOnlyList<PayrollLocationPayslipDocument>> GetLocationPayslipDocumentsAsync(int clientId, int payRunId, int workLocationId = 0)
    {
        await using var db = Connection(); await db.OpenAsync();
        var parts = await ReadLocationPayslipPartsAsync(db, null, clientId, payRunId, workLocationId);
        if (parts.Count == 0) return [];
        var organization = await db.QueryFirstOrDefaultAsync<Organization>("SELECT * FROM organizations ORDER BY Id LIMIT 1") ?? new Organization();
        var template = await db.QueryFirstOrDefaultAsync<EssPayslipTemplate>(@"SELECT Id,ClientId,Name,Theme,ShowLogo,ShowClient,ShowYtd,ShowBank,Note,Active
FROM paysliptemplates WHERE Active=TRUE AND (ClientId=@ClientId OR ClientId=0)
ORDER BY CASE WHEN ClientId=@ClientId THEN 0 ELSE 1 END,Id DESC LIMIT 1", new { ClientId = clientId }) ?? new EssPayslipTemplate();
        var referenceSelection = await GuardReferenceInformationTemplateAsync(db, template, clientId, payRunId);
        template = referenceSelection.Manifested ? referenceSelection.Template : await ResolvePayslipPeriodTemplateAsync(db, template, clientId, parts[0].Saved.PayPeriod);
        // A split slip is period/location-specific; employee-wide YTD remains in
        // the existing consolidated document. No template is saved or modified.
        template.ShowYtd = false;
        var documents = new List<PayrollLocationPayslipDocument>();
        foreach (var part in parts)
        {
            var (saved, _, key, locationId, nativePart) = part;
            var locationName = saved.WorkLocation;
            var html = BuildPayslipHtml(organization, template, saved, new EssPayslipYtd());
            if (nativePart) html = html.Replace(Detail("LOP", Amount(Math.Max(0, saved.TotalWorkingDays - saved.PayableDays))),
                Detail("Attendance scope", "This location part"), StringComparison.Ordinal)
                .Replace(Detail("Working Days", saved.TotalWorkingDays), Detail("Payroll divisor", saved.TotalWorkingDays), StringComparison.Ordinal);
            if (saved.RunStatus is "Draft" or "Pending Approval") html = html.Replace("<main class=", "<div style=\"text-align:center;font:bold 14px sans-serif;padding:8px\">DRAFT — PAYROLL APPROVAL PENDING</div><main class=", StringComparison.Ordinal);
            var lines = ParsePayslipLines(saved.DetailsJson);
            documents.Add(new(saved.EmployeeId, saved.EmployeeCode, saved.EmployeeName, key, locationId, locationName,
                saved.GrossPay + saved.OneTimeEarnings, saved.StatutoryDeductions + saved.OneTimeDeductions, saved.NetPay, saved.PresentDays, saved.PayableDays,
                $"payslip-{SafeFile(saved.EmployeeCode)}-{SafeFile(saved.PayPeriod)}-{locationId}-{SafeFile(key)}.html", html)
            {
                // Print-only adapter to the existing paginated PDF renderer.
                // It is never saved as an Excel batch or calculation source.
                PrintSnapshot = new ExcelPayslipRow { Id = key, SourceRow = documents.Count + 1, EmployeeCode = saved.EmployeeCode, EmployeeName = saved.EmployeeName,
                    Earnings = lines.Where(l => l.Amount != 0 && l.Category is "Earning" or "Reimbursement").Select(l => new ExcelPayslipAmount { Label = l.Name, Amount = l.Amount }).ToList(),
                    Deductions = lines.Where(l => l.Amount != 0 && l.Category.Contains("Deduction", StringComparison.OrdinalIgnoreCase)).Select(l => new ExcelPayslipAmount { Label = l.Name, Amount = l.Amount }).ToList(),
                    EmployerContributions = lines.Where(l => l.Amount != 0 && l.Category == "Benefit").Select(l => new ExcelPayslipAmount { Label = l.Name, Amount = l.Amount }).ToList(),
                    NetPay = saved.NetPay, DeclaredGross = saved.GrossPay + saved.OneTimeEarnings, DeclaredDeductions = saved.StatutoryDeductions + saved.OneTimeDeductions,
                    Information = [new() { Label = "Location", Value = locationName }, new() { Label = "Designation", Value = saved.Designation },
                        new() { Label = "Present days", Value = saved.PresentDays?.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? "Not supplied" },
                        new() { Label = "Payable days", Value = saved.PayableDays.ToString(System.Globalization.CultureInfo.InvariantCulture) },
                        new() { Label = "Payroll divisor", Value = (SavedPayrollAttendancePresentation.PayrollDays(saved.DetailsJson,saved.ClientId,saved.EmployeeId,saved.PayPeriod,saved.PresentDays,saved.PayableDays)??saved.TotalWorkingDays).ToString() },
                        new() { Label = "Account No", Value = PayslipPresentation.AccountNumber(saved.BankAccountNo) }, new() { Label = "IFSC", Value = saved.IfscCode }] }
            });
        }
        return documents;
    }

    internal static async Task<IReadOnlyList<LocationPayslipPart>> ReadLocationPayslipPartsAsync(MySqlConnection db, MySqlTransaction? transaction,
        int clientId, int payRunId, int workLocationId, int? employeeId = null, string? partKey = null,
        List<PayrollLocationPayslipIssue>? reviewIssues = null)
    {
        if (clientId <= 0 || payRunId <= 0 || workLocationId < 0 || employeeId is <= 0)
            throw new InvalidOperationException("Select a saved payroll and location.");
        var scope = new { ClientId = clientId, PayRunId = payRunId, EmployeeId = employeeId };
        var rows = (await db.QueryAsync<EssPayslipRow>(@"SELECT p.Id PayRunEmployeeId,p.PayRunId,p.EmployeeId,p.ClientId,p.EmployeeCode,p.EmployeeName,p.Department,
p.PresentDays,p.PayableDays,p.GrossPay,p.StatutoryDeductions,p.OneTimeEarnings,p.OneTimeDeductions,p.NetPay,p.PaymentStatus,p.PaymentDate,p.DetailsJson,p.MonthlyGross,
r.PayPeriod,r.PayDate,r.Status RunStatus,r.RunType,r.TotalWorkingDays,COALESCE(c.Name,'') ClientName,
COALESCE(e.WorkEmail,'') WorkEmail,COALESCE(e.Designation,'') Designation,COALESCE(e.DateOfJoining,'') DateOfJoining,
COALESCE(e.WorkLocationId,0) WorkLocationId,COALESCE(w.Name,'') WorkLocation,
COALESCE(e.AnnualCtc,0) AnnualCtc,COALESCE(e.Grade,'') Grade,COALESCE(pd.Mobile,'') Mobile,COALESCE(pd.EsicNumber,'') EsicNumber,
COALESCE(pd.AadhaarNumber,'') AadhaarNumber,COALESCE(pd.Address,'') Address,COALESCE(pd.PanNumber,'') PanNumber,
COALESCE(pd.UanNumber,'') UanNumber,COALESCE(pay.BankName,'') BankName,COALESCE(pay.BankAccountNo,'') BankAccountNo,COALESCE(pay.IfscCode,'') IfscCode
FROM payrunemployees p JOIN payruns r ON r.Id=p.PayRunId LEFT JOIN clients c ON c.Id=p.ClientId
LEFT JOIN employees e ON e.Id=p.EmployeeId AND e.ClientId=p.ClientId
LEFT JOIN worklocations w ON w.Id=e.WorkLocationId AND w.ClientId=p.ClientId
LEFT JOIN employeepersonaldetails pd ON pd.EmployeeId=e.Id LEFT JOIN employeepaymentdetails pay ON pay.EmployeeId=e.Id
WHERE p.ClientId=@ClientId AND r.ClientId=@ClientId AND p.PayRunId=@PayRunId AND p.IsSkipped=FALSE
AND (@EmployeeId IS NULL OR p.EmployeeId=@EmployeeId)
AND r.Status IN ('Draft','Pending Approval','Approved','Partially Paid','Paid') ORDER BY p.EmployeeCode,p.EmployeeId", scope, transaction)).ToList();
        if (rows.Count == 0) return [];
        var sites = (await db.QueryAsync<WorkLocation>("SELECT Id,Name,IsActive FROM worklocations WHERE ClientId=@ClientId", scope, transaction)).AsList();
        var locations = sites.ToDictionary(location => location.Id, location => location.Name);
        var assignments = await LocationReferencesAsync(db, transaction, clientId, payRunId, employeeId);
        return ProjectLocationPayslips(rows, locations, assignments, workLocationId, partKey, reviewIssues,
            sites.Where(site => site.IsActive).Select(site => site.Id).ToHashSet());
    }

    internal static async Task<ILookup<int, string?>> LocationReferencesAsync(MySqlConnection db, MySqlTransaction? transaction,
        int clientId, int payRunId, int? employeeId = null, bool forUpdate = false)
    {
        var scope = new { ClientId = clientId, PayRunId = payRunId, EmployeeId = employeeId };
        var nativeTableExists = await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM information_schema.tables
WHERE table_schema=DATABASE() AND table_name='employee_payroll_location_allocations')", transaction: transaction);
        var references = !nativeTableExists ? [] : (await db.QueryAsync<LocationSlipReference>(@"SELECT a.employee_id EmployeeId,a.reference_assignment_id AssignmentId
FROM employee_payroll_location_allocations a JOIN payruns r ON r.ClientId=a.client_id AND r.PayPeriod=a.pay_period
WHERE r.Id=@PayRunId AND a.client_id=@ClientId AND (@EmployeeId IS NULL OR a.employee_id=@EmployeeId)" + (forUpdate ? " FOR UPDATE" : ""), scope, transaction)).ToArray();
        return references.ToLookup(reference => reference.EmployeeId, reference => reference.AssignmentId);
    }

    internal static IReadOnlyList<LocationPayslipPart> ProjectLocationPayslips(IEnumerable<EssPayslipRow> rows,
        IReadOnlyDictionary<int, string> locations, ILookup<int, string?> assignments, int workLocationId,
        string? partKey = null, List<PayrollLocationPayslipIssue>? reviewIssues = null, IReadOnlySet<int>? activeLocations = null)
    {
        var result = new List<LocationPayslipPart>();
        bool Matches(int locationId, string key) => (workLocationId == 0 || locationId == workLocationId)
            && (partKey is null || string.Equals(key, partKey, StringComparison.Ordinal));
        foreach (var row in rows)
        {
            var choices = assignments[row.EmployeeId].Distinct().ToList();
            IReadOnlyList<PayrollLocationPayslipProjection.Part> native;
            try
            {
                if (choices.Count > 1) throw new InvalidOperationException("Saved monthly reference assignments disagree.");
                native = PayrollLocationPayslipProjection.Build(new PayRunEmployee { EmployeeId = row.EmployeeId, DetailsJson = row.DetailsJson,
                    GrossPay = row.GrossPay, StatutoryDeductions = row.StatutoryDeductions, OneTimeEarnings = row.OneTimeEarnings,
                    OneTimeDeductions = row.OneTimeDeductions, NetPay = row.NetPay }, choices.FirstOrDefault());
            }
            catch (PayrollLocationPayslipProjection.MonthlyReferenceRequired error)
            {
                // A location-specific export may proceed only if this employee is outside it.
                if (workLocationId > 0 && !error.LocationIds.Contains(workLocationId)) continue;
                if (reviewIssues is null) throw;
                var options = error.LocationIds.Select(id => new PayrollLocationPayslipSite(id,
                    locations.GetValueOrDefault(id) ?? $"Location #{id}",
                    error.Options.ContainsKey(id) && activeLocations?.Contains(id) == true)).ToArray();
                var editable = row.RunStatus == "Draft" && row.RunType == "Regular" && options.Any(site => site.Selectable);
                reviewIssues.Add(new(row.EmployeeId, row.EmployeeCode, row.EmployeeName, options, row.WorkLocationId, row.WorkLocation,
                    editable ? PayrollLocationPayslipProjection.ReviewVersion(row.PayRunEmployeeId, row.WorkLocationId, row.DetailsJson) : null));
                continue;
            }
            if (native.Count == 0)
            {
                var key = "employee:" + row.EmployeeId;
                if (Matches(row.WorkLocationId, key)) result.Add(new(row, row, key, row.WorkLocationId, Split: false));
                continue;
            }
            foreach (var part in native.Where(part => Matches(part.WorkLocationId, part.Key)))
            {
                var copy = row.Copy();
                copy.WorkLocation = locations.GetValueOrDefault(part.WorkLocationId) ?? throw new InvalidOperationException("Saved payroll location is unavailable in this client.");
                copy.PresentDays = part.PresentDays; copy.PayableDays = part.PayableDays; copy.TotalWorkingDays = part.PayrollDays;
                copy.GrossPay = part.Gross; copy.StatutoryDeductions = part.Deductions; copy.NetPay = part.Net;
                copy.OneTimeEarnings = copy.OneTimeDeductions = 0; copy.DetailsJson = part.DetailsJson;
                result.Add(new(copy, row, part.Key, part.WorkLocationId, Split: true));
            }
        }
        return result;
    }

    internal sealed record LocationPayslipPart(EssPayslipRow Saved, EssPayslipRow Employee, string Key, int LocationId, bool Split)
    {
        internal PayrollLocationPayslipSummary Summary => new(Saved.EmployeeId, Saved.EmployeeCode, Saved.EmployeeName, Key, LocationId,
            Saved.WorkLocation, Saved.GrossPay + Saved.OneTimeEarnings, Saved.StatutoryDeductions + Saved.OneTimeDeductions,
            Saved.NetPay, Saved.PresentDays, Saved.PayableDays);
    }

    internal sealed partial class EssPayslipRow
    {
        public int WorkLocationId { get; set; }
        public decimal MonthlyGross { get; set; }
        public decimal AnnualCtc { get; set; }
        public string Grade { get; set; } = "";
        public string Mobile { get; set; } = "";
        public string EsicNumber { get; set; } = "";
        public string AadhaarNumber { get; set; } = "";

        internal EssPayslipRow Copy() => (EssPayslipRow)MemberwiseClone();
    }

    private sealed record LocationSlipReference(int EmployeeId, string? AssignmentId);
}
