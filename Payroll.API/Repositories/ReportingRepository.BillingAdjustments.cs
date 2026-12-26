using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    public sealed record AdjustmentLine(string Reason, string Direction, decimal Amount, bool Gst, bool ServiceCharge);
    public sealed record AdjustmentRates(decimal? GstRate, decimal? ServiceRate);
    public sealed record AdjustmentSheet(int ClientId, string Month, int? RegionId, int Revision,
        AdjustmentRates Rates, List<AdjustmentLine> Lines, int UpdatedBy = 0, DateTime? UpdatedUtc = null,
        AdjustmentRates? PreviousRates = null);

    internal static string AdjustmentKey(int clientId, string month, int? regionId) =>
        $"billing-adjustments:{clientId}:{month}:{regionId ?? 0}";

    // Only the entire invoice scope can carry a one-off amount. Never multiply by sites or headcount.
    internal static IEnumerable<int?> AdjustmentScopes(Dictionary<int, ClientInvoiceTemplate> regions,
        bool regional, int? regionId, int? locationId)
    {
        if (!regional) return locationId.HasValue || regionId.HasValue ? [] : [null];
        return regions.Where(pair => (!regionId.HasValue || pair.Key == regionId) &&
            (!locationId.HasValue || (pair.Key == locationId && RegionLocations(pair.Key, pair.Value).Count == 1)))
            .Select(pair => (int?)pair.Key);
    }

    internal static void ApplyBillingAdjustments(ReportResult report, InvoiceLedger? ledger, AdjustmentSheet sheet, string? region)
    {
        if (ledger == null && !report.Columns.Contains("Billing Adjustment"))
            report.Columns.Insert(report.Columns.IndexOf("Service Charge"), "Billing Adjustment");
        foreach (var line in sheet.Lines)
        {
            var amount = line.Direction == "Deduction" ? -line.Amount : line.Amount;
            var fee = line.ServiceCharge ? decimal.Round(amount * sheet.Rates.ServiceRate!.Value / 100m, 2) : 0;
            var tax = line.Gst ? decimal.Round((amount + fee) * sheet.Rates.GstRate!.Value / 100m, 2) : 0;
            if (ledger != null)
            {
                ledger.AddAdjustment(line.Reason, amount, fee, tax, sheet.Rates);
                continue;
            }
            var row = new Dictionary<string, object?>
            {
                ["Employee Name"] = $"Billing adjustment · {line.Reason}",
                ["Billing Adjustment"] = amount, ["Service Charge"] = fee, ["GST"] = tax,
                ["Invoice"] = amount + fee + tax
            };
            if (region != null) row["Billing Region"] = region;
            report.Rows.Add(row);
        }
    }

    internal static AdjustmentRates AdjustmentRuleRates(int? regionId, IEnumerable<int> locations, List<AdvancedBillingRuleRow> rules)
    {
        // Resolve site, region and fallback in the same order as the final report.
        var rates = locations.Select(site =>
        {
            int Priority(int? id) => id == site ? 0 : id.HasValue && id == regionId ? 1 : id is null ? 2 : 3;
            var header = rules.Where(r => Priority(r.WorkLocationId) < 3).MinBy(r => Priority(r.WorkLocationId));
            if (header is null) return new AdjustmentRates(null, null);
            var fees = rules.Where(r => r.HeaderId == header.HeaderId && r.LineType == "Commission").ToList();
            return new AdjustmentRates(header.GstRatePercent,
                fees.Count == 1 && fees[0].RateType == "Percent" ? fees[0].RateValue : null);
        }).Distinct().ToList();
        return new(rates.Select(r => r.GstRate).Distinct().Count() == 1 ? rates[0].GstRate : null,
            rates.Select(r => r.ServiceRate).Distinct().Count() == 1 ? rates[0].ServiceRate : null);
    }

    internal static List<AdjustmentLine> ValidateAdjustmentLines(List<AdjustmentLine>? lines, AdjustmentRates rates)
    {
        if (lines is null || lines.Count > 50) throw new ArgumentException("Enter up to 50 adjustments.");
        var reasons = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var result = new List<AdjustmentLine>();
        foreach (var line in lines)
        {
            if (line == null || string.IsNullOrWhiteSpace(line.Reason) || line.Reason.Length > 100 || line.Reason.Any(char.IsControl))
                throw new ArgumentException("Enter a reason of up to 100 characters for every adjustment.");
            var reason = string.Join(" ", line.Reason.Split(' ', StringSplitOptions.RemoveEmptyEntries));
            if (!reasons.Add(reason)) throw new ArgumentException("Use a distinct reason for each adjustment in this month and region.");
            if (line.Direction is not ("Addition" or "Deduction") || line.Amount is <= 0 or > 999999999.99m || decimal.Round(line.Amount, 2) != line.Amount)
                throw new ArgumentException("Select Addition or Deduction and enter a positive amount with up to two decimals.");
            if (line.Gst && rates.GstRate is not (>= 0 and <= 100) || line.ServiceCharge && rates.ServiceRate is not (>= 0 and <= 100))
                throw new ArgumentException("The selected charges need a common percentage across this billing scope.");
            result.Add(line with { Reason = reason });
        }
        return result;
    }

    static async Task<List<AdjustmentSheet>> ReadAdjustments(MySqlConnection db, MySqlTransaction tx, int clientId, string month, IEnumerable<int?> regionIds)
    {
        var ids = regionIds.Distinct().ToArray();
        if (ids.Length == 0) return [];
        var keys = ids.Select(id => AdjustmentKey(clientId, month, id)).ToArray();
        var stored = await db.QueryAsync<(string Code, string Json)>("""
            SELECT ModuleCode, CAST(SettingsJson AS CHAR) FROM modulesettings
            WHERE client_id=@clientId AND IsEnabled=1 AND ModuleCode IN @keys
            """, new { clientId, keys }, tx);
        return stored.Select(row =>
        {
            var sheet = JsonSerializer.Deserialize<AdjustmentSheet>(row.Json, InvoiceJson);
            if (sheet == null || sheet.ClientId != clientId || sheet.Month != month || !ids.Contains(sheet.RegionId)
                || row.Code != AdjustmentKey(clientId, month, sheet.RegionId) || sheet.Rates == null)
                throw new InvalidOperationException("Review the saved adjustment scope before billing.");
            return sheet with { Lines = ValidateAdjustmentLines(sheet.Lines, sheet.Rates) };
        }).ToList();
    }

    public async Task<AdjustmentSheet> BillingAdjustmentsAsync(int clientId, string month, int? regionId, int userId, AdjustmentSheet? change = null)
    {
        month = InvoiceMonth(month);
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        // Issuance and template changes take this same lock.
        if (change != null) await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
        var client = await ReadInvoiceClient(db, tx, clientId) ?? throw new KeyNotFoundException("Select an active client.");
        var regions = ReadRegionTemplates(client);
        if (UsesRegionBilling(client, regions.Count) != regionId.HasValue || regionId is int id && !regions.ContainsKey(id))
            throw new ArgumentException("Select a configured billing region for this client.");
        var template = regionId is int key ? regions[key] : ResolveInvoiceTemplate(client, clientId);
        var (_, module, rules) = await ReadBillingRulesAsync(db, tx, clientId,
            DateTime.ParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture), true);
        if (module?.IsEnabled != true) throw new InvalidOperationException("Enable client billing first.");
        var sites = regionId is int region ? RegionLocations(region, template)
            : rules.Where(r => r.WorkLocationId.HasValue).Select(r => r.WorkLocationId!.Value).Append(0).Distinct().ToList();
        var rates = AdjustmentRuleRates(regionId, sites, rules);
        var previous = (await ReadAdjustments(db, tx, clientId, month, [regionId])).SingleOrDefault();
        var sheet = new AdjustmentSheet(clientId, month, regionId, previous?.Revision ?? 0, rates, previous?.Lines ?? []);
        if (change == null && previous != null && previous.Lines.Count > 0 && previous.Rates != rates)
            sheet = sheet with { PreviousRates = previous.Rates };
        if (change != null)
        {
            await CheckInvoiceCoverage(db, tx, clientId, month, regionId, template);
            if (change.ClientId != clientId || change.Month != month || change.RegionId != regionId ||
                change.Revision != sheet.Revision || change.Rates != rates)
                throw new InvalidOperationException("Billing settings changed. Reopen the adjustments and review the latest values.");
            sheet = sheet with { Revision = sheet.Revision + 1, Lines = ValidateAdjustmentLines(change.Lines, rates),
                UpdatedBy = userId, UpdatedUtc = DateTime.UtcNow };
            var args = new { clientId, code = AdjustmentKey(clientId, month, regionId), json = JsonSerializer.Serialize(sheet, InvoiceJson) };
            var changed = await db.ExecuteAsync(previous is null
                ? "INSERT INTO modulesettings(client_id,ModuleCode,IsEnabled,SettingsJson) VALUES(@clientId,@code,1,CAST(@json AS JSON))"
                : "UPDATE modulesettings SET SettingsJson=CAST(@json AS JSON) WHERE client_id=@clientId AND ModuleCode=@code AND IsEnabled=1",
                args, tx);
            if (changed != 1) throw new InvalidOperationException("Reload the month before saving billing adjustments.");
        }
        await tx.CommitAsync();
        return sheet;
    }
}
