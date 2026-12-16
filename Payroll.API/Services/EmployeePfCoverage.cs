using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class EmployeePfCoverage
{
    private const string HistoryKey = "pfApplicabilityHistory";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    internal static EmployeePfApplicabilityChange[] Read(string? personalJson)
    {
        if (personalJson?.Contains(HistoryKey, StringComparison.Ordinal) != true) return [];
        try
        {
            using var document = JsonDocument.Parse(personalJson);
            return document.RootElement.ValueKind == JsonValueKind.Object
                && document.RootElement.TryGetProperty(HistoryKey, out var history)
                ? history.Deserialize<EmployeePfApplicabilityChange[]>(JsonOptions) ?? [] : [];
        }
        catch (JsonException) { return []; }
    }

    internal static void Write(JsonObject root, IReadOnlyList<EmployeePfApplicabilityChange> history)
    {
        if (history.Count == 0) root.Remove(HistoryKey);
        else root[HistoryKey] = JsonSerializer.SerializeToNode(history, JsonOptions);
    }

    internal static DateOnly MonthStart(string? month)
    {
        if (month?.Length != 7 || !DateOnly.TryParseExact(month + "-01", "yyyy-MM-dd",
                CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
            || date.Year is < 1900 or > 9998)
            throw new InvalidOperationException("Choose a valid effective payroll month for PF applicability.");
        return date;
    }

    internal static EmployeePfApplicabilityChange ValidateChange(EmployeePfApplicabilityChange change, string joiningDate,
        IReadOnlyList<PfWageCeilingVersion> ceilings)
    {
        var start = MonthStart(change.EffectiveMonth);
        if (change.Applicable) return change with { JoiningPfWages = null, VerifiedNonMember = false };

        var nextMonth = start.AddMonths(1);
        if (!DateTime.TryParse(joiningDate, CultureInfo.InvariantCulture, DateTimeStyles.None, out var joined)
            || DateOnly.FromDateTime(joined) >= nextMonth)
            throw new InvalidOperationException("Enter the employee's joining date and choose that payroll month or a later month.");
        var ceiling = ceilings.Where(row => row.EffectiveFrom < nextMonth)
            .OrderByDescending(row => row.EffectiveFrom).FirstOrDefault();
        if (ceiling is null)
            throw new InvalidOperationException("A published global PF wage ceiling is required to verify this exclusion.");
        if (!change.VerifiedNonMember)
            throw new InvalidOperationException("Confirm that the employee has no existing EPF membership and did not opt in before turning off PF.");
        if (change.JoiningPfWages is not decimal wages || wages <= 0)
            throw new InvalidOperationException("Enter the monthly PF wages at joining to turn off PF.");
        if (wages <= ceiling.MonthlyWageCeiling)
            throw new InvalidOperationException($"The monthly PF wages at joining must be above ₹{ceiling.MonthlyWageCeiling.ToString("N0", CultureInfo.InvariantCulture)} to turn off PF.");
        if (decimal.Round(wages, 2) != wages)
            throw new InvalidOperationException("Enter joining PF wages with at most two decimal places.");
        return change;
    }

    internal static EmployeePfApplicabilityChange[] Update(IEnumerable<EmployeePfApplicabilityChange> history,
        EmployeePfApplicabilityChange change) => history.Where(row => row.EffectiveMonth != change.EffectiveMonth)
        .Append(change).OrderBy(row => row.EffectiveMonth, StringComparer.Ordinal).ToArray();

    internal static bool IsExcluded(string? personalJson, string month)
    {
        var effective = Read(personalJson).Where(row => row is not null && row.EffectiveMonth is { Length: 7 }
                && string.CompareOrdinal(row.EffectiveMonth, month) <= 0)
            .MaxBy(row => row.EffectiveMonth, StringComparer.Ordinal);
        return effective is { Applicable: false, VerifiedNonMember: true, JoiningPfWages: > 0 };
    }
}
