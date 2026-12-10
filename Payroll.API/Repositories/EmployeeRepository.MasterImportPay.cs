using System.Globalization;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    internal const string EntryLevelCtc = "Entry Level CTC";
    private const string EntryInputCode = "INITIAL_CTC";
    internal const string PendingEntryInput = "master:entry-level-ctc";
    private const string TaxRegimeHeader = "Tax Regime";
    private const string TaxYearHeader = "Tax Financial Year";

    private static bool IsMasterAmountsSheet(Dictionary<string, int> map, List<SalaryInputColumn> columns) =>
        HasHeader(map, EntryLevelCtc) && columns.Count == 0 && !HasAnyHeader(map, SalaryInputDate, SalaryApplyMode, AssignSalaryOnly);

    // The correction can be loaded before assigning a salary template to the employee.
    // A template later uses this saved component ID only if it contains that editable input.
    private static async Task<ILookup<string, BulkSalaryRule>> MasterEntryRulesAsync(MySqlConnection db, MySqlTransaction? tx, bool lockRow = false)
    {
        var candidates = (await db.QueryAsync<(string Id, string Code, string Name, string CalculationType, string Formula)>("""
            SELECT CAST(Id AS CHAR) ComponentId, Code, Name, CalculationType,
                   COALESCE(NULLIF(TRIM(Formula),''), ValueText,'') Formula
            FROM salarycomponents WHERE Active=TRUE AND Category IN ('Correction','Corrections')
              AND (Code='INITIAL_CTC' OR LOWER(REPLACE(REPLACE(TRIM(Name),'-',' '),'_',' '))='entry level ctc')
            """ + (lockRow ? " LOCK IN SHARE MODE" : ""), transaction: tx))
            .Select(row => new BulkSalaryRule("", 0, "", row.Id, row.Code, row.Name, row.CalculationType, row.Formula)).ToList();
        // Keep the entered amount in the same recurring-input map even when the
        // organization's correction has not been configured yet.
        if (candidates.Count == 0)
            candidates.Add(new("", 0, "", PendingEntryInput, PendingEntryInput, EntryLevelCtc, "Fixed Amount", ""));
        var canonical = candidates.Where(rule => rule.Code.Equals(EntryInputCode, StringComparison.OrdinalIgnoreCase)).ToList();
        return (canonical.Count > 0 ? canonical : candidates).ToLookup(rule => rule.TemplateId);
    }

    internal static RecurringSalaryState BindMasterEntryInput(RecurringSalaryState state, BulkSalaryRule rule)
    {
        if (rule.ComponentId == PendingEntryInput || !state.Inputs.TryGetValue(PendingEntryInput, out var pending)) return state;
        var inputs = new Dictionary<string, RecurringSalaryAmount>(state.Inputs, StringComparer.OrdinalIgnoreCase);
        inputs.Remove(PendingEntryInput);
        inputs.TryAdd(rule.ComponentId, new(rule.Code, pending.Amount));
        return state with { Inputs = inputs };
    }

    internal sealed record MasterTaxSelection(string Year, string Regime);

    internal static MasterTaxSelection? ReadMasterTaxSelection(List<string> row, Dictionary<string, int> map, string defaultYear)
    {
        var text = Cell(row, map, TaxRegimeHeader);
        if (text.Length == 0) return null;
        var regime = Norm(text) switch
        {
            "old" or "oldregime" or "oldtaxregime" => "Old",
            "new" or "newregime" or "newtaxregime" => "New",
            _ => throw new InvalidOperationException("Tax Regime must be Old or New.")
        };
        var year = Cell(row, map, TaxYearHeader);
        if (year.Length == 0) year = defaultYear;
        if (year.Length != 7 || !int.TryParse(year.AsSpan(0,4), NumberStyles.None, CultureInfo.InvariantCulture, out var from)
            || from < 1000 || year != $"{from:D4}-{(from + 1) % 100:D2}")
            throw new InvalidOperationException("Enter the Tax Financial Year as YYYY-YY, for example 2026-27.");
        return new(year, regime);
    }

    private sealed record MasterTaxRow(int EmployeeId, string Year, string Regime, string Status);

    private static async Task<Dictionary<(int, string), MasterTaxRow>> MasterTaxRowsAsync(
        MySqlConnection db, int clientId, string[] years, MySqlTransaction? tx = null)
    {
        try
        {
            var rows = await db.QueryAsync<MasterTaxRow>("""
                SELECT employee_id EmployeeId, financial_year Year, regime Regime, status Status
                FROM employee_tax_regime_selections WHERE client_id=@clientId AND financial_year IN @years
                """, new { clientId, years }, tx);
            return rows.ToDictionary(row => (row.EmployeeId, row.Year));
        }
        catch (MySqlException error) when (error.Number == 1146) { return []; } // The first hire initializes the existing tax profile table.
    }

    private static async Task ReviewMasterTaxRegimesAsync(MySqlConnection db, MySqlTransaction? tx, int clientId,
        EmployeeImportWorkbook workbook, List<List<string>> rows, Dictionary<string, int> map, List<EmployeeImportPreflightRow> reviews)
    {
        if (!rows.Skip(1).Any(row => Cell(row, map, TaxRegimeHeader).Length > 0)) return;
        var years = rows.Skip(1).Select(row => Cell(row, map, TaxYearHeader)).Append(workbook.TaxFinancialYear)
            .Where(year => year.Length == 7).Distinct().ToArray();
        var saved = await MasterTaxRowsAsync(db, clientId, years, tx);
        for (int index = 0; index < reviews.Count; index++)
        {
            var review = reviews[index];
            try
            {
                var selection = ReadMasterTaxSelection(rows[review.RowNumber - 1], map, workbook.TaxFinancialYear);
                if (selection is null) continue;
                List<EmployeeImportFieldChange> Changes(int id, List<EmployeeImportFieldChange> changes)
                {
                    var prior = saved.GetValueOrDefault((id, selection.Year));
                    if (id > 0) workbook.TaxRegimeWitnesses[(id, selection.Year)] = prior?.Regime;
                    if (prior?.Regime == selection.Regime) return changes;
                    if (prior is not null && !prior.Status.Equals("Draft", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException($"This employee has a {prior.Status} tax election for {selection.Year}. Change it in Employee Tax Profile or leave Tax Regime blank.");
                    return [..changes, new("taxRegime", $"Tax regime ({selection.Year})", prior?.Regime ?? "", selection.Regime, false, id > 0)];
                }
                reviews[index] = review with {
                    Changes = Changes(review.MatchedEmployeeId ?? 0, review.Changes),
                    CandidateEmployees = review.CandidateEmployees?.Select(candidate => candidate with {
                        Changes = Changes(candidate.EmployeeId, candidate.Changes)
                    }).ToList()
                };
            }
            catch (InvalidOperationException error) { reviews[index] = BlockSalaryRow(review, error.Message); }
        }
    }

    private static async Task<bool> SaveMasterTaxRegimeAsync(MySqlConnection db, MySqlTransaction tx, Employee employee,
        MasterTaxSelection selection, EmployeeImportWorkbook workbook, bool newEmployee)
    {
        var args = new { employee.Id, employee.ClientId, selection.Year, selection.Regime };
        var current = await db.QuerySingleOrDefaultAsync<MasterTaxRow>("""
            SELECT employee_id EmployeeId,financial_year Year,regime Regime,status Status FROM employee_tax_regime_selections
            WHERE employee_id=@Id AND client_id=@ClientId AND financial_year=@Year FOR UPDATE
            """, args, tx);
        if (current?.Regime == selection.Regime) return false;
        if (current is not null && !current.Status.Equals("Draft", StringComparison.OrdinalIgnoreCase) ||
            !newEmployee && (!workbook.TaxRegimeWitnesses.TryGetValue((employee.Id, selection.Year), out var prior) || prior != current?.Regime))
            throw new InvalidOperationException($"The tax profile for {employee.EmployeeCode} changed. Review this employee again.");
        if (current is null)
            await db.ExecuteAsync("INSERT INTO employee_tax_regime_selections (employee_id,client_id,financial_year,regime,status) VALUES (@Id,@ClientId,@Year,@Regime,'Draft')", args, tx);
        else
            await db.ExecuteAsync("UPDATE employee_tax_regime_selections SET regime=@Regime WHERE employee_id=@Id AND client_id=@ClientId AND financial_year=@Year", args, tx);
        return true;
    }

    internal static async Task AddMasterImportPayAsync(MySqlConnection db, int clientId, Dictionary<int, Dictionary<string, string>> values)
    {
        var employees = (await db.QueryAsync<Employee>($"""
            SELECT e.Id,e.ClientId,e.AnnualCtc,e.SalaryStructureId,e.SalaryJson FROM employees e
            WHERE e.ClientId=@clientId AND {EmployeeEmploymentRules.EligibleOn("e","@Today")}
            """, new { clientId, Today = EmployeeEmploymentRules.Today })).ToList();
        if (employees.Count == 0) return;
        var year = CurrentFinancialYear();
        var tax = await MasterTaxRowsAsync(db, clientId, [year]);
        var corrections = (await MasterEntryRulesAsync(db, null))[""].ToList();
        if (corrections.Count == 1)
        {
            await PayrollDataTableStore.ApplyEmployeeSalaryTableAsync(db, employees);
            foreach (var employee in employees)
                if (employee.SalaryComponents.Count == 0 && TrySalaryMap(employee.SalaryJson, out var parsed, true)) employee.SalaryComponents = parsed;
            await ApplyDirectorySalaryFieldsAsync(db, employees, clientId, currentOnly: true);
        }
        foreach (var employee in employees)
        {
            if (!values.TryGetValue(employee.Id, out var fields)) values[employee.Id] = fields = new(StringComparer.OrdinalIgnoreCase);
            fields["TaxFinancialYear"] = year;
            fields["TaxRegime"] = tax.GetValueOrDefault((employee.Id, year))?.Regime ?? "";
            if (corrections.Count == 1 && (employee.SalaryComponents.TryGetValue(corrections[0].ComponentId, out var amount)
                || employee.SalaryComponents.TryGetValue(corrections[0].Code, out amount)))
                fields["EntryLevelCtc"] = ExcelMasterNumber(amount);
        }
    }
}
