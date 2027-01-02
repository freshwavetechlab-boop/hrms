using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    private static Dictionary<int, ClientInvoiceTemplate> ReadRegionTemplates(InvoiceClient client)
    {
        if (client.TemplateJson is null) return [];
        using var document = JsonDocument.Parse(client.TemplateJson);
        if (!document.RootElement.TryGetProperty("regionTemplates", out var regions) || regions.ValueKind != JsonValueKind.Object) return [];
        return regions.EnumerateObject().ToDictionary(r => int.Parse(r.Name, CultureInfo.InvariantCulture),
            r => r.Value.Deserialize<ClientInvoiceTemplate>(InvoiceJson) ?? throw new InvalidOperationException("A saved regional invoice template is unavailable."));
    }

    private static async Task<IEnumerable<BillingReportLocation>> ReadBillingLocations(MySqlConnection db, MySqlTransaction? tx, int clientId)
    {
        var rows = await db.QueryAsync<(int Id, string Name, bool Active, string State)>(
            "SELECT Id,Name,IsActive,TRIM(COALESCE(State,'')) FROM worklocations WHERE ClientId=@clientId ORDER BY Name,Id", new { clientId }, tx);
        return rows.Select(r => new BillingReportLocation(r.Id, r.Name, r.Active) { State = r.State });
    }

    public async Task<BillingReportScopes> GetBillingReportScopesAsync(int clientId)
    {
        await using var db = Connection();
        var client = await ReadInvoiceClient(db, null, clientId) ?? throw new KeyNotFoundException("Select an active client.");
        var locations = (await ReadBillingLocations(db, null, clientId)).AsList();
        var regions = ReadRegionTemplates(client).Select(pair => new BillingInvoiceRegion(pair.Key,
            pair.Value.RegionName ?? locations.FirstOrDefault(location => location.Id == pair.Key)?.Name ?? $"Region {pair.Key}",
            RegionLocations(pair.Key, pair.Value))).OrderBy(region => region.Name, StringComparer.OrdinalIgnoreCase).ToList();
        return new(regions.Count > 0, locations, regions);
    }

    private static List<int> RegionLocations(int regionId, ClientInvoiceTemplate template) =>
        [.. (template.RegionLocationIds ?? []).Append(regionId).Distinct().Order()];

    private static async Task<ClientInvoiceTemplate> ResolveRegionalTemplate(MySqlConnection db, MySqlTransaction? tx,
        InvoiceClient client, int clientId, int regionId)
    {
        var location = (await ReadBillingLocations(db, tx, clientId)).FirstOrDefault(item => item.Id == regionId)
            ?? throw new KeyNotFoundException("Choose a work location that belongs to this client.");
        var template = ReadRegionTemplates(client).GetValueOrDefault(regionId);
        return (template ?? new ClientInvoiceTemplate
        {
            BillToName = client.Name,
            Layout = new("Regional tax invoice", false, "Services", [], [], "Total", "Taxable Value", "Invoice Amount", true, true, "")
        }) with { ClientId = clientId, RegionName = template?.RegionName ?? location.Name, RegionLocationIds = RegionLocations(regionId, template ?? new()) };
    }

    private static async Task CheckRegionalMembership(MySqlConnection db, MySqlTransaction tx, InvoiceClient client,
        int clientId, int regionId, ClientInvoiceTemplate template)
    {
        var sites = RegionLocations(regionId, template);
        var allowed = (await ReadBillingLocations(db, tx, clientId)).Select(location => location.Id).ToHashSet();
        if (sites.Count > 200 || sites.Any(id => !allowed.Contains(id)))
            throw new ArgumentException("Choose only work locations belonging to this client.");
        var otherRegions = ReadRegionTemplates(client).Where(pair => pair.Key != regionId).ToList();
        if (otherRegions.Any(pair => RegionLocations(pair.Key, pair.Value).Intersect(sites).Any()))
            throw new ArgumentException("A work location can belong to only one billing region. Remove the existing assignment first.");
        if (otherRegions.Any(pair => string.Equals(pair.Value.RegionName, template.RegionName, StringComparison.OrdinalIgnoreCase)))
            throw new ArgumentException("Enter a distinct name for each billing region.");
    }

    // The caller holds the client lock. Compare the original issued membership, even after a region is reconfigured.
    private static async Task CheckInvoiceCoverage(MySqlConnection db, MySqlTransaction tx, int clientId, string month,
        int? regionId, ClientInvoiceTemplate template)
    {
        var existing = await db.QueryAsync<(int? WorkLocationId, string? SnapshotJson)>("""
            SELECT WorkLocationId,SnapshotJson FROM client_billing_invoices
            WHERE ClientId=@clientId AND (PayrollMonth=@month OR (PayrollMonth IS NULL AND PayRunId IS NULL
              AND PeriodFrom=CAST(CONCAT(@month,'-01') AS DATE) AND PeriodTo=LAST_DAY(CONCAT(@month,'-01'))))
            AND Status IN ('Issued','Sent','Approved','Posted','Partially paid','Paid')
            """, new { clientId, month }, tx);
        var selected = regionId.HasValue ? RegionLocations(regionId.Value, template).ToHashSet() : [];
        foreach (var row in existing)
        {
            if (!regionId.HasValue || !row.WorkLocationId.HasValue)
                throw new InvalidOperationException("An existing invoice already covers all or part of this client and month.");
            var issued = row.SnapshotJson == null ? null : JsonSerializer.Deserialize<ClientInvoiceDocument>(row.SnapshotJson, InvoiceJson);
            var sites = RegionLocations(row.WorkLocationId.Value, issued?.Template ?? new());
            if (selected.Overlaps(sites)) throw new InvalidOperationException("A selected work location is already covered by an issued invoice for this month.");
        }
    }
}
