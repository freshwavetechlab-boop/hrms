using System.Text;
using System.Text.RegularExpressions;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class EmployeeSkillFormula
{
    internal static readonly string[] StandardCategories = ["Highly skilled", "Skilled", "Semi-skilled", "Unskilled"];
    private const string Prefix = "SKILL_IS_";
    private const string DesignationPrefix = "DESIGNATION_IS_";
    private const string TypePrefix = "EMPLOYEE_TYPE_IS_";

    internal static bool IsToken(string token) => token.StartsWith(Prefix, StringComparison.OrdinalIgnoreCase)
        || token.StartsWith(DesignationPrefix, StringComparison.OrdinalIgnoreCase)
        || token.StartsWith(TypePrefix, StringComparison.OrdinalIgnoreCase);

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
    internal static string Token(string category) => Encode(Prefix, CanonicalCategory(category));
    internal static string DesignationToken(string designation) => Encode(DesignationPrefix, designation.Trim());

    internal static string EmployeeTypeToken(string employmentType)
    {
        var label = employmentType.Trim();
        // A client may use Part-Time while the shared dropdown uses Part Time.
        if (Regex.IsMatch(label, @"\A(?:FULL|PART)[\s_\p{Pd}]+TIME\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant))
            label = label[..4] + " TIME";
        return Encode(TypePrefix, label);
    }

    private static string Encode(string prefix, string name)
    {
        var label = Regex.Replace(name.Normalize(), "[a-z]", letter => letter.Value.ToUpperInvariant());
        if (prefix == Prefix && label == "SEMI-SKILLED") return Prefix + "SEMI_SKILLED";
        if (Regex.IsMatch(label, @"\A[A-Z0-9]+(?: [A-Z0-9]+)*\z") && !label.StartsWith("LABEL ", StringComparison.Ordinal))
            return prefix + label.Replace(' ', '_');
        return prefix + "LABEL_" + Convert.ToHexString(Encoding.UTF8.GetBytes(label));
    }

    internal static PayrollValueDefinition Definition(string category) => new(Token(category), category,
        "Employee category", "Flag", $"IF({Token(category)}, MONTHLY_CTC * 10%, 0)",
        $"1 when the employee category is {category}, otherwise 0");

    internal static PayrollValueDefinition DesignationDefinition(string name) => new(DesignationToken(name), name,
        "Designation", "Flag", $"IF({DesignationToken(name)}, MONTHLY_CTC * 10%, 0)",
        $"1 when the employee designation is {name}, otherwise 0");

    internal static PayrollValueDefinition EmployeeTypeDefinition(string name) => new(EmployeeTypeToken(name), name,
        "Employee Type", "Flag", $"IF({EmployeeTypeToken(name)}, BASIC * 10%, 0)",
        $"1 when the employee type is {name}, otherwise 0");

    internal static decimal Value(string token, string? category, string? designation = null, string? employmentType = null)
    {
        if (token.StartsWith(TypePrefix, StringComparison.OrdinalIgnoreCase))
            return !string.IsNullOrWhiteSpace(employmentType) && token.Equals(EmployeeTypeToken(employmentType), StringComparison.OrdinalIgnoreCase) ? 1m : 0m;
        if (token.StartsWith(DesignationPrefix, StringComparison.OrdinalIgnoreCase))
            return !string.IsNullOrWhiteSpace(designation) && token.Equals(DesignationToken(designation), StringComparison.OrdinalIgnoreCase) ? 1m : 0m;
        if (string.IsNullOrWhiteSpace(category))
            throw new InvalidOperationException($"Select an employee category to calculate {token}.");
        return token.Equals(Token(category), StringComparison.OrdinalIgnoreCase) ? 1m : 0m;
    }
}
