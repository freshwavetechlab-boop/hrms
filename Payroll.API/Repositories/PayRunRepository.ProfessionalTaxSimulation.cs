using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    private static async Task AddSimulationProfessionalTaxAsync(MySqlConnection db, MySqlTransaction tx,
        PayrollSimulationResult result, PayrollSimulationRequest request, int? employeeId, string? setupJson = null, string? personalJson = null)
    {
        if (result.MonthlySplit is not null || !result.Complete || result.Gross is null || (employeeId is null && request.ProfessionalTax is null)) return;
        if (employeeId is int id)
        {
            var employee = await db.QuerySingleOrDefaultAsync<PayRunSourceEmployee>("""
                SELECT e.Gender, CAST(e.PersonalJson AS CHAR) PersonalJson,
                       COALESCE(d.State,'') PersonalState, COALESCE(w.State,'') WorkState,
                       d.EmployeeId IS NOT NULL HasPersonalDetails, COALESCE(d.PtLwfWorkmenComp,0) PtLwfWorkmenComp
                FROM employees e
                LEFT JOIN employeepersonaldetails d ON d.EmployeeId=e.Id
                LEFT JOIN worklocations w ON w.Id=e.WorkLocationId
                WHERE e.Id=@id AND e.ClientId=@ClientId
                """, new { id, request.ClientId }, tx)
                ?? throw new InvalidOperationException("This employee does not belong to the selected client.");
            var savedDeduction = ReadSeededPayrollDeductions(employee).FirstOrDefault(line => line.Code == "PT")?.Amount ?? 0;
            ApplySimulationProfessionalTax(result, request, setupJson ?? await PayrollDataTableStore.GetProfessionalTaxSetupJsonAsync(db, tx),
                FirstText(employee.PersonalState, employee.WorkState), employee.Gender, savedDeduction,
                EmployeeStatutorySelections.Excluded(personalJson ?? employee.PersonalJson).Contains("PT"));
            return;
        }

        var scenario = request.ProfessionalTax!;
        var state = scenario.State?.Trim() ?? "";
        var gender = scenario.Gender?.Trim() ?? "";
        if (state.Length is < 1 or > 100 || gender is not ("Male" or "Female" or "Other"))
            throw new InvalidOperationException("Select a valid PT state and gender for this template scenario.");
        ApplySimulationProfessionalTax(result, request, setupJson ?? await PayrollDataTableStore.GetProfessionalTaxSetupJsonAsync(db, tx), state, gender);
    }

    internal static void ApplySimulationProfessionalTax(PayrollSimulationResult result, PayrollSimulationRequest request,
        string setupJson, string state, string gender, decimal savedDeduction = 0, bool excluded = false)
    {
        if (!result.Complete || result.Gross is not decimal gross || result.Deductions is not decimal deductions
            || result.Lines.Any(line => IsDeductionCategory(line.Category)
                && (line.Code.Equals("PT_LWF_WC", StringComparison.OrdinalIgnoreCase)
                    || ReviewedPeriodProfessionalTax.IsPt(line.Code, request.Snapshot?.Components
                        .FirstOrDefault(component => component.Id == line.ComponentId)?.StatutoryType ?? "")))) return;

        using var document = JsonDocument.Parse(setupJson);
        var setup = ReadProfessionalTaxSetup(document.RootElement);
        if (savedDeduction == 0 && !setup.Enabled) return;
        if (excluded)
        {
            result.Lines.Add(new("PT", "Professional Tax", "Deduction", "0", "0", 0, 0, 0, false, EmployeeStatutorySelections.ExclusionSource, "", []));
            return;
        }
        if (savedDeduction == 0 && result.LocationAllocations?.Parts.Select(part => part.WorkState.Trim())
                .Distinct(StringComparer.OrdinalIgnoreCase).Skip(1).Any() == true)
        {
            result.Issues.Add(new("Error", "Professional Tax", "Location allocations span different work states.",
                "Review an explicit monthly or source-part PT component before calculating net pay."));
            result.Net = null;
            return;
        }

        state = FirstText(state, setup.DefaultState);
        if (savedDeduction == 0 && string.IsNullOrWhiteSpace(state)) return;
        var employee = new PayRunSourceEmployee { PersonalState = state, Gender = gender };
        var amount = savedDeduction > 0 ? savedDeduction : CalculateProfessionalTax(employee, setup, gross, request.PayPeriod);
        var source = savedDeduction > 0 ? "Saved employee Professional Tax deduction"
            : amount > 0 ? $"Statutory Setup · {state}" : $"No matching PT deduction · {state}";
        result.Lines.Add(new("PT", "Professional Tax", "Deduction", "", "", amount, amount, amount, false, source, "", []));
        result.Deductions = deductions + amount;
        result.Net = Math.Max(0, gross - result.Deductions.Value);
    }
}
