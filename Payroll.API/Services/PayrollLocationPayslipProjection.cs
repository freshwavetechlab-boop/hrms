using System.Text.Json;
using System.Text.Json.Nodes;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

internal static class PayrollLocationPayslipProjection
{
    internal sealed record Part(string Key, string AssignmentId, int WorkLocationId, int PayrollDays,
        decimal PresentDays, decimal PayableDays, decimal Gross, decimal Deductions, decimal Net, string DetailsJson);
    internal sealed class MonthlyReferenceRequired(List<PayrollLocationComponentPart> parts, bool missing)
        : InvalidOperationException("Review the monthly reference location before allocating monthly-only amounts to separate slips.")
    {
        internal int[] LocationIds { get; } = parts.Select(p => p.WorkLocationId).Distinct().ToArray();
        // A site must identify exactly one saved part, and its assignment must point back to that part alone.
        internal IReadOnlyDictionary<int, string> Options { get; } = parts
            .Where(p => missing && p.WorkLocationId > 0 && !string.IsNullOrWhiteSpace(p.AssignmentId)
                && parts.Count(other => other.WorkLocationId == p.WorkLocationId) == 1
                && parts.Count(other => other.AssignmentId == p.AssignmentId) == 1)
            .ToDictionary(p => p.WorkLocationId, p => p.AssignmentId);
    }

    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web) { PropertyNameCaseInsensitive = true };

    // Presentation from a saved result. Never rerun salary using current Master,
    // distribute a net difference, or prorate an already-earned location amount.
    internal static IReadOnlyList<Part> Build(PayRunEmployee employee, string? referenceAssignmentId) =>
        Project(employee, referenceAssignmentId, employee.DetailsJson);

    internal static IReadOnlyList<Part> BuildForRegionalBilling(PayRunEmployee employee, List<MonthlySplitInput> split) =>
        Project(employee, null, employee.DetailsJson, split);

    private static IReadOnlyList<Part> Project(PayRunEmployee employee, string? referenceAssignmentId, string details,
        List<MonthlySplitInput>? billingSplit = null)
    {
        var lines = JsonNode.Parse(details) as JsonArray ?? throw new InvalidOperationException("Saved payroll component details are unavailable.");
        var native = lines.OfType<JsonObject>().SelectMany(line => ReadParts(line)).ToList();
        if (native.Count == 0) return [];
        var groups = native.GroupBy(part => part.PartKey, StringComparer.Ordinal).ToList();
        if (groups.Any(group => group.Select(p => new { p.AssignmentId, p.WorkLocationId, p.PayrollDays, p.PresentDays, p.PayableDays }).Distinct().Count() != 1))
            throw new InvalidOperationException("Saved location details disagree about attendance or assignment. Review the saved payroll.");
        var parts = groups.Select(group => group.First()).ToList();
        var projected = parts.ToDictionary(part => part.PartKey, _ => new JsonArray(), StringComparer.Ordinal);
        // Managed runs can have a reference on the saved calculation without an imported allocation row.
        var references = lines.OfType<JsonObject>()
            .Where(line => Category(line) == "Summary" && line["Id"]?.ToString() == "LOCATION_REFERENCE")
            .Select(line => line["referenceAssignmentId"]?.ToString()).Append(referenceAssignmentId)
            .Where(id => !string.IsNullOrWhiteSpace(id)).Distinct(StringComparer.Ordinal).ToArray();
        var targets = parts.Count == 1 ? parts : parts.Where(p => references.Length == 1 && p.AssignmentId == references[0]).ToList();
        // A saved monthly reference wins. Only native day splits without one need billing allocation.
        var weights = references.Length == 0 && billingSplit is { Count: > 1 }
            ? BillingBasicParts(lines, parts, billingSplit) : [];
        foreach (var line in lines.OfType<JsonObject>())
        {
            if (line["Category"]?.ToString() == "Summary") continue;
            var values = ReadParts(line);
            var amount = Number(line, "amount");
            void Add(PayrollLocationComponentPart part, decimal earned, decimal monthly)
            {
                var copy = (JsonObject)line.DeepClone(); copy.Remove("locationParts"); copy["amount"] = earned; copy["monthlyAmount"] = monthly;
                projected[part.PartKey].Add(copy);
            }
            if (values.Count > 0 && values.Select(v => v.Scope).Distinct().Count() != 1)
                throw new InvalidOperationException("Saved component scope differs across locations.");
            if (values.Count == 0 || values[0].Scope == "Monthly")
            {
                var monthly = Number(line, "monthlyAmount");
                if (weights.Count > 0 && values.Count == weights.Count &&
                    values.Select(v => v.PartKey).ToHashSet().SetEquals(weights.Select(p => p.PartKey)))
                {
                    var code = line["Id"]?.ToString() ?? "";
                    if (PayRunRepository.IsPfContribution(code, Category(line), line["StatutoryType"]?.ToString() ?? ""))
                    {
                        var amounts = AllocateByBasic(weights, amount);
                        var bases = AllocateByBasic(weights, monthly);
                        for (var i = 0; i < weights.Count; i++) Add(weights[i], amounts[i], bases[i]);
                        continue;
                    }
                    // Keep input-only corrections once. A flat telephone allowance belongs to the first
                    // saved assignment, not every posting or the order of the region filter.
                    if (Category(line) == "Correction" || (Category(line) == "Earning" && code == "TEL_ALLOW"
                        && line["ProRata"]?.GetValue<bool>() == false && amount == monthly))
                    {
                        Add(values[0], amount, monthly);
                        continue;
                    }
                }
                if (targets.Count != 1)
                {
                    if (amount == 0 && monthly == 0) continue;
                    throw new MonthlyReferenceRequired(parts, references.Length == 0);
                }
                Add(targets[0], amount, monthly);
            }
            else if (values[0].Scope == "SourceFormulaPerPart")
            {
                if (values.GroupBy(v => v.PartKey).Any(group => group.Count() != 1) || values.Sum(v => v.Earned) != amount)
                    throw new InvalidOperationException("Saved location amounts do not reconcile to their payroll component.");
                foreach (var value in values) Add(value, value.Earned, value.Monthly);
            }
            else throw new InvalidOperationException("Saved location component scope is unsupported.");
        }
        var output = parts.Select(part =>
        {
            var rows = projected[part.PartKey].OfType<JsonObject>().ToList();
            var gross = rows.Where(line => Category(line) is "Earning" or "Reimbursement").Sum(line => Number(line, "amount"));
            var deductions = rows.Where(line => Category(line).Contains("Deduction", StringComparison.OrdinalIgnoreCase)).Sum(line => Number(line, "amount"));
            return new Part(part.PartKey, part.AssignmentId, part.WorkLocationId, part.PayrollDays, part.PresentDays, part.PayableDays,
                gross, deductions, gross - deductions, projected[part.PartKey].ToJsonString(Options));
        }).ToList();
        if (output.Sum(p => p.Gross) != employee.GrossPay + employee.OneTimeEarnings
            || output.Sum(p => p.Deductions) != employee.StatutoryDeductions + employee.OneTimeDeductions
            || output.Sum(p => p.Net) != employee.NetPay)
            throw new InvalidOperationException("Location slips do not reconcile to the saved employee payroll. No balance was invented.");
        return output;
    }

    private static List<PayrollLocationComponentPart> BillingBasicParts(JsonArray lines,
        List<PayrollLocationComponentPart> parts, List<MonthlySplitInput> split)
    {
        if (parts.Count != split.Count || split.Select(s => s.WorkLocationId).Distinct().Count() != split.Count
            || parts.Select(p => p.WorkLocationId).Distinct().Count() != parts.Count
            || parts.Any(p => p.PayableDays <= 0 || !split.Contains(new(p.WorkLocationId, p.PayableDays))))
            throw new InvalidOperationException("Saved billing days differ from the payroll location parts.");
        var basic = lines.OfType<JsonObject>().Where(l => Category(l) == "Earning" && l["Id"]?.ToString() == "BASIC").ToList();
        if (basic.Count != 1) return [];
        var weights = ReadParts(basic[0]);
        if (weights.Count != parts.Count || !weights.Select(p => p.PartKey).ToHashSet().SetEquals(parts.Select(p => p.PartKey))
            || weights.Any(p => p.Scope != "SourceFormulaPerPart" || p.Earned < 0) || weights.Sum(p => p.Earned) <= 0)
            return [];
        return weights;
    }

    // Allocate the frozen contribution, including any cap or employee override. Cumulative rounding
    // conserves each individual line even when independently rounded site charges would differ by ₹1.
    private static decimal[] AllocateByBasic(List<PayrollLocationComponentPart> weights, decimal amount)
    {
        decimal total = weights.Sum(p => p.Earned), elapsed = 0, allocated = 0;
        var digits = decimal.Truncate(amount) == amount ? 0 : 2;
        var result = new decimal[weights.Count];
        for (var i = 0; i < weights.Count; i++)
        {
            elapsed += weights[i].Earned;
            var through = i == weights.Count - 1 ? amount
                : decimal.Round(amount * elapsed / total, digits, MidpointRounding.AwayFromZero);
            result[i] = through - allocated;
            allocated = through;
        }
        return result;
    }

    internal static string ReviewVersion(int rowId, int masterLocationId, string details) =>
        Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes($"{rowId}|{masterLocationId}|{details}")));

    internal static object ReferenceLine(string assignmentId) => new
    {
        Id = "LOCATION_REFERENCE", Name = "Monthly reference location", Category = "Summary",
        monthlyAmount = 0, amount = 0, referenceAssignmentId = assignmentId
    };

    internal static string ApplyReference(PayRunEmployee row, int masterLocationId, PayslipLocationChoice choice,
        string? allocationReference)
    {
        if (row.EmployeeId != choice.EmployeeId || row.IsSkipped ||
            choice.Version != ReviewVersion(row.Id, masterLocationId, row.DetailsJson))
            throw new InvalidOperationException("The payroll or Employee Master changed. Reload the list and review your selection.");
        try { Build(row, allocationReference); }
        catch (MonthlyReferenceRequired issue)
        {
            if (!issue.Options.TryGetValue(choice.WorkLocationId, out var assignment))
                throw new InvalidOperationException("Select one unambiguous saved location. An existing reference cannot be replaced here.");
            var details = JsonNode.Parse(row.DetailsJson)!.AsArray();
            details.Add(JsonSerializer.SerializeToNode(ReferenceLine(assignment)));
            var updated = details.ToJsonString();
            // Verify the exact split and employee totals using the PDF projection before any write.
            Project(row, allocationReference, updated);
            return updated;
        }
        throw new InvalidOperationException("This employee no longer needs a monthly reference location. Reload the list.");
    }

    private static string Category(JsonObject row) => row["Category"]?.ToString() ?? "";
    private static decimal Number(JsonObject row, string name) => row[name]?.GetValue<decimal>() ?? 0;
    private static List<PayrollLocationComponentPart> ReadParts(JsonObject row) => row["locationParts"] is JsonArray values
        ? JsonSerializer.Deserialize<List<PayrollLocationComponentPart>>(values.ToJsonString(), Options) ?? [] : [];
}
