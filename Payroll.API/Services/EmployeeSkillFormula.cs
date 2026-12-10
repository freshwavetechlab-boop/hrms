using System.Text;
using System.Text.RegularExpressions;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class EmployeeSkillFormula
{
    internal static readonly string[] StandardCategories = ["Highly skilled", "Skilled", "Semi-skilled", "Unskilled"];
    private const string Prefix = "SKILL_IS_";

    internal static bool IsToken(string token) => token.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase);

    internal static string CanonicalCategory(string? category)
    {
        var label = category?.Trim() ?? "";
        return Regex.Replace(label, @"[\s_\p{Pd}]+", "").ToUpperInvariant() switch
        {
            "SKILLED" => "Skilled",
            "SEMISKILLED" => "Semi-skilled",
            "HIGHLYSKILLED" => "Highly skilled",
            "UNSKILLED" => "Unskilled",
            _ => label
        };
    }

    // Keep common labels readable. The reversible encoding preserves distinct custom
    // labels even when they contain accents, punctuation or multiple spaces.
    internal static string Token(string category)
    {
        var label = Regex.Replace(CanonicalCategory(category).Normalize(), "[a-z]", letter => letter.Value.ToUpperInvariant());
        if (label == "SEMI-SKILLED") return Prefix + "SEMI_SKILLED";
        if (Regex.IsMatch(label, @"\A[A-Z0-9]+(?: [A-Z0-9]+)*\z") && !label.StartsWith("LABEL ", StringComparison.Ordinal))
            return Prefix + label.Replace(' ', '_');
        return Prefix + "LABEL_" + Convert.ToHexString(Encoding.UTF8.GetBytes(label));
    }

    internal static PayrollValueDefinition Definition(string category) => new(Token(category), category,
        "Employee category", "Flag", $"IF({Token(category)}, MONTHLY_CTC * 10%, 0)",
        $"1 when the employee category is {category}, otherwise 0");

    internal static decimal Value(string token, string? category)
    {
        if (string.IsNullOrWhiteSpace(category))
            throw new InvalidOperationException($"Select an employee category to calculate {token}.");
        return token.Equals(Token(category), StringComparison.OrdinalIgnoreCase) ? 1m : 0m;
    }
}
