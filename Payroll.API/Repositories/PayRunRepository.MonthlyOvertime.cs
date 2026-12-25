using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    private static bool UsesOvertimeHours(string formula) => FormulaReferences(formula).Contains("OT_HOURS", StringComparer.OrdinalIgnoreCase);

    private static async Task LoadPayrollOvertimeAsync(MySqlConnection db, MySqlTransaction tx, int clientId, string month, List<PayRunAttendance> rows)
    {
        if (rows.Count == 0) return;
        var state = await MonthlyOvertime.ReadAsync(db, tx, clientId, month);
        if (!state.Enabled) return;
        var selected = rows.Where(row => state.Hours.ContainsKey(row.EmployeeId)).ToArray();
        if (selected.Length == 0) return;
        var days = EmployeeEmploymentRules.PolicyCycleDaysSql("e", "@Month");
        var cycles = (await db.QueryAsync<AttendanceCycleDivisorRow>($@"SELECT e.Id EmployeeId,{days.StartDay} StartDay,{days.EndDay} EndDay
FROM employees e WHERE e.ClientId=@ClientId AND e.Id IN @Employees",
            new { ClientId = clientId, Month = month, Employees = selected.Select(row => row.EmployeeId).ToArray() }, tx))
            .ToDictionary(row => row.EmployeeId);
        var resolver = await AttendanceShiftResolver.LoadAsync(db, tx, clientId);
        foreach (var row in selected)
        {
            var cycle = cycles.GetValueOrDefault(row.EmployeeId);
            var shiftHours = cycle is { StartDay: >= 1 and <= 31, EndDay: >= 1 and <= 31 }
                ? resolver.MonthlyOvertimeShiftHours(row.EmployeeId, month, cycle.StartDay.Value, cycle.EndDay.Value) : null;
            row.Overtime = new(state.Hours[row.EmployeeId], shiftHours);
        }
    }

    private static string? OvertimeIssue(PayRunSourceEmployee employee, PayrollSetupData setup, PayrollOvertime? overtime)
    {
        if (overtime is not { Hours: > 0 }) return null;
        if (employee.LocationParts is { Parts.Count: > 1 } && employee.ManagedLocationContext?.SplitByDays != true)
            return "Monthly overtime cannot be distributed across multiple location salary parts. Review the employee's overtime and location allocation.";
        var template = setup.Structures.FirstOrDefault(row => row.Id == employee.SalaryStructureId && row.Active);
        return OvertimeTemplateIssue(template, setup.Components, overtime);
    }

    private static string? OvertimeTemplateIssue(SalaryStructureSetup? template, List<PayrollComponent> components, PayrollOvertime? overtime)
    {
        if (overtime is not { Hours: > 0 }) return null;
        if (overtime.ShiftHours is not > 0)
            return "Approved OT hours need one valid shift duration in this attendance cycle. Review the employee's attendance policy.";
        return template?.Lines.Any(line => components.Any(component => component.Id == line.ComponentId
            && component.Active && component.Category == "Earning" && NormalizeCalculationType(FirstText(line.CalculationType, component.CalculationType)) == "Formula"
            && UsesOvertimeHours(ComponentFormula(line, component)))) == true
            ? null : "Approved OT hours are saved. In this employee's salary template, set a formula using OT_HOURS on an active earning such as Extra Duty (EXTRA_DUTY).";
    }

    private static IEnumerable<Payroll.API.Models.PayrollSimulationInput> OvertimeSimulationInputs(PayrollOvertime? overtime) =>
        [new("OT_HOURS", overtime?.Hours ?? 0, "Approved monthly attendance overtime", "Hours"),
         new("SHIFT_HOURS", overtime?.ShiftHours, "Employee attendance policy shift", "Hours")];
}
