using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    private static IReadOnlySet<string> ExcludedStatutoryIds(IReadOnlyList<PayrollComponent> components, string? personalJson)
    {
        var selections = EmployeeStatutorySelections.Excluded(personalJson);
        if (selections.Count == 0) return selections;
        var deductions = components.Where(component => selections.Contains(component.Id) && IsDeductionCategory(component.Category)
            && (component.StatutoryType is not ("None" or "") || IsEsicContribution(component))).ToArray();
        var employerTypes = deductions.Select(component => EmployeeStatutorySelections.EmployerType(component.StatutoryType))
            .Where(type => type is not null).ToHashSet(StringComparer.Ordinal);
        var excludeEmployerEsic = deductions.Any(IsEsicContribution);
        return deductions.Select(component => component.Id)
            .Concat(components.Where(component => component.Category == "Benefit" && (employerTypes.Contains(component.StatutoryType)
                || excludeEmployerEsic && IsEsicContribution(component))).Select(component => component.Id))
            .ToHashSet(StringComparer.Ordinal);
    }
}
