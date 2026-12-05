using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    private const string ReconciliationGl = "GL debit equals GL credit";
    private const string ReconciliationAttendance = "Attendance payable days within period";
    private const string ReconciliationRunNet = "Run net total equals employee net totals";
    private const string ReconciliationRunGross = "Gross earnings equals sum of earnings";
    private const string ReconciliationNetEmployeePrefix = "Net salary - ";
    private const string ReconciliationTdsEmployeePrefix = "TDS projection - employee ";
    private const string ReconciliationWithholdingEmployeePrefix = "TDS reviewed withholding - employee ";

    private sealed record StatutoryReconciliationCheck(string Label, string[] Codes, string[] Types)
    {
        public string Name => Label + " snapshot equals stored lines";
        public bool Matches(StatutoryLineTotal line) => Codes.Contains(line.ComponentCode, StringComparer.OrdinalIgnoreCase)
            || Types.Contains(line.StatutoryType, StringComparer.OrdinalIgnoreCase);
    }

    private static readonly StatutoryReconciliationCheck[] StatutoryReconciliationChecks =
    [
        new("PF employee", ["PF", "EPF"], ["PF Employee"]),
        new("PF employer", ["EPF_ER", "PF_ER", "PF_EMPLOYER"], ["PF Employer"]),
        new("EPS", ["EPS"], ["EPS"]),
        new("VPF", ["VPF"], ["VPF"]),
        new("ESI employee", ["ESIC", "ESI"], ["ESI Employee"]),
        new("ESI employer", ["ESIC_ER", "ESI_ER"], ["ESI Employer"]),
        new("PT/LWF/WC", ["PT_LWF_WC", "PT", "LWF", "WC"], ["Professional Tax", "LWF Employee", "LWF Employer", "Workmen Compensation"]),
        new("TDS", ["TDS"], ["TDS"])
    ];

    internal sealed record ReconciliationStoredLine(int PayRunEmployeeId, string ComponentCode, string StatutoryType, decimal Amount);

    private static async Task<Dictionary<int, int>> ReadReconciliationEmployeeDivisorsAsync(
        MySqlConnection connection, MySqlTransaction transaction, int payRunId) =>
        (await connection.QueryAsync<(int EmployeeId, int Days)>(@"SELECT EmployeeId,
MAX(CAST(JSON_UNQUOTE(JSON_EXTRACT(InputJson,'$.TotalWorkingDays')) AS UNSIGNED)) Days
FROM payroll_calculation_traces WHERE PayRunId=@PayRunId GROUP BY EmployeeId", new { PayRunId = payRunId }, transaction))
        .ToDictionary(row => row.EmployeeId, row => row.Days);

    private static bool ReconciliationInvalidPayable(PayRunEmployee employee, int clientId, string period, int days) =>
        employee.PayableDays < 0 || employee.PayableDays > days
            && !HasReviewedExtraDutySnapshot(employee.DetailsJson, clientId, employee.EmployeeId, period, days, employee.PayableDays);

    private static async Task AddSavedReconciliationAttributionAsync(MySqlConnection connection, MySqlTransaction transaction,
        PayRun run, List<PayrollReconciliationResult> results)
    {
        var failed = results.Where(result => result.Status != "Passed").ToArray();
        if (failed.Length == 0) return;
        var employees = (await connection.QueryAsync<PayRunEmployee>("""
            SELECT Id, EmployeeId, EmployeeCode, EmployeeName, IsSkipped, PayableDays, GrossPay, NetPay,
                   StatutoryDeductions, OneTimeEarnings, OneTimeDeductions, CAST(DetailsJson AS CHAR) DetailsJson
            FROM payrunemployees WHERE PayRunId=@Id
            """, new { run.Id }, transaction)).AsList();
        var divisors = failed.Any(result => result.CheckName == ReconciliationAttendance)
            ? await ReadReconciliationEmployeeDivisorsAsync(connection, transaction, run.Id) : new Dictionary<int, int>();
        var readStatutoryLines = failed.Any(result => StatutoryReconciliationChecks.Any(check => check.Name == result.CheckName));
        var lines = readStatutoryLines ? (await connection.QueryAsync<ReconciliationStoredLine>("""
            SELECT l.PayRunEmployeeId, l.ComponentCode, COALESCE(l.StatutoryType, 'None') StatutoryType,
                   COALESCE(SUM(l.Amount), 0) Amount
            FROM payrunemployeelines l JOIN payrunemployees p ON p.Id=l.PayRunEmployeeId AND p.PayRunId=l.PayRunId
            WHERE l.PayRunId=@Id AND p.IsSkipped=FALSE
            GROUP BY l.PayRunEmployeeId, l.ComponentCode, l.StatutoryType
            """, new { run.Id }, transaction)).AsList() : [];
        AttributeSavedReconciliation(run, employees, failed, divisors, lines);
    }

    internal static void AttributeSavedReconciliation(PayRun run, IReadOnlyList<PayRunEmployee> employees,
        IReadOnlyList<PayrollReconciliationResult> failed, IReadOnlyDictionary<int, int> divisors,
        IReadOnlyList<ReconciliationStoredLine> storedLines)
    {
        var included = employees.Where(employee => !employee.IsSkipped).ToArray();
        var includedById = included.ToDictionary(employee => employee.EmployeeId);
        var stored = storedLines.ToLookup(line => line.PayRunEmployeeId,
            line => new StatutoryLineTotal(line.ComponentCode, line.StatutoryType, line.Amount));
        var snapshot = failed.Any(result => StatutoryReconciliationChecks.Any(check => check.Name == result.CheckName))
            ? included.ToDictionary(employee => employee.Id, employee => ReadStatutoryReconciliationSnapshot(employee.DetailsJson)) : null;
        foreach (var result in failed)
        {
            List<PayrollReconciliationEmployee> affected = [];
            if (result.CheckName == ReconciliationGl)
            {
                foreach (var employee in included)
                {
                    var debit = employee.GrossPay + employee.OneTimeEarnings;
                    var deductions = employee.StatutoryDeductions + employee.OneTimeDeductions;
                    var credit = employee.NetPay + deductions;
                    if (credit == debit) continue;
                    var reason = employee.NetPay == 0 && deductions > debit
                        ? "Saved deductions exceed gross earnings and saved net pay was floored at zero."
                        : "Saved gross earnings differ from saved net pay plus deductions.";
                    affected.Add(ReconciliationEmployee(employee, debit, credit, "Amount", reason));
                }
            }
            else if (result.CheckName == ReconciliationAttendance)
            {
                foreach (var employee in included)
                {
                    var days = divisors.GetValueOrDefault(employee.EmployeeId, run.TotalWorkingDays);
                    if (!ReconciliationInvalidPayable(employee, run.ClientId, run.PayPeriod, days)) continue;
                    var negative = employee.PayableDays < 0;
                    affected.Add(ReconciliationEmployee(employee, negative ? 0 : days, employee.PayableDays, "Days", negative
                        ? "Saved payable days are below zero." : "Saved payable days exceed this employee's payroll divisor."));
                }
            }
            else if (snapshot is not null && StatutoryReconciliationChecks.FirstOrDefault(check => check.Name == result.CheckName) is { } statutory)
            {
                foreach (var employee in included)
                {
                    if (snapshot[employee.Id] is not { } expectedLines) continue;
                    var expected = expectedLines.Where(statutory.Matches).Sum(line => line.Amount);
                    var actual = stored[employee.Id].Where(statutory.Matches).Sum(line => line.Amount);
                    if (expected != actual) affected.Add(ReconciliationEmployee(employee, expected, actual, "Amount",
                        $"Saved {statutory.Label} calculation differs from the stored payroll component lines."));
                }
            }
            else if (result.CheckName is ReconciliationRunNet or ReconciliationRunGross)
            {
                decimal FromEmployee(PayRunEmployee employee) => result.CheckName == ReconciliationRunNet
                    ? employee.NetPay : employee.GrossPay + employee.OneTimeEarnings;
                // Only assign a run-header discrepancy if the kept and skipped totals explain both saved sides.
                if (decimal.Round(included.Sum(FromEmployee), 2) == result.ExpectedAmount
                    && decimal.Round(employees.Sum(FromEmployee), 2) == result.ActualAmount)
                    affected.AddRange(employees.Where(employee => employee.IsSkipped && FromEmployee(employee) != 0)
                        .Select(employee => ReconciliationEmployee(employee, 0, FromEmployee(employee), "Amount",
                            "This skipped employee amount contributes to the saved run total difference.")));
            }
            else if (ReconciliationSavedEmployee(result, includedById) is { } employee)
            {
                var reason = result.CheckName.StartsWith(ReconciliationTdsEmployeePrefix, StringComparison.Ordinal)
                    ? "Saved TDS projection differs from the stored TDS deduction."
                    : result.CheckName.StartsWith(ReconciliationWithholdingEmployeePrefix, StringComparison.Ordinal)
                        ? "Saved reviewed TDS withholding differs from the stored TDS deduction."
                        : "Saved employee net pay differs from the expected gross less deductions.";
                affected.Add(ReconciliationEmployee(employee, result.ExpectedAmount, result.ActualAmount, "Amount", reason, result.DifferenceAmount));
            }

            if (affected.Count > 0)
            {
                result.AffectedEmployees = affected.OrderByDescending(row => Math.Abs(row.DifferenceAmount))
                    .ThenBy(row => row.EmployeeCode, StringComparer.OrdinalIgnoreCase).ThenBy(row => row.EmployeeId).ToArray();
                var contribution = result.CheckName == ReconciliationAttendance ? affected.Count : affected.Sum(row => row.DifferenceAmount);
                if (contribution != result.DifferenceAmount)
                    result.AttributionNote = "The saved employee amounts do not fully reconcile to the recorded run difference.";
            }
            else result.AttributionNote = "The saved records do not identify a specific employee for this difference.";
        }
    }

    private static PayRunEmployee? ReconciliationSavedEmployee(PayrollReconciliationResult result, IReadOnlyDictionary<int, PayRunEmployee> included)
    {
        var name = result.CheckName;
        var net = name.StartsWith(ReconciliationNetEmployeePrefix, StringComparison.Ordinal);
        var tdsPrefix = name.StartsWith(ReconciliationTdsEmployeePrefix, StringComparison.Ordinal) ? ReconciliationTdsEmployeePrefix
            : name.StartsWith(ReconciliationWithholdingEmployeePrefix, StringComparison.Ordinal) ? ReconciliationWithholdingEmployeePrefix : null;
        if (!net && tdsPrefix is null) return null;
        try
        {
            using var doc = JsonDocument.Parse(result.DetailsJson);
            if (doc.RootElement.ValueKind == JsonValueKind.Object && int.TryParse(Text(doc.RootElement, "EmployeeId"),
                NumberStyles.None, CultureInfo.InvariantCulture, out var id)) return included.GetValueOrDefault(id);
        }
        catch (JsonException) { }
        if (tdsPrefix is not null && int.TryParse(name[tdsPrefix.Length..], NumberStyles.None, CultureInfo.InvariantCulture, out var tdsId))
            return included.GetValueOrDefault(tdsId);
        return net ? included.Values.FirstOrDefault(employee => employee.EmployeeCode == name[ReconciliationNetEmployeePrefix.Length..]) : null;
    }

    private static StatutoryLineTotal[]? ReadStatutoryReconciliationSnapshot(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != JsonValueKind.Array || doc.RootElement.EnumerateArray().Any(line => line.ValueKind != JsonValueKind.Object)) return null;
            return doc.RootElement.EnumerateArray().Select(line => new StatutoryLineTotal(Text(line, "Id"), Text(line, "StatutoryType", "None"),
                NumberFrom(Text(line, "amount")))).ToArray();
        }
        catch (JsonException) { return null; }
    }

    private static PayrollReconciliationEmployee ReconciliationEmployee(PayRunEmployee employee, decimal expected, decimal actual,
        string unit, string reason, decimal? savedDifference = null) => new(employee.EmployeeId, employee.EmployeeCode, employee.EmployeeName,
            decimal.Round(expected, 2), decimal.Round(actual, 2), savedDifference ?? decimal.Round(actual - expected, 2), unit, reason);
}
