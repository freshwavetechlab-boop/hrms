using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    private static List<MonthlySplitInput> SavedMonthlySplit(string? details)
    {
        if (string.IsNullOrWhiteSpace(details)) return [];
        using var document = JsonDocument.Parse(details);
        if (document.RootElement.ValueKind != JsonValueKind.Array) return [];
        foreach (var line in document.RootElement.EnumerateArray())
        {
            if (line.ValueKind != JsonValueKind.Object || !line.TryGetProperty("monthlySplit", out var split)) continue;
            // Processed payroll stores a list of site results. Earlier snapshots wrap the inputs in Rows.
            if (split.ValueKind == JsonValueKind.Array) return split.Deserialize<List<MonthlySplitInput>>(InvoiceJson) ?? [];
            if (split.ValueKind == JsonValueKind.Object) return split.Deserialize<MonthlyLocationSplit>(InvoiceJson)?.Rows ?? [];
        }
        return [];
    }

    internal static IReadOnlyList<BillingEmployeeRow> AllocateRegionalPayroll(BillingEmployeeRow employee, string? details,
        IReadOnlyDictionary<int, string> siteNames)
    {
        var split = SavedMonthlySplit(details);
        var attendanceSites = split.Where(row => row.PayableDays > 0).Select(row => row.WorkLocationId);
        var relevantSites = employee.SplitSiteIds.Concat(attendanceSites).Where(id => id > 0).Distinct().ToArray();
        if (relevantSites.Length < 2)
        {
            if (relevantSites.Length == 0) return [employee];
            var site = relevantSites[0];
            return [employee with { WorkLocationId = site, WorkLocationName = siteNames.GetValueOrDefault(site) ?? $"#{site}", SplitSiteIds = [] }];
        }
        BillingEmployeeRow Unallocated(string message) => employee with
        {
            WorkLocationId = 0,
            WorkLocationName = string.Join(", ", relevantSites.Select(id => siteNames.GetValueOrDefault(id) ?? $"#{id}")),
            SplitSiteIds = relevantSites,
            BillingIssue = $"{employee.EmployeeCode}: {message}"
        };
        if (string.IsNullOrWhiteSpace(details)) return [Unallocated("saved payroll amounts by work location are unavailable.")];
        IReadOnlyList<PayrollLocationPayslipProjection.Part> parts;
        try
        {
            parts = PayrollLocationPayslipProjection.BuildForRegionalBilling(new PayRunEmployee
            {
                DetailsJson = details, GrossPay = employee.GrossPay, OneTimeEarnings = employee.OneTimeEarnings,
                StatutoryDeductions = employee.StatutoryDeductions, OneTimeDeductions = employee.OneTimeDeductions, NetPay = employee.NetPay
            }, split);
        }
        catch (Exception error) when (error is InvalidOperationException or JsonException)
        {
            return [Unallocated("the saved component amounts or monthly reference location could not be reconciled.")];
        }
        if (!relevantSites.ToHashSet().SetEquals(parts.Select(part => part.WorkLocationId)))
            return [Unallocated("saved payable days exist, but component amounts are missing for one or more work locations.")];
        if (parts.Sum(part => part.PayableDays) != employee.PayableDays)
            return [Unallocated("saved work-location days do not reconcile to the payroll row.")];

        int? referenceSite = null;
        if (employee.ReasonDeductions.Count > 0)
        {
            using var document = JsonDocument.Parse(details);
            var assignments = document.RootElement.EnumerateArray()
                .Where(line => line.TryGetProperty("Id", out var code) && code.GetString() == "LOCATION_REFERENCE" && line.TryGetProperty("referenceAssignmentId", out _))
                .Select(line => line.GetProperty("referenceAssignmentId").GetString()).Distinct().ToList();
            var targets = parts.Where(part => assignments.Count == 1 && part.AssignmentId == assignments[0]).Select(part => part.WorkLocationId).Distinct().ToList();
            if (targets.Count != 1) return [Unallocated("applied recovery requires a saved monthly reference location.")];
            referenceSite = targets[0];
        }

        return parts.GroupBy(part => part.WorkLocationId).Select(group => employee with
        {
            WorkLocationId = group.Key, WorkLocationName = siteNames.GetValueOrDefault(group.Key) ?? $"#{group.Key}", SplitSiteIds = [],
            PresentDays = employee.PresentDays.HasValue ? group.Sum(part => part.PresentDays) : null,
            PayableDays = group.Sum(part => part.PayableDays), TotalDays = group.Max(part => part.PayrollDays),
            GrossPay = group.Sum(part => part.Gross), StatutoryDeductions = group.Sum(part => part.Deductions), NetPay = group.Sum(part => part.Net),
            MonthlyCtc = null, OneTimeEarnings = 0, OneTimeDeductions = 0,
            ReasonDeductions = group.Key == referenceSite ? employee.ReasonDeductions : new Dictionary<string, decimal>(),
            SiteLines = group.SelectMany(part => ReadRegionPartComponents(employee.PayRunEmployeeId, part.DetailsJson)).ToList()
        }).ToList();
    }

    private static List<BillingComponentLine> ReadRegionPartComponents(int payrollRowId, string details)
    {
        using var document = JsonDocument.Parse(details);
        string Read(JsonElement line, string key, string fallback = "") => line.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? fallback : fallback;
        return document.RootElement.EnumerateArray().Select((line, order) => new BillingComponentLine(payrollRowId, Read(line, "Id"),
            Read(line, "Name"), Read(line, "Category"), Read(line, "ComponentRole"), Read(line, "StatutoryType", "None"),
            line.GetProperty("amount").GetDecimal(), order)
        {
            MonthlyAmount = line.TryGetProperty("monthlyAmount", out var monthly) && monthly.TryGetDecimal(out var amount) ? amount : null
        }).ToList();
    }
}
