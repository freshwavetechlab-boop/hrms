using System.Globalization;
using System.Text.Json;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    private sealed record VarianceLine(string Name, decimal Amount);
    private static readonly CultureInfo VarianceLocale = CultureInfo.GetCultureInfo("en-IN");

    // Compare the pay lines that were actually saved. Replaying today's rules on an old
    // month would hide changes to attendance, allowances and statutory deductions.
    private static string ExplainNetPayChange(PriorRegularNetSnapshot prior, PayRunEmployee current)
    {
        var notes = new List<string>();
        var changes = new List<(decimal Impact, string Description)>();
        var before = VarianceLines(prior.DetailsJson);
        var after = VarianceLines(current.DetailsJson);
        if (prior.PayableDays is decimal days && days != current.PayableDays)
            notes.Add(FormattableString.Invariant($"Payable days {days:0.##} → {current.PayableDays:0.##}"));

        static string Money(decimal amount) => "₹" + amount.ToString("#,##0.##", VarianceLocale);
        static string Signed(decimal impact) => (impact > 0 ? "+" : "−") + Money(Math.Abs(impact));
        void Add(string name, decimal from, decimal to, bool deduction)
        {
            if (from == to) return;
            var impact = deduction ? from - to : to - from;
            changes.Add((impact, $"{name} {Money(from)} → {Money(to)} ({Signed(impact)} net)"));
        }

        void Compare(bool deduction, decimal oldRegular, decimal newRegular, decimal oldExtra, decimal newExtra)
        {
            // Older records may omit one-time amounts from DetailsJson. Fall back to
            // the saved totals for that side only, without counting an adjustment twice.
            bool Complete(Dictionary<(bool Deduction, string Code), VarianceLine> lines, decimal total) =>
                lines.Where(x => x.Key.Deduction == deduction).Sum(x => x.Value.Amount) == total;
            if (!Complete(before, oldRegular + oldExtra) || !Complete(after, newRegular + newExtra))
            {
                Add(deduction ? "Regular deductions" : "Gross pay", oldRegular, newRegular, deduction);
                Add(deduction ? "One-time deductions" : "One-time earnings", oldExtra, newExtra, deduction);
                return;
            }
            foreach (var key in before.Keys.Union(after.Keys).Where(k => k.Deduction == deduction))
            {
                var oldLine = before.GetValueOrDefault(key);
                var newLine = after.GetValueOrDefault(key);
                Add(newLine?.Name ?? oldLine!.Name, oldLine?.Amount ?? 0, newLine?.Amount ?? 0, deduction);
            }
        }

        Compare(false, prior.GrossPay, current.GrossPay, prior.OneTimeEarnings, current.OneTimeEarnings);
        Compare(true, prior.StatutoryDeductions, current.StatutoryDeductions, prior.OneTimeDeductions, current.OneTimeDeductions);
        notes.AddRange(changes.OrderByDescending(c => Math.Abs(c.Impact)).Select(c => c.Description));
        var remainder = current.NetPay - prior.NetPay - changes.Sum(c => c.Impact);
        if (remainder != 0)
        {
            var oldRaw = prior.GrossPay + prior.OneTimeEarnings - prior.StatutoryDeductions - prior.OneTimeDeductions;
            var newRaw = current.GrossPay + current.OneTimeEarnings - current.StatutoryDeductions - current.OneTimeDeductions;
            notes.Add(Math.Max(0, oldRaw) == prior.NetPay && Math.Max(0, newRaw) == current.NetPay
                ? $"Net pay limited to zero ({Signed(remainder)} net)"
                : $"Unexplained {Signed(remainder)} net. Check the saved payslips.");
        }
        return string.Join("\n", notes);
    }

    private static Dictionary<(bool Deduction, string Code), VarianceLine> VarianceLines(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return [];
        var lines = new Dictionary<(bool, string), VarianceLine>();
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Array) return [];
            foreach (var row in doc.RootElement.EnumerateArray())
            {
                if (row.ValueKind != JsonValueKind.Object) continue;
                var category = Text(row, "Category", Text(row, "category"));
                var deduction = IsDeductionCategory(category);
                if (!deduction && !IsPayableEarningCategory(category)) continue;
                var code = FirstText(Text(row, "Id"), Text(row, "id"), Text(row, "Code"), Text(row, "code"));
                var name = FirstText(Text(row, "Name"), Text(row, "name"), code);
                if (name.Length == 0 || !decimal.TryParse(Text(row, "amount", Text(row, "Amount")),
                        NumberStyles.Number, CultureInfo.InvariantCulture, out var amount)) continue;
                var key = (deduction, FirstText(code, name).ToUpperInvariant());
                lines[key] = new(name, (lines.GetValueOrDefault(key)?.Amount ?? 0) + amount);
            }
        }
        catch (JsonException) { return []; }
        return lines;
    }
}
