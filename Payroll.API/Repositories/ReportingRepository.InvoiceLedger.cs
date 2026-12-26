using System.Globalization;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    internal sealed record InvoiceCharge(string Key, string Label, decimal Amount);
    // Preserve the same per-rule rounding as the Final Report; expose its contributions for printing.
    internal sealed class InvoiceParts(string wageCode)
    {
        internal decimal Wages { get; private set; }
        internal Dictionary<string, InvoiceCharge> Charges { get; } = new(StringComparer.OrdinalIgnoreCase);
        internal Dictionary<decimal, decimal> Taxes { get; } = [];
        internal void AddTax(decimal rate, decimal amount) => Taxes[rate] = Taxes.GetValueOrDefault(rate) + amount;
        internal void AddCharge(string label, decimal amount, bool serviceCharge = false) =>
            Add($"{(serviceCharge ? "service" : "rule")}:{label}", label, amount);
        internal void AddReasonDeduction(string reason, decimal amount) => Add($"deduction:{BillingReasonKey(reason)}", reason, amount);
        void Add(string key, string label, decimal amount) =>
            Charges[key] = new(key, label, (Charges.GetValueOrDefault(key)?.Amount ?? 0) + amount);
        internal static string ServiceLabel(AdvancedBillingRuleRow rule) => rule.RateType == "Percent"
            ? $"Service charge @ {rule.RateValue.ToString("0.####", CultureInfo.InvariantCulture)}%" : "Service charge";

        void AddComponent(string code, string name, decimal amount)
        {
            if (code.Equals(wageCode, StringComparison.OrdinalIgnoreCase)) Wages += amount;
            else Add($"component:{code}", string.IsNullOrWhiteSpace(name) ? code : name, amount);
        }

        internal void AddRule(AdvancedBillingRuleRow rule, List<BillingComponentLine> lines, decimal amount)
        {
            if (rule.RateType == "Actual" && rule.BaseType == "Processed Amount")
            {
                var matches = lines.Where(line => rule.LineType switch
                {
                    "Component Category" => string.Equals(line.Category, rule.MatchValue, StringComparison.OrdinalIgnoreCase),
                    "Statutory Type" => string.Equals(line.StatutoryType, rule.MatchValue, StringComparison.OrdinalIgnoreCase),
                    "Payroll Component" => string.Equals(line.ComponentCode, rule.MatchValue, StringComparison.OrdinalIgnoreCase),
                    _ => false
                }).GroupBy(l => (l.ComponentCode, l.Name)).OrderBy(g => g.Key.ComponentCode, StringComparer.Ordinal).ToList();
                if (matches.Count > 0)
                {
                    decimal remaining = amount;
                    for (var i = 0; i < matches.Count; i++)
                    {
                        var component = matches[i];
                        var part = i == matches.Count - 1 ? remaining : decimal.Round(component.Sum(l => l.Amount), 2);
                        AddComponent(component.Key.ComponentCode, component.Key.Name, part);
                        remaining -= part;
                    }
                    return;
                }
            }
            if (rule.RateType == "Actual" && (rule.BaseType == "Basic Pay" || rule.BaseType == ClientBillingServiceCharge.SalaryComponentBase))
            {
                var code = rule.BaseType == "Basic Pay" ? "BASIC" : rule.MatchValue;
                var name = lines.FirstOrDefault(l => l.ComponentCode.Equals(code, StringComparison.OrdinalIgnoreCase))?.Name;
                AddComponent(code, name ?? code, amount);
            }
            else if (amount != 0 || rule.MatchValue.Contains("Bonus", StringComparison.OrdinalIgnoreCase))
                AddCharge(RuleLabel(rule), amount);
        }

        internal void UseCustomFormula(string[] items, List<BillingComponentLine> lines, List<AdvancedBillingRuleRow> rules, decimal serviceCharge)
        {
            Wages = 0;
            foreach (var key in Charges.Keys.Where(key => !key.StartsWith("deduction:", StringComparison.Ordinal)).ToArray())
                Charges.Remove(key);
            if (!items.Contains("gst")) Taxes.Clear();
            if (items.Contains("service-charge"))
            {
                var commissions = rules.Where(r => r.LineType == "Commission").ToList();
                AddCharge(commissions.Count == 1 ? ServiceLabel(commissions[0]) : "Service charge", serviceCharge, serviceCharge: true);
            }
            foreach (var item in items.Where(i => i.StartsWith("component:", StringComparison.Ordinal)))
            {
                var code = item["component:".Length..];
                var name = lines.FirstOrDefault(l => l.ComponentCode.Equals(code, StringComparison.OrdinalIgnoreCase))?.Name;
                AddComponent(code, name ?? code, decimal.Round(ComponentAmount(lines, code), 2));
            }
        }
    }

    internal sealed class InvoiceLedger(string wageCode, List<ClientInvoiceChargeLabel> chargeLabels, bool showEmployeeBreakdown = true)
    {
        sealed record EmployeeBasis(int RowId, string Designation, decimal? Rate);
        sealed class GroupTotal
        {
            internal readonly HashSet<int> Employees = [];
            internal decimal Days;
            internal decimal Wages;
        }
        readonly Dictionary<int, EmployeeBasis> basis = [];
        readonly Dictionary<(string Designation, decimal? Rate), GroupTotal> groups = [];
        readonly HashSet<int> employeeIds = [];
        readonly Dictionary<string, InvoiceCharge> charges = new(StringComparer.OrdinalIgnoreCase);
        readonly Dictionary<decimal, decimal> taxes = [];
        internal SortedSet<int> PayRunIds { get; } = [];
        internal SortedSet<string> Missing { get; } = new(StringComparer.Ordinal);
        internal decimal GrandTotal { get; private set; }
        internal int Manpower => employeeIds.Count;
        internal InvoiceParts NewParts() => new(wageCode);

        internal void AddAdjustment(string reason, decimal amount, decimal fee, decimal tax, AdjustmentRates rates)
        {
            var key = $"adjustment:{reason}";
            charges.Add(key, new(key, $"Adjustment · {reason}", amount));
            if (fee != 0)
            {
                var label = $"Service charge @ {rates.ServiceRate!.Value.ToString("0.####", CultureInfo.InvariantCulture)}%";
                var feeKey = $"service:{label}";
                charges[feeKey] = new(feeKey, label, (charges.GetValueOrDefault(feeKey)?.Amount ?? 0) + fee);
            }
            if (tax != 0)
            {
                var rate = rates.GstRate!.Value;
                taxes[rate] = taxes.GetValueOrDefault(rate) + tax;
            }
            GrandTotal += amount + fee + tax;
        }

        internal async Task LoadAsync(MySqlConnection db, MySqlTransaction tx, int[] ids, int clientId)
        {
            const string sql = """
                SELECT p.Id RowId, COALESCE(NULLIF(a.Designation,''),NULLIF(e.Designation,''),'') Designation,
                       CASE WHEN COUNT(DISTINCT l.MonthlyAmount)=1 THEN MAX(l.MonthlyAmount) END Rate
                FROM payrunemployees p JOIN payruns r ON r.Id=p.PayRunId AND r.ClientId=p.ClientId
                LEFT JOIN employees e ON e.Id=p.EmployeeId AND e.ClientId=p.ClientId
                LEFT JOIN employee_it0001_org_assignment a ON a.Id=(
                   SELECT d.Id FROM employee_it0001_org_assignment d WHERE d.EmployeeId=p.EmployeeId AND d.ClientId=p.ClientId
                   AND d.EffectiveFrom<=LAST_DAY(CONCAT(r.PayPeriod,'-01')) AND (d.EffectiveTo IS NULL OR d.EffectiveTo>=CONCAT(r.PayPeriod,'-01'))
                   AND d.CreatedAt<=COALESCE(r.ProcessingCompletedAt,r.CreatedAt) ORDER BY d.EffectiveFrom DESC,d.Id DESC LIMIT 1)
                LEFT JOIN payrunemployeelines l ON l.PayRunEmployeeId=p.Id AND l.ComponentCode=@WageCode
                WHERE p.ClientId=@ClientId AND p.Id IN @Ids GROUP BY p.Id,a.Designation,e.Designation
                """;
            foreach (var row in await db.QueryAsync<EmployeeBasis>(sql, new { Ids = ids, ClientId = clientId, WageCode = wageCode }, tx))
                basis[row.RowId] = row;
        }

        internal void Add(List<BillingEmployeeRow> employees, InvoiceParts parts, decimal? invoice)
        {
            var primary = employees[0];
            foreach (var row in employees) PayRunIds.Add(row.PayRunId);
            employeeIds.Add(primary.EmployeeId);
            if (invoice is null)
                Missing.Add("An approved payroll row has no applicable billing calculation. Review the effective rule and work location in Final Report.");
            var employeeBasis = basis[primary.PayRunEmployeeId];
            var wageRate = employeeBasis.Rate;
            if (primary.SiteLines is { } locationLines)
            {
                var locationRates = locationLines.Where(line => line.ComponentCode.Equals(wageCode, StringComparison.OrdinalIgnoreCase))
                    .Select(line => line.MonthlyAmount).Distinct().ToList();
                wageRate = locationRates.Count == 1 ? locationRates[0] : null;
            }
            if (showEmployeeBreakdown)
            {
                if (string.IsNullOrWhiteSpace(employeeBasis.Designation)) Missing.Add("Fill missing employee designations in Employee Master.");
                if (parts.Wages != 0 && wageRate is null) Missing.Add($"The approved payroll has no unambiguous monthly rate for {wageCode}.");
            }
            var key = (employeeBasis.Designation, wageRate);
            if (!groups.TryGetValue(key, out var total)) groups[key] = total = new GroupTotal();
            total.Employees.Add(primary.EmployeeId);
            // Match the regular monthly attendance from Final Report. An off-cycle payment alone adds no attendance.
            if (primary.RunType == "Regular") total.Days += primary.PayableDays;
            total.Wages += parts.Wages;
            foreach (var (keyCode, item) in parts.Charges)
                charges[keyCode] = item with { Amount = (charges.GetValueOrDefault(keyCode)?.Amount ?? 0) + item.Amount };
            foreach (var (rate, amount) in parts.Taxes) taxes[rate] = taxes.GetValueOrDefault(rate) + amount;
            if (invoice.HasValue)
            {
                var delta = invoice.Value - (parts.Wages + parts.Charges.Values.Sum(c => c.Amount) + parts.Taxes.Values.Sum());
                // Each printed component can contribute at most half a paisa when rounded independently.
                var roundingLimit = (parts.Charges.Count + parts.Taxes.Count + 2) * 0.005m;
                if (Math.Abs(delta) > roundingLimit)
                    Missing.Add($"Review the billing calculation for {primary.EmployeeCode}. Its invoice amount does not reconcile with the printed items.");
                else if (delta != 0)
                    charges["rounding"] = new("rounding", "Component rounding", (charges.GetValueOrDefault("rounding")?.Amount ?? 0) + delta);
                GrandTotal += invoice.Value;
            }
        }

        internal List<ClientInvoiceGroup> Groups() => groups.OrderBy(g => g.Key.Designation, StringComparer.Ordinal).ThenBy(g => g.Key.Rate)
            .Select(g => new ClientInvoiceGroup(g.Key.Designation, g.Key.Rate, g.Value.Employees.Count, g.Value.Days, g.Value.Wages)).ToList();
        internal List<ClientInvoiceAmount> Charges(bool restrictChargeLines = false) =>
            FormatCharges(new(charges, StringComparer.OrdinalIgnoreCase), chargeLabels, restrictChargeLines);

        internal ClientInvoiceLayoutAmounts LayoutAmounts(ClientInvoiceLayout layout, decimal wages, decimal subtotal,
            bool restrictChargeLines, string? words) =>
            FormatLayoutAmounts(layout, wages, subtotal, restrictChargeLines, words, charges, chargeLabels);

        internal static ClientInvoiceLayoutAmounts FormatLayoutAmounts(ClientInvoiceLayout layout, decimal wages, decimal subtotal,
            bool restrictChargeLines, string? words, Dictionary<string, InvoiceCharge> charges, List<ClientInvoiceChargeLabel> chargeLabels)
        {
            var rest = new Dictionary<string, InvoiceCharge>(charges, StringComparer.OrdinalIgnoreCase);
            var service = rest.Values.Where(c => c.Key.StartsWith("service:", StringComparison.Ordinal))
                .OrderBy(c => c.Label, StringComparer.Ordinal).ToList();
            foreach (var charge in service) rest.Remove(charge.Key);
            var taken = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            decimal Take(IEnumerable<string> sources)
            {
                decimal amount = 0;
                foreach (var source in sources)
                {
                    taken.Add(source);
                    if (rest.Remove(source, out var charge)) amount += charge.Amount;
                }
                return amount;
            }
            if (!layout.ShowEmployeeBreakdown) wages += Take(layout.WageSources);
            var lines = new List<ClientInvoiceAmount>();
            foreach (var line in layout.Lines)
            {
                var amount = Take(line.Sources);
                if (amount != 0 || line.ShowWhenZero) lines.Add(new(line.Label, amount));
            }
            lines.AddRange(FormatCharges(rest, chargeLabels, restrictChargeLines, taken));
            return new(wages, lines, subtotal - service.Sum(c => c.Amount),
                service.Select(c => new ClientInvoiceAmount(c.Label, c.Amount)).ToList(), words);
        }

        private static List<ClientInvoiceAmount> FormatCharges(Dictionary<string, InvoiceCharge> rest,
            List<ClientInvoiceChargeLabel> chargeLabels, bool restrictChargeLines, HashSet<string>? taken = null)
        {
            var entries = new List<InvoiceCharge>();
            foreach (var mapping in chargeLabels)
            {
                var key = $"component:{mapping.ComponentCode}";
                if (taken?.Contains(key) == true) continue;
                rest.Remove(key, out var actual);
                var amount = actual?.Amount ?? 0;
                if (amount != 0 || mapping.ShowWhenZero) entries.Add(new(key, mapping.Label, amount));
            }
            if (restrictChargeLines)
            {
                foreach (var adjustment in rest.Values.Where(c => c.Key.StartsWith("adjustment:", StringComparison.Ordinal)).ToList())
                {
                    entries.Add(adjustment);
                    rest.Remove(adjustment.Key);
                }
                var other = rest.Values.Where(c => !c.Key.StartsWith("service:", StringComparison.Ordinal)).Sum(c => c.Amount);
                if (other != 0) entries.Add(new("other", "Other billable amounts", other));
                entries.AddRange(rest.Values.Where(c => c.Key.StartsWith("service:", StringComparison.Ordinal))
                    .OrderBy(c => c.Label, StringComparer.Ordinal));
                return entries.Select(c => new ClientInvoiceAmount(c.Label, c.Amount)).ToList();
            }
            entries.AddRange(rest.Values.Where(c => c.Amount != 0)
                .OrderBy(c => c.Label.StartsWith("Service charge", StringComparison.OrdinalIgnoreCase))
                .ThenBy(c => c.Label, StringComparer.Ordinal).ThenBy(c => c.Key, StringComparer.Ordinal));
            var duplicates = entries.GroupBy(c => c.Label, StringComparer.OrdinalIgnoreCase).Where(g => g.Count() > 1)
                .Select(g => g.Key).ToHashSet(StringComparer.OrdinalIgnoreCase);
            return entries.Select(c => new ClientInvoiceAmount(duplicates.Contains(c.Label)
                ? $"{c.Label} ({c.Key[(c.Key.IndexOf(':') + 1)..]})" : c.Label, c.Amount)).ToList();
        }
        internal List<(string Label, decimal Rate, decimal Amount)> Taxes(string mode)
        {
            var rows = new List<(string, decimal, decimal)>();
            foreach (var (rate, amount) in taxes.OrderBy(t => t.Key))
            {
                if (mode == "CGST_SGST")
                {
                    var halfRate = (rate / 2).ToString("0.####", CultureInfo.InvariantCulture);
                    var half = decimal.Round(amount / 2, 2, MidpointRounding.AwayFromZero);
                    rows.Add(($"CGST @ {halfRate}%", rate / 2, half));
                    rows.Add(($"SGST @ {halfRate}%", rate / 2, amount - half));
                }
                else rows.Add(($"{(mode == "IGST" ? "IGST" : "GST")} @ {rate.ToString("0.####", CultureInfo.InvariantCulture)}%", rate, amount));
            }
            return rows;
        }
    }
}
