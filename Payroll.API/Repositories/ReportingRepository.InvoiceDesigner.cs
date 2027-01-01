using System.Globalization;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    public async Task<ClientInvoiceDesigner> GetInvoiceDesignerAsync(int clientId, bool showPayment)
    {
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, isReadOnly: true);
        if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@clientId AND IsActive=TRUE)", new { clientId }, tx))
            throw new KeyNotFoundException("Select an active client.");

        var states = (await db.QueryAsync<string>("""
            SELECT DISTINCT TRIM(Value) FROM dropdownmasters
            WHERE Type='State' AND IsActive=TRUE AND ClientId IN (0,@clientId) AND TRIM(Value)<>''
            ORDER BY 1
            """, new { clientId }, tx)).AsList();
        var components = await ReadInvoiceDesignerComponentsAsync(db, tx, clientId);
        var today = EmployeeEmploymentRules.Today;
        var period = new DateTime(today.Year, today.Month, 1);
        var (configs, module, rules) = await ReadBillingRulesAsync(db, tx, clientId, period, true);
        var rates = new SortedSet<decimal>();
        var service = new SortedSet<string>(StringComparer.OrdinalIgnoreCase);
        if (module?.IsEnabled == true)
        {
            // The final report gives the first effective header at each location priority over older overlaps.
            var headers = rules.GroupBy(r => r.WorkLocationId).Select(g => g.Where(r => r.HeaderId == g.First().HeaderId).ToList()).ToList();
            foreach (var header in headers)
            {
                var items = ClientBillingCostRuleHeader.ReadInvoiceItems(header[0].InvoiceItemsJson);
                if (header.Any(r => r.TaxApplicable) && (items.Length == 0 || items.Contains("gst")))
                    rates.Add(header[0].GstRatePercent);
                if (items.Length == 0 || items.Contains("service-charge"))
                    foreach (var line in header.Where(r => r.LineType == "Commission"))
                        service.Add(InvoiceParts.ServiceLabel(line));
            }
            var coveredLocations = headers.Select(h => h[0].WorkLocationId).ToHashSet();
            foreach (var config in configs.Where(c => !coveredLocations.Contains(null) && !coveredLocations.Contains(c.WorkLocationId)))
            {
                rates.Add(config.GstRatePercent);
                if (config.RateCardType == "Service Charge") service.Add(config.RateType == "Percentage"
                    ? $"Service charge @ {config.Value.ToString("0.####", CultureInfo.InvariantCulture)}%" : "Service charge");
            }
        }
        var org = await OrganizationRepository.GetInvoiceIssuerAsync(db, tx, false);
        var deductionReasons = (await ReadInvoiceDeductionReasonsAsync(db, tx, clientId)).Order(StringComparer.Ordinal).ToList();
        await tx.CommitAsync();
        return new(period.ToString("yyyy-MM", CultureInfo.InvariantCulture), states, components, [..rates], [..service],
            BuildInvoiceIssuer(org, showPayment), deductionReasons, showPayment);
    }

    private static async Task<HashSet<string>> ReadInvoiceDeductionReasonsAsync(MySqlConnection db, MySqlTransaction tx, int clientId)
    {
        var reasons = await db.QueryAsync<string>("""
            SELECT DISTINCT l.MatchValue FROM client_billing_cost_rule_lines l
            JOIN client_billing_cost_rule_headers h ON h.Id=l.HeaderId
            WHERE h.ClientId=@clientId AND l.LineType='Deduction by Reason' AND TRIM(l.MatchValue)<>''
            """, new { clientId }, tx);
        return reasons.Select(BillingReasonKey).ToHashSet(StringComparer.OrdinalIgnoreCase);
    }

    internal static ClientInvoiceIssuer BuildInvoiceIssuer(OrganizationInvoiceIssuer? org, bool showPayment, ClientInvoiceBank? bank = null)
    {
        var gstin = org?.Gstin?.Trim() ?? "";
        var issuer = new ClientInvoiceIssuer(string.IsNullOrWhiteSpace(org?.LegalName) ? org?.Name ?? "" : org.LegalName,
            org?.RegisteredOfficeAddress ?? "", org?.Pan ?? "", gstin, org?.State ?? "",
            gstin.Length >= 2 && gstin[..2].All(char.IsAsciiDigit) ? gstin[..2] : "",
            showPayment ? org?.BankName ?? "" : "", showPayment ? org?.AccountNumber ?? "" : "",
            showPayment ? org?.IfscCode ?? "" : "", showPayment ? org?.BankBranchAddress ?? "" : "",
            showPayment ? org?.BillingEmail ?? "" : "", showPayment ? org?.SecondaryBillingEmail ?? "" : "");
        return showPayment && bank != null ? issuer with
        {
            BankName = bank.BankName, AccountNumber = bank.AccountNumber, Ifsc = bank.Ifsc, BankAddress = bank.BankAddress
        } : issuer;
    }

    private sealed record DesignerSalaryLine(string Code, string Name, string Category, string Method, string Expression);
    private sealed record DesignerComponentMaster(string Id, string Code, string Name, string Category, string Method, string Formula, string ValueText);
    private sealed record DesignerTemplateLine(string ComponentId, string CalculationType, string Formula, string ValueText);

    internal static async Task<List<ClientInvoiceDesignerComponent>> ReadInvoiceDesignerComponentsAsync(MySqlConnection db,
        MySqlTransaction? tx, int clientId)
    {
        // Use the same effective/pending revision baseline as payroll for this month.
        var prior = (await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(db, tx, clientId,
            EmployeeEmploymentRules.Today.ToString("yyyy-MM", CultureInfo.InvariantCulture))).ToDictionary(r => r.TemplateId, r => r.Previous);
        var templates = (await db.QueryAsync<(long Id, int ClientId, string ClientRef, bool Active)>(
            "SELECT Id,ClientId,ClientRef,Active FROM salarystructures", transaction: tx))
            .Where(t => prior.GetValueOrDefault(t.Id)?.Active ?? t.Active)
            .Select(t => (t.Id, Owner: SelectedClientOwnershipStore.ResolveSalaryStructureOwner(t.ClientId, t.ClientRef, clientId))).ToList();
        var ids = templates.Where(t => t.Owner == clientId).Select(t => t.Id).ToHashSet();
        var shared = templates.Where(t => t.Owner == 0).Select(t => t.Id).ToHashSet();
        if (shared.Count > 0)
        {
            // Global templates only belong in this client's designer when an employee actually uses them.
            foreach (var reference in await ReadAssignedInvoiceTemplatesAsync(db, tx, clientId))
                if (long.TryParse(reference?.Split(':', 2)[0], out var id) && shared.Contains(id)) ids.Add(id);
        }
        if (ids.Count == 0) return [];
        var liveIds = ids.Where(id => !prior.ContainsKey(id)).ToArray();
        var members = liveIds.Length == 0 ? new List<DesignerTemplateLine>() :
            (await db.QueryAsync<DesignerTemplateLine>("""
                SELECT ComponentId,CalculationType,Formula,ValueText FROM salarystructurelines
                WHERE StructureId IN @liveIds ORDER BY StructureId,SortOrder,Id
                """, new { liveIds }, tx)).AsList();
        foreach (var version in prior.Where(pair => ids.Contains(pair.Key)).Select(pair => pair.Value))
            members.AddRange(version.Lines.Select(l => new DesignerTemplateLine(l.ComponentId, l.CalculationType, l.Formula, l.Value)));
        if (members.Count == 0) return [];
        var master = (await db.QueryAsync<DesignerComponentMaster>("""
            WITH cm AS (
                SELECT CAST(Id AS CHAR) Id,Code,Name,Category,CalculationType,Formula,ValueText FROM salarycomponents WHERE Active=TRUE
                UNION ALL
                SELECT c.Id,c.Code,c.Name,c.Category,c.CalculationType,c.Formula,c.ValueText
                FROM (SELECT SetupJson FROM payrollsetups WHERE NOT EXISTS(SELECT 1 FROM salarycomponents) ORDER BY Id LIMIT 1) p
                JOIN JSON_TABLE(p.SetupJson,'$.salaryComponents[*]' COLUMNS (
                    Id VARCHAR(80) PATH '$.id',Code VARCHAR(80) PATH '$.code',Name VARCHAR(160) PATH '$.name',
                    Category VARCHAR(60) PATH '$.category',CalculationType VARCHAR(80) PATH '$.calculationType',
                    Formula TEXT PATH '$.formula',ValueText TEXT PATH '$.value',Active BOOLEAN PATH '$.active'
                )) c ON COALESCE(c.Active,TRUE)
            )
            SELECT Id,TRIM(Code) Code,COALESCE(NULLIF(TRIM(Name),''),Code) Name,COALESCE(Category,'') Category,
                   COALESCE(CalculationType,'') Method,COALESCE(Formula,'') Formula,COALESCE(ValueText,'') ValueText
            FROM cm WHERE Id IN @memberIds AND TRIM(Code)<>'' AND COALESCE(Category,'')<>'Summary'
            """, new { memberIds = members.Select(l => l.ComponentId).Distinct().ToArray() }, tx)).ToDictionary(c => c.Id, StringComparer.Ordinal);
        static string FirstText(params string[] fields) => fields.FirstOrDefault(s => !string.IsNullOrWhiteSpace(s))?.Trim() ?? "";
        var lines = members.Where(l => master.ContainsKey(l.ComponentId)).Select(l =>
        {
            var c = master[l.ComponentId];
            return new DesignerSalaryLine(c.Code, c.Name, c.Category, FirstText(l.CalculationType, c.Method),
                FirstText(l.Formula, l.ValueText, c.Formula, c.ValueText));
        });
        return lines.GroupBy(l => l.Code, StringComparer.OrdinalIgnoreCase).Select(g =>
        {
            var line = g.First();
            var rates = g.Select(DesignerRatePercent).Distinct().ToArray();
            return new ClientInvoiceDesignerComponent(line.Code, line.Name, line.Category, rates.Length == 1 ? rates[0] : null);
        }).OrderBy(l => l.Name, StringComparer.OrdinalIgnoreCase).ThenBy(l => l.Code, StringComparer.OrdinalIgnoreCase).ToList();
    }

    private static async Task<IEnumerable<string>> ReadAssignedInvoiceTemplatesAsync(MySqlConnection db, MySqlTransaction? tx, int clientId)
    {
        var tables = (await db.QueryAsync<string>("""
            SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE()
            AND table_name IN ('employee_salary_template_policies','employee_it0008_basic_pay',
                               'employee_infotype_records','employee_payroll_location_assignments')
            """, transaction: tx)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        string joins = "", effective = "e.SalaryStructureId", policy = "NULL";
        if (tables.Contains("employee_it0008_basic_pay"))
        {
            joins += """
                 LEFT JOIN employee_it0008_basic_pay b ON b.Id=(
                     SELECT x.Id FROM employee_it0008_basic_pay x WHERE x.EmployeeId=e.Id AND x.ClientId=e.ClientId
                     AND x.EffectiveFrom<=@today AND (x.EffectiveTo IS NULL OR x.EffectiveTo>=@today)
                     ORDER BY x.EffectiveFrom DESC,x.Id DESC LIMIT 1)
                """;
            effective = "COALESCE(b.SalaryStructureId,e.SalaryStructureId)";
        }
        if (tables.Contains("employee_salary_template_policies"))
        {
            joins += " LEFT JOIN employee_salary_template_policies p ON p.EmployeeId=e.Id AND p.ClientId=e.ClientId";
            policy = "p.SalaryStructureId";
            effective = $"COALESCE({policy},{effective})";
        }
        if (tables.Contains("employee_infotype_records"))
        {
            joins += " LEFT JOIN employee_infotype_records r ON r.EmployeeId=e.Id AND r.ClientId=e.ClientId AND r.InfotypeCode='0008' AND r.ActionType='Recurring Salary Input' AND r.Status='Active'";
            effective = $"COALESCE(IF(NULLIF(r.DataJson->>'$.RecurringInputs.PolicyAtAssignment','null') <=> {policy},NULLIF(r.DataJson->>'$.RecurringInputs.TemplateId','null'),NULL),{effective})";
        }
        var sql = $"SELECT DISTINCT {effective} FROM employees e{joins} WHERE e.ClientId=@clientId AND e.IsActive=TRUE";
        if (tables.Contains("employee_payroll_location_assignments"))
            sql += """

                UNION SELECT a.salary_structure_id FROM employee_payroll_location_assignments a
                JOIN employees e ON e.Id=a.employee_id AND e.ClientId=a.client_id AND e.IsActive=TRUE
                WHERE a.client_id=@clientId AND a.status='Active' AND a.configuration_effective_from<=@today
                """;
        return await db.QueryAsync<string>(sql, new { clientId, today = EmployeeEmploymentRules.Today }, tx);
    }

    private static decimal? DesignerRatePercent(DesignerSalaryLine line)
    {
        var percentage = line.Method.Equals("Percentage of Component", StringComparison.OrdinalIgnoreCase)
            || line.Method.Equals("Percentage of CTC", StringComparison.OrdinalIgnoreCase);
        if (!percentage && !line.Method.Equals("Formula", StringComparison.OrdinalIgnoreCase)) return null;
        if (percentage && decimal.TryParse(line.Expression.Trim().TrimEnd('%').Trim(), NumberStyles.AllowDecimalPoint,
                CultureInfo.InvariantCulture, out var rate)) return rate;
        return line.Expression.Length > PayrollFormulaEvaluator.MaximumExpressionLength ? null
            : PayRunRepository.ReadGlobalPfFormula(line.Expression)?.Rate;
    }

    private static async Task<(List<BillingConfigRow>, ClientBillingModule?, List<AdvancedBillingRuleRow>)> ReadBillingRulesAsync(
        MySqlConnection db, MySqlTransaction transaction, int clientId, DateTime periodDate, bool final)
    {
        var configs = (await db.QueryAsync<BillingConfigRow>(@"
SELECT Id, ClientId, WorkLocationId, RateCardType, RateType, Value, TaxInclusive, GstRatePercent, EffectiveFrom, EffectiveTo
FROM client_billing_configurations
WHERE ClientId=@ClientId
  AND IsActive=TRUE
  AND EffectiveFrom<=@PeriodDate
  AND (EffectiveTo IS NULL OR EffectiveTo>=@PeriodDate)
ORDER BY CASE WHEN WorkLocationId IS NULL THEN 1 ELSE 0 END, RateCardType, Id;", new { ClientId = clientId, PeriodDate = periodDate }, transaction)).ToList();
        var module = await db.QuerySingleOrDefaultAsync<ClientBillingModule>("SELECT IsEnabled, AdvancedCostingEnabled FROM client_billing_settings WHERE Id=1", transaction: transaction);
        var advancedRules = module?.AdvancedCostingEnabled == true ? (await db.QueryAsync<AdvancedBillingRuleRow>(@"
SELECT h.Id HeaderId,h.ClientId,h.WorkLocationId,h.RuleName,h.GstRatePercent,l.Id LineId,l.LineType,l.MatchValue,l.BillingTreatment,l.BaseType,l.RateType,l.RateValue,l.TaxApplicable,l.CommissionApplicable,l.DisplayGroup,l.SortOrder,h.InvoiceItemsJson
FROM client_billing_cost_rule_headers h
LEFT JOIN client_billing_cost_rule_lines l ON l.HeaderId=h.Id AND l.IsActive=TRUE
WHERE h.ClientId=@ClientId
  AND h.IsActive=TRUE
  AND (l.Id IS NOT NULL OR (@Final AND h.InvoiceItemsJson IS NOT NULL))
  AND h.EffectiveFrom<=@PeriodDate
  AND (h.EffectiveTo IS NULL OR h.EffectiveTo>=@PeriodDate)
ORDER BY CASE WHEN h.WorkLocationId IS NULL THEN 1 ELSE 0 END,h.Id,l.SortOrder,l.Id", new { ClientId = clientId, PeriodDate = periodDate, Final = final }, transaction)).ToList() : [];
        return (configs, module, advancedRules);
    }
}
