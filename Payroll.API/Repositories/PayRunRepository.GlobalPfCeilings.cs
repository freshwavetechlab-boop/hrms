using System.Globalization;
using System.Text.RegularExpressions;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    // Salary formulas use a full-month input, even when PF is excluded or the contribution
    // itself is split into several dated segments. Keep the Basic Pay eligibility cutoff.
    internal static decimal? MonthlyPfCeiling(IEnumerable<PfWageCeilingVersion> ceilings, string payPeriod)
    {
        var cutoff = DateOnly.FromDateTime(PayPeriodStart(payPeriod).AddMonths(1));
        return ceilings.Where(v => v.EffectiveFrom < cutoff).MaxBy(v => v.EffectiveFrom)?.MonthlyWageCeiling;
    }

    private readonly record struct PfFormulaInputs(bool Excluded, decimal? Ceiling)
    {
        public static PfFormulaInputs Resolve(bool excluded, decimal? globalCeiling, PfPolicyPeriod? period)
        {
            var rules = period?.Versions.MaxBy(v => v.EffectiveFrom)?.Contributions;
            var employee = rules?.FirstOrDefault(r => r.StatutoryType == "PF Employee") ?? rules?.FirstOrDefault();
            return new(excluded, globalCeiling ?? employee?.GlobalWageCeiling ?? employee?.MonthlyWageCeiling);
        }

        public void SetValues(Dictionary<string, decimal> values)
        {
            values[PayrollValueCatalogue.PfIncluded] = Excluded ? 0m : 1m;
            if (Ceiling.HasValue) values[PayrollValueCatalogue.PfMonthlyCeiling] = Ceiling.Value;
        }

        public void AddInputs(List<PayrollSimulationInput> inputs)
        {
            inputs.Add(new(PayrollValueCatalogue.PfIncluded, Excluded ? 0m : 1m, "PF inclusion", "Flag"));
            if (Ceiling.HasValue) inputs.Add(new(PayrollValueCatalogue.PfMonthlyCeiling, Ceiling, "Monthly PF wage ceiling", "Amount"));
        }
    }

    // Only read a rate from a recognizable wage-times-rate formula. Conditional
    // legacy ceilings are normalized by the existing proven IF-to-MIN rewrite.
    internal static (string WageBase, decimal Rate, int? Digits)? ReadGlobalPfFormula(string formula) =>
        ParsePfFormula(formula) is { } rule ? (rule.WageBase, rule.Rate, rule.Digits) : null;

    private static (string WageBase, decimal Rate, int? Digits, decimal? Cap)? ParsePfFormula(string formula)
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
        // Also accept IF(wage > limit, limit, wage) * rate and the equivalent
        // IF(wage > limit, fixed contribution, wage * rate). Reject unrelated IFs.
        var conditional = Regex.Match(expression, $@"\AIF\((?<basis>[^,<>=]+)(?<op>[<>]=?)(?<limit>{number}),(?<yes>[^,]+),(?<no>[^,]+)\)(?<factor>\*{number}%?)?\z");
        if (conditional.Success)
        {
            var greater = conditional.Groups["op"].Value.StartsWith('>');
            var basis = conditional.Groups["basis"].Value;
            var limit = conditional.Groups["limit"].Value;
            var above = conditional.Groups[greater ? "yes" : "no"].Value;
            var below = conditional.Groups[greater ? "no" : "yes"].Value;
            var factor = conditional.Groups["factor"].Value;
            if (factor.Length > 0 && above == limit && below == basis)
                expression = $"MIN({basis},{limit}){factor}";
            else if (factor.Length == 0 && decimal.TryParse(above, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var amount)
                && decimal.TryParse(limit, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var threshold)
                && below.StartsWith(basis + "*", StringComparison.Ordinal)
                && Regex.IsMatch(below[(basis.Length + 1)..], $@"\A{number}%?\z")
                && ParsePfFormulaProduct(below) is { } product
                && threshold * (product.Rate / 100m) == amount)
                return (product.WageBase, product.Rate, digits, threshold);
            else return null;
        }
        return ParsePfFormulaProduct(expression) is { } rule ? (rule.WageBase, rule.Rate, digits, rule.Cap) : null;
    }

    private static (string WageBase, decimal Rate, decimal? Cap)? ParsePfFormulaProduct(string expression)
    {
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
        decimal? cap = null;
        var capped = Regex.Match(wage, $@"\AMIN\((?<base>[^,]+),(?<cap>{number})\)\z");
        if (!capped.Success) capped = Regex.Match(wage, $@"\AMIN\((?<cap>{number}),(?<base>[^,]+)\)\z");
        if (capped.Success)
        {
            if (!decimal.TryParse(capped.Groups["cap"].Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var limit)) return null;
            cap = limit;
            wage = capped.Groups["base"].Value;
        }
        var attendance = Regex.Match(wage, @"\*PAYABLE_DAYS/(PAYROLL_DAYS|TOTAL_DAYS|WORKING_DAYS)\z");
        if (attendance.Success) wage = wage[..attendance.Index];
        var grouped = wage.StartsWith('(') && wage.EndsWith(')');
        if (wage.Contains('+') && !grouped && (!capped.Success || attendance.Success)) return null;
        if (grouped) wage = wage[1..^1];
        if (!Regex.IsMatch(wage, @"\A[A-Z][A-Z0-9_]*(?:\+[A-Z][A-Z0-9_]*)*\z")) return null;
        var bases = wage.Split('+').Select(BaseComponentToken).Order(StringComparer.Ordinal).ToArray();
        return bases.Distinct(StringComparer.Ordinal).Count() == bases.Length ? (string.Join('+', bases), value, cap) : null;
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

    // A null switch preserves each pre-existing line, including different employee and employer limits.
    private static decimal? TemplatePfCeiling(bool? enabled, decimal? formulaCap, decimal? policyCap) =>
        enabled switch { false => null, true => formulaCap ?? policyCap, null => formulaCap };

    // A global ceiling revision is not a change in wages for an uncapped employee.
    // Resolve this before requiring daily attendance, and never rewrite shared policy versions.
    internal static PfPolicyPeriod ResolveGlobalPfSplit(PfPolicyPeriod period, bool? employeeCap)
    {
        if (period.Versions.Count < 2 || employeeCap == true) return period;
        var first = period.Versions[0];
        if (first.EffectiveFrom > period.Start || first.Contributions.Count == 0) return period;
        foreach (var version in period.Versions)
        {
            if (version.ClientId != 0 || version.EdliMonthlyWageCeiling.HasValue ||
                version.SalaryStructureId != first.SalaryStructureId || version.BaseComponentCode != first.BaseComponentCode ||
                version.CeilingBasis != first.CeilingBasis || version.Contributions.Count != first.Contributions.Count)
                return period;
            for (var i = 0; i < version.Contributions.Count; i++)
            {
                var rule = version.Contributions[i];
                var original = first.Contributions[i];
                if (rule.GlobalWageCeiling is null || employeeCap != false && rule.MonthlyWageCeiling.HasValue ||
                    rule.ComponentId != original.ComponentId || rule.ComponentCode != original.ComponentCode ||
                    rule.StatutoryType != original.StatutoryType || rule.RatePercent != original.RatePercent ||
                    rule.RoundToDigits != original.RoundToDigits) return period;
            }
        }

        // Carry the month-end ceiling for PF_MONTHLY_CEILING even though it doesn't cap these contributions.
        var last = period.Versions[^1];
        var monthly = first with { Contributions = first.Contributions.Select((rule, i) => rule with
        {
            GlobalWageCeiling = last.Contributions[i].GlobalWageCeiling, MonthlyWageCeiling = null
        }).ToList() };
        return period with { Versions = [monthly], Days = [], PreviewPayableByVersion = null };
    }

    private static string? PfCappingStatus(List<PayrollComponent> components, IEnumerable<SalaryStructureSetup> structures, string? personalJson)
    {
        var employeeCap = EmployeePfCoverage.Capping(personalJson);
        var states = new HashSet<bool>();
        foreach (var structure in structures)
        foreach (var line in structure.Lines)
        {
            var component = components.FirstOrDefault(c => c.Id == line.ComponentId && c.Active);
            if (component?.StatutoryType is not ("PF Employee" or "PF Employer")) continue;
            states.Add(employeeCap ?? structure.PfCappingEnabled ?? (ParsePfFormula(ComponentFormula(line, component))?.Cap is not null));
        }
        return states.Count switch { 0 => null, 1 => states.Single() ? "ON" : "OFF", _ => "Mixed" };
    }

    private static List<PfPolicyVersion> GlobalPfVersions(PayrollSetupData setup, SalaryStructureSetup structure,
        IReadOnlyList<PfWageCeilingVersion> ceilings, IReadOnlyDictionary<string, int>? reviewedZeros = null)
    {
        var mappings = new List<(PayrollComponent Component, decimal Rate, int? Digits, decimal? Cap)>();
        string? wageBase = null;
        foreach (var line in structure.Lines)
        {
            var component = setup.Components.FirstOrDefault(item => item.Id == line.ComponentId && item.Active);
            if (component is null || component.StatutoryType is not ("PF Employee" or "PF Employer")
                || reviewedZeros?.ContainsKey(component.Code) == true) continue;
            var formula = ComponentFormula(line, component);
            var method = NormalizeCalculationType(FirstText(line.CalculationType, component.CalculationType));
            if (method == "Manual / Variable" || (decimal.TryParse(formula, CultureInfo.InvariantCulture, out var amount) && amount == 0)) continue;
            var parsed = ParsePfFormula(formula);
            if (parsed is { Rate: 0 }) continue;
            if (parsed is not { } rule || (wageBase is not null && rule.WageBase != wageBase))
                throw new InvalidOperationException($"{component.Code}: template {structure.Id} needs a supported wage-times-rate formula and a shared PF wage base for PF calculation.");
            wageBase = rule.WageBase;
            mappings.Add((component, rule.Rate, rule.Digits ?? TemplateDigits(MoneyPrecision(line, component)), rule.Cap));
        }
        if (wageBase is null) return [];
        if (mappings.Count(mapping => mapping.Component.StatutoryType == "PF Employee") > 1)
            throw new InvalidOperationException($"Template {structure.Id} has multiple employee PF lines. Review its PF components before calculating PF.");

        return ceilings.Select(ceiling => new PfPolicyVersion
        {
            Id = ceiling.Id, VersionNumber = ceiling.VersionNumber, EffectiveFrom = ceiling.EffectiveFrom,
            SalaryStructureId = structure.Id, Status = "Published", BaseComponentCode = wageBase, CeilingBasis = "CalendarDays",
            // Use the ceiling effective in this segment only when the switch requests it.
            Contributions = mappings.Select(mapping => new PfContributionRule
            {
                ComponentId = mapping.Component.Id, ComponentCode = mapping.Component.Code, StatutoryType = mapping.Component.StatutoryType,
                GlobalWageCeiling = ceiling.MonthlyWageCeiling,
                RatePercent = mapping.Rate, MonthlyWageCeiling = TemplatePfCeiling(structure.PfCappingEnabled, mapping.Cap, ceiling.MonthlyWageCeiling), RoundToDigits = mapping.Digits
            }).ToList()
        }).ToList();
    }

    private static IReadOnlyList<PfPolicyVersion> ApplicableGlobalPfVersions(PayrollSetupData setup, SalaryStructureSetup structure,
        IReadOnlyList<PfWageCeilingVersion> ceilings, DateOnly start, DateOnly end, IReadOnlyDictionary<string, int>? reviewedZeros = null) =>
        ceilings.Any(ceiling => ceiling.EffectiveFrom <= end)
            ? PfPolicyCalculator.ApplicableVersions(GlobalPfVersions(setup, structure, ceilings, reviewedZeros), structure.Id, start, end)
            : [];
}
