using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class EmployeeRepository
{
    // One instance per workbook. Attendance groups themselves are always matched
    // against live rows. Reuse the Excel memberships only while their source is unchanged.
    private sealed class BulkSaveContext(int clientId)
    {
        private bool? hasBridge;
        private List<(string Id, string Digest)> sources = [];
        private List<ExcelPayrollPolicyCohort> memberships = [];

        public async Task<List<ExcelPayrollPolicyCohort>> ReadMembershipsAsync(MySqlConnection db, MySqlTransaction tx, int[] clients)
        {
            if (clients.Length != 1 || clients[0] != clientId)
                return await ReadExcelPayrollPolicyCohortsAsync(db, tx, clients);
            hasBridge ??= await HasExcelPolicyBridgeAsync(db, tx);
            if (!hasBridge.Value) return [];
            var current = (await db.QueryAsync<(string Id, string Digest)>("""
                SELECT id, SHA2(CAST(JSON_ARRAY(JSON_EXTRACT(result_json,'$.attendanceGroupId'),
                    JSON_EXTRACT(result_json,'$.employeeIds'),JSON_EXTRACT(result_json,'$.attendanceAssignments')) AS CHAR),256)
                FROM excel_payroll_setup_imports WHERE client_id=@clientId AND status='Applied' ORDER BY id
                """, new { clientId }, tx)).AsList();
            if (!sources.SequenceEqual(current))
            {
                memberships = current.Count == 0 ? [] : await ReadExcelPayrollPolicyCohortsAsync(db, tx, clients, bridgeAvailable: true);
                sources = current;
            }
            return memberships;
        }
    }

    // The lock is reacquired after every commit. An earlier preview (or even the
    // last row) cannot establish that a phone or bank account is still unused.
    private async Task<EmployeeImportPreflightRow> CheckLockedImportIdentityAsync(
        MySqlConnection db, MySqlTransaction tx, Employee employee)
    {
        var keys = ImportIdentityKeys(employee);
        // The recruitment identity sheet has no address. Name-only review is
        // relevant for a missing code. Keep that and Unicode case folding on
        // the full path instead of approximating them in a database collation.
        if (keys == null) return (await PreviewRecruitmentAsync(employee, db, tx)).Rows.Single();
        var candidates = await ReadImportIdentityCandidatesAsync(db, tx, keys);
        var review = await BuildImportPreflightAsync(employee.ClientId, RecruitmentIdentityWorkbook([employee]),
            UpsertImportMode, db, tx, validateConfigured: false, lockedCandidates: candidates);
        return review.Rows.Single();
    }

    internal sealed record ImportKeys(int ClientId, string Code, string Email, string Mobile, string Aadhaar, string Pan, string Bank);

    internal static ImportKeys? ImportIdentityKeys(Employee employee)
    {
        var keys = new ImportKeys(employee.ClientId, NormalizeCode(employee.EmployeeCode),
            employee.WorkEmail.Trim().ToLowerInvariant(), NormalizeMobile(employee.PersonalDetails.Mobile),
            NormalizeAadhaar(employee.PersonalDetails.AadhaarNumber), NormalizePan(employee.PersonalDetails.PanNumber),
            NormalizeBankAccount(employee.PaymentDetails.BankAccountNo));
        return keys.Code.Length == 0 || new[] { keys.Code, keys.Email, keys.Mobile, keys.Aadhaar, keys.Pan, keys.Bank }
            .Any(key => key.Any(c => !char.IsAscii(c))) ? null : keys;
    }

    // SQL only narrows the candidates. Include non-ASCII/legacy values for the
    // original .NET normalization and never use a SQL match as a final decision.
    // A present, empty payment row takes precedence over active IT0009.
    internal static async Task<List<Employee>> ReadImportIdentityCandidatesAsync(MySqlConnection db, MySqlTransaction tx, ImportKeys keys)
    {
        const string sql = """
            SELECT Id,EmployeeCode,FirstName,LastName,WorkEmail,Mobile,AadhaarNumber,PanNumber,BankAccountNo
            FROM (
                SELECT e.Id,e.EmployeeCode,e.FirstName,e.LastName,e.WorkEmail,p.Mobile,p.AadhaarNumber,p.PanNumber,
                    CASE WHEN b.EmployeeId IS NOT NULL THEN b.BankAccountNo
                         WHEN @Bank<>'' THEN (SELECT t.BankAccountNo FROM employee_it0009_bank_details t
                            WHERE t.EmployeeId=e.Id AND t.Status='Active' ORDER BY t.Id DESC LIMIT 1) END BankAccountNo
                FROM employees e
                LEFT JOIN employeepersonaldetails p ON p.EmployeeId=e.Id
                LEFT JOIN employeepaymentdetails b ON b.EmployeeId=e.Id
                WHERE e.ClientId=@ClientId
            ) current_employee
            WHERE UPPER(TRIM(EmployeeCode))=@Code OR EmployeeCode REGEXP '[^ -~]'
               OR (@Email<>'' AND (LOWER(TRIM(WorkEmail))=@Email OR WorkEmail REGEXP '[^ -~]'))
               OR (@Mobile<>'' AND (RIGHT(REGEXP_REPLACE(Mobile,'[^0-9]',''),10)=@Mobile OR Mobile REGEXP '[^ -~]'))
               OR (@Aadhaar<>'' AND (REGEXP_REPLACE(AadhaarNumber,'[^0-9]','')=@Aadhaar OR AadhaarNumber REGEXP '[^ -~]'))
               OR (@Pan<>'' AND (UPPER(REGEXP_REPLACE(PanNumber,'[^a-zA-Z0-9]',''))=@Pan OR PanNumber REGEXP '[^ -~]'))
               OR (@Bank<>'' AND (UPPER(REGEXP_REPLACE(BankAccountNo,'[^a-zA-Z0-9]',''))=@Bank OR BankAccountNo REGEXP '[^ -~]'))
            """;
        var rows = await db.QueryAsync<(int Id, string EmployeeCode, string First, string Last, string Email,
            string Mobile, string Aadhaar, string Pan, string Bank)>(sql, keys, tx);
        return rows.Select(r => new Employee {
            Id = r.Id, ClientId = keys.ClientId, EmployeeCode = r.EmployeeCode, FirstName = r.First, LastName = r.Last,
            WorkEmail = r.Email ?? "", PersonalDetails = new() { Mobile = r.Mobile ?? "", AadhaarNumber = r.Aadhaar ?? "", PanNumber = r.Pan ?? "" },
            PaymentDetails = new() { BankAccountNo = r.Bank ?? "" }
        }).ToList();
    }
}
