using System.Text;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public static partial class PayrollDataTableStore
{
    // Keep the same current-bank override, salary and personal JSON rules on both sides of a save.
    internal static async Task<Employee?> ReadBulkEmployeeAsync(MySqlConnection db, MySqlTransaction tx, int id)
    {
        const string sql = "SELECT * FROM employees WHERE Id=@id;" + EmployeeSalaryReadSql + ";"
            + EmployeePersonalReadSql + ";" + EmployeePaymentReadSql;
        using var results = await db.QueryMultipleAsync(sql, new { id, ids = new[] { id } }, tx);
        var employees = (await results.ReadAsync<Employee>()).AsList();
        ApplySalaryRows(employees, await results.ReadAsync<EmployeeSalaryComponentRow>());
        var personal = (await results.ReadAsync<EmployeePersonalRow>()).ToDictionary(row => row.EmployeeId);
        var payment = (await results.ReadAsync<EmployeePaymentRow>()).ToDictionary(row => row.EmployeeId);
        ApplyPersonalAndPayment(employees, personal, payment);
        return employees.SingleOrDefault();
    }

    // Keep every statement on the employee transaction. A failed batch is rolled
    // back by the same caller that records row exceptions for individual saves.
    private static async Task SaveBulkEmployeeDetailsAsync(MySqlConnection db, MySqlTransaction tx, int employeeId,
        Dictionary<string, decimal> salary, EmployeePersonalDetails personal, EmployeePaymentDetails payment)
    {
        var written = 0;
        foreach (var part in salary.Chunk(100).DefaultIfEmpty([]))
        {
            var codes = new string?[part.Length];
            if (part.Length > 0)
            {
                var lookup = BulkSalaryCodeLookup(part);
                using var results = await db.QueryMultipleAsync(lookup.Sql, lookup.Args, tx);
                for (var i = 0; i < part.Length; i++)
                    codes[i] = await results.ReadFirstOrDefaultAsync<string?>();
            }
            var command = BulkEmployeeDetailsWrite(employeeId, personal, payment, part, codes,
                first: written == 0, last: written + part.Length == salary.Count);
            await db.ExecuteAsync(command.Sql, command.Args, tx);
            written += part.Length;
        }
    }

    // Use separate SELECT result sets in one request to preserve MySQL's exact
    // ID-or-code comparison, including collation, numeric strings and missing codes.
    internal static (string Sql, DynamicParameters Args) BulkSalaryCodeLookup(KeyValuePair<string, decimal>[] part)
    {
        var args = new DynamicParameters();
        var sql = new StringBuilder();
        for (var i = 0; i < part.Length; i++)
        {
            args.Add($"Key{i}", part[i].Key);
            sql.Append($"SELECT Code FROM salarycomponents WHERE Id=@Key{i} OR Code=@Key{i} LIMIT 1;");
        }
        return (sql.ToString(), args);
    }

    internal static (string Sql, DynamicParameters Args) BulkEmployeeDetailsWrite(int employeeId,
        EmployeePersonalDetails personal, EmployeePaymentDetails payment, KeyValuePair<string, decimal>[] part,
        string?[] codes, bool first, bool last)
    {
        var args = new DynamicParameters();
        args.Add("EmployeeId", employeeId);
        var sql = new StringBuilder();
        if (first) sql.Append("DELETE FROM employeesalarycomponents WHERE EmployeeId=@EmployeeId;");
        if (part.Length > 0)
        {
            sql.Append("INSERT INTO employeesalarycomponents (EmployeeId,ComponentId,ComponentCode,Amount) VALUES ");
            for (var i = 0; i < part.Length; i++)
            {
                args.Add($"Key{i}", part[i].Key);
                args.Add($"Code{i}", codes[i] ?? part[i].Key);
                args.Add($"Amount{i}", part[i].Value);
                if (i != 0) sql.Append(',');
                sql.Append($"(@EmployeeId,@Key{i},@Code{i},@Amount{i})");
            }
            sql.Append(" ON DUPLICATE KEY UPDATE ComponentCode=VALUES(ComponentCode),Amount=VALUES(Amount);");
        }
        if (last)
        {
            args.AddDynamicParams(personal);
            args.AddDynamicParams(payment);
            sql.Append(EmployeePersonalSql).Append(';').Append(EmployeePaymentSql);
        }
        return (sql.ToString(), args);
    }
}
