using System.Globalization;
using System.Text.RegularExpressions;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    // Only read a rate from a recognizable wage-times-rate formula. Conditional
    // legacy ceilings are normalized by the existing proven IF-to-MIN rewrite.
    internal static (string WageBase, decimal Rate, int? Digits)? ReadGlobalPfFormula(string formula)
    {
        if (string.IsNullOrWhiteSpace(formula)) return null;
        var expression = ExcelPayrollSetupRepository.NormalizeTransferCapFormula(PfFormulaWithoutLegacyFixedGuard(formula).Trim());
        int? digits = null;
        var round = Regex.Match(expression, @"\AROUND\((?<inner>.+?)(?:,(?<digits>[0-8]))?\)\z");
        if (round.Success)
        {
            expression = round.Groups["inner"].Value;
            digits = round.Groups["digits"].Success ? int.Parse(round.Groups["digits"].Value, CultureInfo.InvariantCulture) : 0;
        }

        const string number = @"(?:\d+(?:\.\d+)?|\.\d+)";
        var rate = Regex.Match(expression, $@"\A(?<base>.+)\*(?<rate>{number})(?<percent>%?)\z");
        if (!rate.Success) rate = Regex.Match(expression, $@"\A(?<rate>{number})(?<percent>%?)\*(?<base>.+)\z");
        if (!rate.Success || !decimal.TryParse(rate.Groups["rate"].Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var value))
            return null;
        if (rate.Groups["percent"].Length == 0)
        {
            if (value > 1) return null;
            value *= 100;
        }
        if (value > 100) return null;

        var wage = rate.Groups["base"].Value;
        var capped = Regex.Match(wage, $@"\AMIN\((?<base>.+),{number}\)\z");
        if (capped.Success) wage = capped.Groups["base"].Value;
        var attendance = Regex.Match(wage, @"\*PAYABLE_DAYS/(PAYROLL_DAYS|TOTAL_DAYS|WORKING_DAYS)\z");
        if (attendance.Success) wage = wage[..attendance.Index];
        var grouped = wage.StartsWith('(') && wage.EndsWith(')');
        if (wage.Contains('+') && !grouped && (!capped.Success || attendance.Success)) return null;
        if (grouped) wage = wage[1..^1];
        if (!Regex.IsMatch(wage, @"\A[A-Z][A-Z0-9_]*(?:\+[A-Z][A-Z0-9_]*)*\z")) return null;
        var bases = wage.Split('+').Select(BaseComponentToken).Order(StringComparer.Ordinal).ToArray();
        return bases.Distinct(StringComparer.Ordinal).Count() == bases.Length ? (string.Join('+', bases), value, digits) : null;
    }

    // The old RPCAU formula used Fixed as an exclusion proxy. For a mapped PF
    // policy the employee's verified coverage now owns that decision.
    private static string PfFormulaWithoutLegacyFixedGuard(string formula)
    {
        var compact = Regex.Replace(formula.Trim().TrimStart('=').ToUpperInvariant(), @"\s+", "");
        const string guard = "IF(SKILL_IS_FIXED,0,";
        return compact.StartsWith(guard, StringComparison.Ordinal) && compact.EndsWith(')')
            ? compact[guard.Length..^1] : formula;
    }

    private static List<PfPolicyVersion> GlobalPfVersions(PayrollSetupData setup, SalaryStructureSetup structure,
        IReadOnlyList<PfWageCeilingVersion> ceilings, IReadOnlyDictionary<string, int>? reviewedZeros = null)
    {
        var mappings = new List<(PayrollComponent Component, decimal Rate, int? Digits)>();
        string? wageBase = null;
        foreach (var line in structure.Lines)
        {
            var component = setup.Components.FirstOrDefault(item => item.Id == line.ComponentId && item.Active);
            if (component is null || component.StatutoryType is not ("PF Employee" or "PF Employer")
                || reviewedZeros?.ContainsKey(component.Code) == true) continue;
            var formula = ComponentFormula(line, component);
            var method = NormalizeCalculationType(FirstText(line.CalculationType, component.CalculationType));
            if (method == "Manual / Variable" || (decimal.TryParse(formula, CultureInfo.InvariantCulture, out var amount) && amount == 0)) continue;
            var parsed = ReadGlobalPfFormula(formula);
            if (parsed is { Rate: 0 }) continue;
            if (parsed is not { } rule || (wageBase is not null && rule.WageBase != wageBase))
                throw new InvalidOperationException($"{component.Code}: template {structure.Id} needs a supported wage-times-rate formula and a shared PF wage base before applying the global ceiling.");
            wageBase = rule.WageBase;
            mappings.Add((component, rule.Rate, rule.Digits));
        }
        if (wageBase is null) return [];
        if (mappings.Count(mapping => mapping.Component.StatutoryType == "PF Employee") > 1)
            throw new InvalidOperationException($"Template {structure.Id} has multiple employee PF lines. Review its PF components before applying the global ceiling.");

        return ceilings.Select(ceiling => new PfPolicyVersion
        {
            Id = ceiling.Id, VersionNumber = ceiling.VersionNumber, EffectiveFrom = ceiling.EffectiveFrom,
            SalaryStructureId = structure.Id, Status = "Published", BaseComponentCode = wageBase, CeilingBasis = "CalendarDays",
            Contributions = mappings.Select(mapping => new PfContributionRule
            {
                ComponentId = mapping.Component.Id, ComponentCode = mapping.Component.Code, StatutoryType = mapping.Component.StatutoryType,
                RatePercent = mapping.Rate, MonthlyWageCeiling = ceiling.MonthlyWageCeiling, RoundToDigits = mapping.Digits
            }).ToList()
        }).ToList();
    }

    private static IReadOnlyList<PfPolicyVersion> ApplicableGlobalPfVersions(PayrollSetupData setup, SalaryStructureSetup structure,
        IReadOnlyList<PfWageCeilingVersion> ceilings, DateOnly start, DateOnly end, IReadOnlyDictionary<string, int>? reviewedZeros = null) =>
        ceilings.Any(ceiling => ceiling.EffectiveFrom <= end)
            ? PfPolicyCalculator.ApplicableVersions(GlobalPfVersions(setup, structure, ceilings, reviewedZeros), structure.Id, start, end)
            : [];
}
