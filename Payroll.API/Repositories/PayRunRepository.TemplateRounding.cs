using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    // A single template choice travels on its existing versioned lines. An absent
    // marker keeps the arithmetic of templates saved before this feature.
    private enum TemplatePrecision { Legacy, Rupee, Paise }

    private static TemplatePrecision MoneyPrecision(SalaryStructureLine line, PayrollComponent component)
    {
        if (component.Category is not ("Earning" or "Reimbursement" or "Deduction" or "Benefit")
            || component.Code.Equals("HARDSHIP_RATE", StringComparison.OrdinalIgnoreCase))
            return TemplatePrecision.Legacy;
        return line.RoundingMode switch
        {
            "TemplateRupee" => TemplatePrecision.Rupee,
            "TemplatePaise" => TemplatePrecision.Paise,
            _ => TemplatePrecision.Legacy
        };
    }

    private static int? TemplateDigits(TemplatePrecision mode) => mode switch
    {
        TemplatePrecision.Rupee => 0,
        TemplatePrecision.Paise => 2,
        _ => null
    };

    // Preserve the higher precision of trial passes while resolving circular GROSS.
    private static decimal PostAmount(decimal value, TemplatePrecision mode, GrossBasis gross) =>
        gross.Precision > 2 || mode == TemplatePrecision.Legacy
            ? decimal.Round(value, gross.Precision)
            : decimal.Round(value, mode == TemplatePrecision.Rupee ? 0 : 2, MidpointRounding.AwayFromZero);

    private static string RoundingDescription(TemplatePrecision mode) => mode switch
    {
        TemplatePrecision.Rupee => "Salary template rounds each amount to the nearest rupee. Half a rupee rounds up.",
        TemplatePrecision.Paise => "Salary template keeps paise. Half a paisa rounds up.",
        _ => "Engine: amounts to 2 decimals, midpoint-to-even, minimum zero. Formula ROUND functions and dated policies retain their own rounding."
    };

    // Round cumulative allocations so a split of 65 into two equal parts pays
    // 33 + 32, with the same component total as an unsplit month.
    private static void AllocateRoundedParts(PayrollLocationComponentPart[] parts, TemplatePrecision mode, GrossBasis gross)
    {
        if (mode == TemplatePrecision.Legacy) return;
        decimal cumulative = 0, posted = 0;
        for (var i = 0; i < parts.Length; i++)
        {
            cumulative += parts[i].UnroundedEarned ?? parts[i].Earned;
            var next = PostAmount(cumulative, mode, gross);
            parts[i] = parts[i] with { Earned = next - posted };
            posted = next;
        }
    }
}
