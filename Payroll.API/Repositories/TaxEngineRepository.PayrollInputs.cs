using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class TaxEngineRepository
{
    private static async Task InitializePayrollTaxInputsAsync(MySqlConnection db)
    {
        await using var script = typeof(TaxEngineRepository).Assembly.GetManifestResourceStream("Payroll.API.Database.SalaryTaxCompliance.sql")
            ?? throw new InvalidOperationException("The salary tax schema migration is missing.");
        using var reader = new StreamReader(script);
        var sql = await reader.ReadToEndAsync();
        if (await db.ExecuteScalarAsync<int>("SELECT GET_LOCK(CONCAT(DATABASE(),':payroll-tax-schema'),30)") != 1)
            throw new InvalidOperationException("Could not acquire the salary tax schema migration lock.");
        try
        {
            await db.ExecuteAsync(sql);
        }
        catch (MySqlException)
        {
            await db.ExecuteAsync("ROLLBACK;");
            throw;
        }
        finally
        {
            await db.ExecuteAsync("DO RELEASE_LOCK(CONCAT(DATABASE(),':payroll-tax-schema'));");
        }
    }

    private static async Task<EmployeePayrollTaxInputs> ReadPayrollTaxInputsAsync(MySqlConnection db, int employeeId,
        int clientId, string fy, MySqlTransaction? tx = null)
    {
        EmployeePayrollTaxInputs? inputs = null;
        await db.QueryAsync<PayrollTaxInputRow, PayrollTaxHraPeriodRow, EmployeePayrollTaxInputs>("""
            SELECT p.resident Resident,p.reconciled_taxable_salary ReconciledTaxableSalary,p.reconciled_tds ReconciledTds,
                p.reconciled_through ReconciledThrough,p.other_ordinary_income OtherOrdinaryIncome,p.source_reference SourceReference,
                h.period_from PeriodFrom,h.period_to PeriodTo,h.hra Hra,h.eligible_salary EligibleSalary,h.rent_paid RentPaid,h.metro Metro
            FROM employee_payroll_tax_inputs p
            LEFT JOIN employee_payroll_tax_hra_periods h ON h.tax_input_id=p.id
            WHERE p.employee_id=@EmployeeId AND p.client_id=@ClientId AND p.financial_year=@Fy
            ORDER BY h.period_from
            """, (row, period) =>
        {
            inputs ??= new()
            {
                Resident = row.Resident,
                ReconciledTaxableSalary = row.ReconciledTaxableSalary,
                ReconciledTds = row.ReconciledTds,
                ReconciledThrough = row.ReconciledThrough is DateTime cutoff ? DateOnly.FromDateTime(cutoff) : null,
                OtherOrdinaryIncome = row.OtherOrdinaryIncome,
                SourceReference = row.SourceReference
            };
            if (period is not null)
                inputs.HraPeriods.Add(new(DateOnly.FromDateTime(period.PeriodFrom),DateOnly.FromDateTime(period.PeriodTo),
                    period.Hra,period.EligibleSalary,period.RentPaid,period.Metro));
            return inputs;
        }, new { EmployeeId = employeeId, ClientId = clientId, Fy = fy }, tx, splitOn: "PeriodFrom");
        return inputs ?? new();
    }

    private sealed class PayrollTaxInputRow
    {
        public bool Resident { get; set; }
        public decimal ReconciledTaxableSalary { get; set; }
        public decimal ReconciledTds { get; set; }
        public DateTime? ReconciledThrough { get; set; }
        public decimal OtherOrdinaryIncome { get; set; }
        public string SourceReference { get; set; } = "";
    }

    private static async Task SavePayrollTaxInputsAsync(MySqlConnection db, MySqlTransaction tx, int employeeId,
        int clientId, string fy, EmployeePayrollTaxInputs inputs)
    {
        var id = await db.ExecuteScalarAsync<long>("""
            INSERT INTO employee_payroll_tax_inputs (employee_id,client_id,financial_year,resident,reconciled_taxable_salary,reconciled_tds,
                reconciled_through,other_ordinary_income,source_reference)
            VALUES (@EmployeeId,@ClientId,@Fy,@Resident,@ReconciledTaxableSalary,@ReconciledTds,@ReconciledThrough,@OtherOrdinaryIncome,@SourceReference)
            ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id),resident=@Resident,reconciled_taxable_salary=@ReconciledTaxableSalary,
                reconciled_tds=@ReconciledTds,reconciled_through=@ReconciledThrough,other_ordinary_income=@OtherOrdinaryIncome,source_reference=@SourceReference;
            SELECT LAST_INSERT_ID();
            """, new { EmployeeId = employeeId, ClientId = clientId, Fy = fy, inputs.Resident, inputs.ReconciledTaxableSalary,
                inputs.ReconciledTds, ReconciledThrough = inputs.ReconciledThrough?.ToDateTime(TimeOnly.MinValue),
                inputs.OtherOrdinaryIncome, inputs.SourceReference }, tx);
        await db.ExecuteAsync("DELETE FROM employee_payroll_tax_hra_periods WHERE tax_input_id=@Id", new { Id = id }, tx);
        if (inputs.HraPeriods.Count > 0)
            await db.ExecuteAsync("""
                INSERT INTO employee_payroll_tax_hra_periods (tax_input_id,period_from,period_to,hra,eligible_salary,rent_paid,metro)
                VALUES (@Id,@PeriodFrom,@PeriodTo,@Hra,@EligibleSalary,@RentPaid,@Metro)
                """, inputs.HraPeriods.Select(period => new { Id = id, PeriodFrom = period.From.ToDateTime(TimeOnly.MinValue),
                    PeriodTo = period.To.ToDateTime(TimeOnly.MinValue),period.Hra,period.EligibleSalary,period.RentPaid,period.Metro }), tx);
    }

    private sealed class PayrollTaxHraPeriodRow
    {
        public DateTime PeriodFrom { get; set; }
        public DateTime PeriodTo { get; set; }
        public decimal Hra { get; set; }
        public decimal EligibleSalary { get; set; }
        public decimal RentPaid { get; set; }
        public bool Metro { get; set; }
    }
}
