using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    private static readonly string[] FinalEmployeeColumns = ["Employee Code", "Employee Name", "Work Location", "Total Days", "Payable Days"];
    private static readonly string[] FinalAmountColumns = ["Gross", "Net Salary", "Monthly CTC", "Service Charge", "GST", "Invoice"];
    private static readonly string[] FinalIdentifierColumns = ["Account No.", "IFSC", "UAN", "ESIC"];
    private static readonly string[] FinalOptionalColumns = ["Department", "Present Days", "LOP Days", "Total Deductions", "Bank Name"];
    internal sealed record BillingIdentifiers(int IdentifierEmployeeId, string? BankAccountNo, string? IfscCode, string? UanNumber, string? EsicNumber, string? BankName);

    // Prefer the captured CTC. Recurring inputs use the version that existed when the run was calculated.
    private const string BillingMonthlyCtcSql = """
        ROUND(COALESCE(
            (SELECT CAST(JSON_UNQUOTE(JSON_EXTRACT(t.InputJson,'$.nativeCurrencyContext.annualCtc')) AS DECIMAL(18,2))
             FROM payroll_calculation_traces t WHERE t.PayRunId=r.Id AND t.EmployeeId=p.EmployeeId
             AND JSON_CONTAINS_PATH(t.InputJson,'one','$.nativeCurrencyContext.annualCtc') LIMIT 1),
            IF(h.ActionType='Closed Excel Salary', h.AnnualCtc, NULL),
            CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(rec.DataJson,'$.RecurringInputs.AnnualCtc')), 'null') AS DECIMAL(18,2)),
            h.AnnualCtc,
            IF(e.ClientId=p.ClientId AND e.UpdatedAt<=COALESCE(r.ProcessingCompletedAt,r.CreatedAt)
                AND NOT EXISTS (SELECT 1 FROM employee_it0008_basic_pay v WHERE v.ClientId=p.ClientId AND v.EmployeeId=p.EmployeeId),
               e.AnnualCtc,NULL)) / 12,2)
        """;

    private const string BillingCtcHistoryJoins = """
        LEFT JOIN employee_it0008_basic_pay h ON h.Id=(
            SELECT s.Id FROM employee_it0008_basic_pay s WHERE s.EmployeeId=p.EmployeeId AND s.ClientId=p.ClientId
            AND s.EffectiveFrom<=LAST_DAY(CONCAT(r.PayPeriod,'-01'))
            AND (s.EffectiveTo IS NULL OR s.EffectiveTo>=CAST(CONCAT(r.PayPeriod,'-01') AS DATE))
            AND s.CreatedAt<=COALESCE(r.ProcessingCompletedAt,r.CreatedAt)
            ORDER BY s.EffectiveFrom DESC,s.Id DESC LIMIT 1)
        LEFT JOIN employee_infotype_records rec ON rec.Id=(
            SELECT rev.Id FROM employee_infotype_records rev WHERE rev.EmployeeId=p.EmployeeId AND rev.ClientId=p.ClientId
            AND rev.InfotypeCode='0008' AND rev.ActionType='Recurring Salary Input'
            AND rev.CreatedAt<=COALESCE(r.ProcessingCompletedAt,r.CreatedAt)
            ORDER BY rev.CreatedAt DESC,rev.Id DESC LIMIT 1)
        """;

    private static async Task<List<BillingEmployeeRow>> ReadFinalBillingEmployeesAsync(MySqlConnection db,
        MySqlTransaction transaction, ReportFilter filter, bool allocateLocations = false)
    {
        var sql = $"""
            SELECT r.Id PayRunId, r.PayPeriod, r.RunName, r.RunType, r.Status, p.Id PayRunEmployeeId, p.EmployeeId,
                   p.EmployeeCode, p.EmployeeName, p.Department, p.PresentDays, p.PayableDays, p.GrossPay,
                   p.StatutoryDeductions, p.OneTimeEarnings, p.OneTimeDeductions, p.NetPay, p.ClientName,
                   CAST(COALESCE(w.Id,0) AS SIGNED) WorkLocationId, COALESCE(w.Name,'') WorkLocationName,
                   {BillingMonthlyCtcSql} MonthlyCtc,
                   CAST(COALESCE(({PayRunRepository.SavedEmployeePayrollDivisorSql("r.Id", "p.EmployeeId")}), r.TotalWorkingDays) AS SIGNED) TotalDays,
                   p.EmployeeId IdentifierEmployeeId, NULLIF(TRIM(payment.BankAccountNo),'') BankAccountNo,
                   NULLIF(TRIM(payment.IfscCode),'') IfscCode, NULLIF(TRIM(personal.UanNumber),'') UanNumber,
                   NULLIF(TRIM(personal.EsicNumber),'') EsicNumber, NULLIF(TRIM(payment.BankName),'') BankName
            FROM payruns r
            JOIN payrunemployees p ON p.PayRunId=r.Id AND p.ClientId=r.ClientId AND p.IsSkipped=FALSE
            LEFT JOIN employees e ON e.Id=p.EmployeeId AND e.ClientId=p.ClientId
            LEFT JOIN employeepaymentdetails payment ON payment.EmployeeId=e.Id
            LEFT JOIN employeepersonaldetails personal ON personal.EmployeeId=e.Id
            {BillingCtcHistoryJoins}
            LEFT JOIN employee_it0001_org_assignment a ON a.Id=(
                SELECT org.Id FROM employee_it0001_org_assignment org WHERE org.EmployeeId=p.EmployeeId AND org.ClientId=p.ClientId
                AND org.EffectiveFrom<=DATE(COALESCE(r.ProcessingCompletedAt,r.CreatedAt))
                AND (org.EffectiveTo IS NULL OR org.EffectiveTo>=DATE(COALESCE(r.ProcessingCompletedAt,r.CreatedAt)))
                AND org.CreatedAt<=COALESCE(r.ProcessingCompletedAt,r.CreatedAt)
                ORDER BY org.EffectiveFrom DESC,org.Id DESC LIMIT 1)
            LEFT JOIN worklocations w ON w.Id=IF(e.UpdatedAt<=COALESCE(r.ProcessingCompletedAt,r.CreatedAt),
                                                 e.WorkLocationId,a.WorkLocationId) AND w.ClientId=p.ClientId
            WHERE r.ClientId=@ClientId AND r.PayPeriod=@Month AND r.Status IN ('Approved','Partially Paid','Paid')
              AND (@PayRunId IS NULL OR r.Id=@PayRunId) AND (@Department IS NULL OR p.Department=@Department)
              AND (@EmployeeId IS NULL OR p.EmployeeId=@EmployeeId)
            ORDER BY p.EmployeeCode,CASE WHEN r.RunType='Regular' THEN 0 ELSE 1 END,r.Id DESC,p.Id
            """;
        var employees = (await db.QueryAsync<BillingEmployeeRow, BillingIdentifiers, BillingEmployeeRow>(sql,
            (employee, identifiers) => employee with { Identifiers = identifiers }, new { filter.ClientId, filter.Month, filter.PayRunId,
                filter.Department, filter.EmployeeId }, transaction, splitOn: nameof(BillingIdentifiers.IdentifierEmployeeId))).AsList();
        if (employees.Count == 0) return employees;
        var savedSites = (await db.QueryAsync<(int RowId, int SiteId, string Name)>("""
            SELECT DISTINCT p.Id, part.SiteId, COALESCE(w.Name,CONCAT('#',part.SiteId))
            FROM payrunemployees p
            JOIN JSON_TABLE(p.DetailsJson,'$[*].locationParts[*]' COLUMNS(SiteId INT PATH '$.WorkLocationId')) part ON part.SiteId>0
            LEFT JOIN worklocations w ON w.ClientId=p.ClientId AND w.Id=part.SiteId
            WHERE p.ClientId=@ClientId AND p.Id IN @Ids ORDER BY p.Id, part.SiteId
            """, new { filter.ClientId, Ids = employees.Select(e => e.PayRunEmployeeId).ToArray() }, transaction)).ToLookup(site => site.RowId);
        var filtered = new List<BillingEmployeeRow>();
        foreach (var employee in employees)
        {
            var sites = savedSites[employee.PayRunEmployeeId].ToArray();
            var row = sites.Length == 0 ? employee : employee with
            {
                WorkLocationId = sites.Length == 1 ? sites[0].SiteId : 0,
                WorkLocationName = string.Join(", ", sites.Select(site => site.Name)),
                SplitSiteIds = sites.Length > 1 ? sites.Select(site => site.SiteId).ToArray() : []
            };
            if (!allocateLocations && filter.WorkLocationId is int selectedSite && row.SplitSiteIds.Contains(selectedSite))
                throw new InvalidOperationException("This payroll includes earnings across multiple work locations. Select all work locations to see the employee's complete amount.");
            if (allocateLocations || !filter.WorkLocationId.HasValue || row.WorkLocationId == filter.WorkLocationId) filtered.Add(row);
        }
        return filtered;
    }

    // A component may share its display name with another template's component or a total.
    // Keep the original label wherever it uniquely identifies a column in both JSON and Excel.
    private static List<BillingComponentColumn> FinalComponentColumns(IEnumerable<BillingComponentColumn> source, HashSet<string> used)
    {
        var components = source.Where(c => !c.Category.Equals("Summary", StringComparison.OrdinalIgnoreCase))
            .Select(c => c with { Label = string.IsNullOrWhiteSpace(c.Name) ? c.ComponentCode : c.Name.Trim() }).ToList();
        var duplicateNames = components.GroupBy(c => c.Label, StringComparer.OrdinalIgnoreCase)
            .Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var result = new List<BillingComponentColumn>();
        foreach (var component in components)
        {
            var label = component.Label;
            if (duplicateNames.Contains(label) || used.Contains(label)) label += $" ({component.ComponentCode})";
            var candidate = label;
            for (var suffix = 2; !used.Add(candidate); suffix++) candidate = $"{label} ({suffix})";
            result.Add(component with { Label = candidate });
        }
        return result;
    }

    internal static ReportResult BuildFinalBillingReport(List<BillingEmployeeRow> employees,
        Dictionary<int, List<BillingComponentLine>> linesByEmployee, List<BillingComponentColumn> sourceColumns,
        bool billingEnabled, List<BillingConfigRow> configs, List<AdvancedBillingRuleRow> rules,
        IReadOnlyList<BillingComponentColumn>? configuredComponents = null, FinalBillingMasterData? master = null, InvoiceLedger? ledger = null,
        bool regional = false)
    {
        var employeeColumns = master?.Columns ?? [];
        var issueMessages = new SortedSet<string>(StringComparer.Ordinal);
        var used = FinalEmployeeColumns.Concat(FinalAmountColumns).Concat(FinalIdentifierColumns)
            .Concat(FinalOptionalColumns).Concat(FinalMasterFieldNames).Concat(employeeColumns).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (regional) used.Add("Billing Region");
        used.Add("Billing Adjustment");
        var components = FinalComponentColumns(sourceColumns, used);
        var savedCodes = components.Select(c => c.ComponentCode).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var additional = FinalComponentColumns((configuredComponents ?? []).Where(c => !savedCodes.Contains(c.ComponentCode))
            .DistinctBy(c => c.ComponentCode, StringComparer.OrdinalIgnoreCase), used);
        var report = new ReportResult
        {
            Title = "Client Billing Final Report",
            Columns = [..FinalEmployeeColumns, ..(regional ? new[] { "Billing Region" } : Array.Empty<string>()), ..components.Select(c => c.Label), ..FinalAmountColumns, ..FinalIdentifierColumns],
            OptionalColumns = [..FinalOptionalColumns, ..employeeColumns, ..additional.Select(c => c.Label)],
            EmployeeColumns = employeeColumns,
            SalaryComponentColumns = [..components.Select(c => c.Label), ..additional.Select(c => c.Label)]
        };
        var invoiceItemsByHeader = rules.Where(rule => rule.InvoiceItemsJson != null).DistinctBy(rule => rule.HeaderId)
            .ToDictionary(rule => rule.HeaderId, rule => ClientBillingCostRuleHeader.ReadInvoiceItems(rule.InvoiceItemsJson));
        // An approved off-cycle adjustment can share an employee and site with the regular
        // run. Bill their combined earnings once, including any fixed monthly service fee.
        foreach (var group in employees.GroupBy(e => (e.EmployeeId, e.WorkLocationId, SplitSites: string.Join(",", e.SplitSiteIds))))
        {
            var primary = group.First();
            var hasRegularAttendance = primary.RunType == "Regular";
            var employee = primary with
            {
                GrossPay = group.Sum(e => e.GrossPay), OneTimeEarnings = group.Sum(e => e.OneTimeEarnings),
                StatutoryDeductions = group.Sum(e => e.StatutoryDeductions),
                OneTimeDeductions = group.Sum(e => e.OneTimeDeductions),
                NetPay = group.Sum(e => e.NetPay),
                PresentDays = group.All(e => e.PresentDays.HasValue) ? group.Sum(e => e.PresentDays) : null,
                MonthlyCtc = group.Select(e => e.MonthlyCtc).FirstOrDefault(amount => amount.HasValue),
                ReasonDeductions = group.SelectMany(e => e.ReasonDeductions).GroupBy(amount => amount.Key)
                    .ToDictionary(amounts => amounts.Key, amounts => amounts.Sum(amount => amount.Value))
            };
            var lines = group.SelectMany(e => e.SiteLines ?? linesByEmployee.GetValueOrDefault(e.PayRunEmployeeId) ?? []).ToList();
            var amounts = lines.GroupBy(l => (l.Category, l.ComponentCode, l.Name))
                .ToDictionary(g => g.Key, g => g.Sum(l => l.Amount));
            var row = new Dictionary<string, object?>
            {
                ["Employee Code"] = employee.EmployeeCode, ["Employee Name"] = employee.EmployeeName,
                ["Work Location"] = employee.WorkLocationName, ["Total Days"] = employee.TotalDays,
                ["Payable Days"] = employee.SuppressUnallocatedAmounts ? null : employee.PayableDays
            };
            foreach (var component in components)
                row[component.Label] = !employee.SuppressUnallocatedAmounts && amounts.TryGetValue((component.Category, component.ComponentCode, component.Name), out var value) ? value : null;
            if (regional) row["Billing Region"] = primary.RegionName ?? (primary.BillingIssue == null ? "Unassigned" : "Allocation pending");
            row["Gross"] = employee.SuppressUnallocatedAmounts ? null : employee.GrossPay + employee.OneTimeEarnings;
            row["Net Salary"] = employee.SuppressUnallocatedAmounts ? null : employee.NetPay;
            row["Monthly CTC"] = employee.SuppressUnallocatedAmounts ? null : employee.MonthlyCtc;
            BillingAmount? billing = null;
            var parts = ledger?.NewParts();
            bool siteNeedsAllocation(int? id) => id.HasValue && employee.WorkLocationId == 0 &&
                (employee.SplitSiteIds.Length == 0 || employee.SplitSiteIds.Contains(id.Value));
            var issue = group.Select(item => item.BillingIssue).FirstOrDefault(message => message != null);
            if (billingEnabled && issue == null && !rules.Any(r => siteNeedsAllocation(r.WorkLocationId)))
            {
                var matchingRules = rules.Where(r => !r.WorkLocationId.HasValue || r.WorkLocationId == employee.WorkLocationId).ToList();
                var matchingConfigs = configs.Where(c => !c.WorkLocationId.HasValue || c.WorkLocationId == employee.WorkLocationId).ToList();
                if (regional)
                {
                    int Priority(int? site) => site == employee.WorkLocationId ? 0 : site.HasValue && site == employee.RegionId ? 1 : !site.HasValue ? 2 : 3;
                    matchingRules = rules.Where(r => Priority(r.WorkLocationId) < 3).OrderBy(r => Priority(r.WorkLocationId)).ToList();
                    matchingConfigs = configs.Where(c => Priority(c.WorkLocationId) < 3).OrderBy(c => Priority(c.WorkLocationId))
                        .GroupBy(c => c.RateCardType).Select(g => g.First()).ToList();
                }
                if (group.Any(item => item.SiteLines != null) && (matchingRules.Where(r => r.HeaderId == matchingRules[0].HeaderId)
                    .Any(r => r.BaseType == ClientBillingServiceCharge.MonthlyCtcBase || r.RateType == "Fixed" || r.LineType == "Fixed Charge")
                    || matchingRules.Count == 0 && matchingConfigs.Any(c => c.RateType == "Fixed")))
                    issue = $"{employee.EmployeeCode}: a split-location rule requires a monthly CTC or fixed-charge allocation.";
                if (issue == null)
                {
                    if (matchingRules.Count > 0) billing = CalculateAdvancedBilling(employee, lines, matchingRules, invoiceItemsByHeader, parts);
                    else if (matchingConfigs.Count > 0 && !configs.Any(c => siteNeedsAllocation(c.WorkLocationId)))
                        billing = CalculateBilling(employee, lines, matchingConfigs, parts);
                }
            }
            if (issue != null) issueMessages.Add(issue);
            if (ledger is not null)
            {
                if (issue != null) ledger.Missing.Add(issue);
                ledger.Add(group.ToList(), parts!, billing?.FinalAmount);
                continue;
            }
            row["Service Charge"] = billing?.ServiceCharge;
            row["GST"] = billing?.GstAmount;
            row["Invoice"] = billing?.FinalAmount;
            row["Account No."] = employee.Identifiers?.BankAccountNo;
            row["IFSC"] = employee.Identifiers?.IfscCode;
            row["UAN"] = employee.Identifiers?.UanNumber;
            row["ESIC"] = employee.Identifiers?.EsicNumber;
            row["Department"] = primary.Department;
            row["Present Days"] = hasRegularAttendance && !primary.SuppressUnallocatedAmounts ? primary.PresentDays : null;
            row["LOP Days"] = hasRegularAttendance && !primary.SuppressUnallocatedAmounts ? Math.Max(0m, primary.TotalDays - primary.PayableDays) : null;
            row["Total Deductions"] = employee.SuppressUnallocatedAmounts ? null : employee.StatutoryDeductions + employee.OneTimeDeductions;
            row["Bank Name"] = employee.Identifiers?.BankName;
            if (master?.Values.TryGetValue(employee.EmployeeId, out var details) == true)
                foreach (var (label, value) in details) row.Add(label, value);
            report.Rows.Add(row);
        }
        if (issueMessages.Count > 0) report.BillingIssues = issueMessages.ToList();
        return report;
    }

    private static decimal CustomInvoiceAmount(string[] items, List<BillingComponentLine> lines, decimal serviceCharge, decimal gst)
    {
        return decimal.Round(items.Sum(item => item switch
        {
            "service-charge" => serviceCharge,
            "gst" => gst,
            _ when item.StartsWith("component:", StringComparison.Ordinal) => ComponentAmount(lines, item["component:".Length..]),
            _ => throw new InvalidOperationException($"Unknown invoice formula item '{item}'. Review the client billing rule.")
        }), 2);
    }
}
