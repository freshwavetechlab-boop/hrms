using System.Text.RegularExpressions;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    // Work on an employee-local copy. A batch can share the template between employees.
    private static SalaryStructureSetup EmployeeEarnings(SalaryStructureSetup template, List<PayrollComponent> components,
        string? personalJson, string period, string? bonusId)
    {
        var choices = EmployeeProRata.Read(personalJson, period);
        if (choices is null) return template;
        var lines = template.Lines.Select(line =>
        {
            if (!choices.TryGetValue(line.ComponentId, out var enabled) || line.ComponentId == bonusId) return line;
            var component = components.FirstOrDefault(c => c.Active && c.Id == line.ComponentId && c.Category == "Earning");
            if (component is null || NormalizeCalculationType(FirstText(line.CalculationType, component.CalculationType))
                is not ("Fixed Amount" or "Formula")) return line;
            var expression = ComponentFormula(line, component);
            // These amounts already have their own unit, attendance or site allocation.
            if (UsesOvertimeHours(expression) || ReferencesHardshipRate(expression) || ReferencesWageRate(expression)
                || Regex.IsMatch(expression, @"\b(PAYABLE_DAYS|PRESENT_DAYS|LOP_DAYS|GROSS_EARNED|EARNED_EARNINGS_BEFORE_THIS)\b|_EARNED\b", RegexOptions.IgnoreCase))
                return line;
            return line with { EmployeeProration = enabled };
        }).ToList();
        return template with { Lines = lines };
    }
}
