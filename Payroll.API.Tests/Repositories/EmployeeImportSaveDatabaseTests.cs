using Dapper;
using Microsoft.Extensions.Configuration;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using static Payroll.API.Repositories.EmployeeRepository;

namespace Payroll.API.Tests.Repositories;

public sealed partial class EmployeeBulkSalaryInputDatabaseTests
{
    [SyntheticMySqlFact]
    public Task Bulk_progress_publishes_three_commits_while_the_fourth_is_waiting() => WithDatabaseAsync(async connection =>
    {
        await using var db = new MySqlConnection(connection);
        await db.OpenAsync();
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:Default"] = connection }).Build();
        var repository = await InitializeRepositoryAsync(db, config);
        await db.ExecuteAsync("""
            CREATE TABLE attendance_groups(id INT PRIMARY KEY,client_id INT,is_active BOOL,work_location_id INT,department VARCHAR(50),designation VARCHAR(50));
            CREATE TABLE attendance_group_employees(attendance_group_id INT,employee_id INT,PRIMARY KEY(attendance_group_id,employee_id));
            INSERT INTO worklocations(Id,Name,ClientId) VALUES(5,'Test site',42);
            INSERT INTO attendance_groups VALUES(1,42,1,5,'All','All');
            CREATE TABLE excel_payroll_setup_imports(id CHAR(32),client_id INT,status VARCHAR(20),result_json JSON);
            INSERT INTO excel_payroll_setup_imports VALUES('test',42,'Applied','{"attendanceGroupId":1,"employeeIds":[201]}');
            CREATE TABLE test_row_gate(Id INT PRIMARY KEY, waiting INT);
            INSERT INTO test_row_gate VALUES(1,0);
            """);
        await db.ExecuteAsync("""
            CREATE TRIGGER wait_for_checkpoint BEFORE INSERT ON employees FOR EACH ROW
            BEGIN
              IF NEW.EmployeeCode='SYN04' THEN UPDATE test_row_gate SET waiting=1 WHERE Id=1; END IF;
            END
            """);
        var file = Workbook([["Employee Code","First Name","Work Location Id","Date Of Joining"],
            .. Enumerable.Range(1,30).Select(i => new[] {$"SYN{i:D2}", $"Person{i}", "5", "2026-10-01"})]);
        var review = await repository.PreflightImportCsvAsync(42, file, "insert");
        Assert.True(review.CanImport);
        await using var gate = new MySqlConnection(connection);
        await gate.OpenAsync();
        await using var blocked = await gate.BeginTransactionAsync();
        await gate.ExecuteAsync("UPDATE test_row_gate SET waiting=2 WHERE Id=1", transaction: blocked);
        var job = await repository.StartImportCsvJobAsync(42, file, "insert", review.ReviewToken, "[]", requestedByUserId: 17);
        async Task<(string State,int Completed,int Inserted)> WaitFor(bool finish)
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            while (true)
            {
                var current = await db.QuerySingleAsync<(string State,int Completed,int Inserted)>(
                    "SELECT State,CompletedRows,InsertedRows FROM employee_import_jobs WHERE JobId=@id", new { id = job.JobId.ToString() });
                if (current.State is "Failed" or "Completed" || !finish && current.Completed > 0) return current;
                await Task.Delay(100, timeout.Token);
            }
        }
        var partial = await WaitFor(false);
        // While the next transaction waits, change the membership source. Later
        // rows must use the new settings even though this is the same upload.
        await db.ExecuteAsync("UPDATE excel_payroll_setup_imports SET status='Draft' WHERE id='test'");
        await blocked.CommitAsync();
        var finished = await WaitFor(true);
        Assert.Equal(("Processing",3,3), partial);
        Assert.Equal(("Completed",30,30), finished);
        Assert.Equal(26, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_group_employees"));
    });

    [SyntheticMySqlFact]
    public Task Bulk_recheck_preserves_identity_normalization_and_current_bank_precedence() => WithDatabaseAsync(async connection =>
    {
        await using var db = new MySqlConnection(connection);
        await db.OpenAsync();
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:Default"] = connection }).Build();
        await InitializeRepositoryAsync(db, config);
        await db.ExecuteAsync("""
            UPDATE employees SET EmployeeCode=' Test-1 ',WorkEmail='One@test.invalid' WHERE Id=201;
            UPDATE employees SET WorkEmail='Two@test.invalid' WHERE Id=202;
            INSERT INTO employeepersonaldetails(EmployeeId,Mobile,PanNumber,AadhaarNumber)
              VALUES (201,'+91 90000-11223','aaaaa-1234-a','1234 5678 9012');
            INSERT INTO employee_it0009_bank_details(EmployeeId,Status,BankAccountNo)
              VALUES (201,'Active','11111111'),(201,'Active','0099-1177'),(202,'Active','45672300');
            INSERT INTO employeepaymentdetails(EmployeeId,BankAccountNo) VALUES(202,'');
            """);
        await using var tx = await db.BeginTransactionAsync();
        var current = await ReadExcelPayrollIdentitySnapshotAsync(db, tx, 42);
        var employee = new Employee { ClientId = 42, EmployeeCode = "unmatched", FirstName = "New" };
        async Task Compare()
        {
            var keys = ImportIdentityKeys(employee)!;
            var subset = await ReadImportIdentityCandidatesAsync(db, tx, keys);
            var all = ExcelPayrollIdentityRows([employee], current).Single();
            var narrowed = ExcelPayrollIdentityRows([employee], subset).Single();
            Assert.Equal(all.MatchedEmployeeId, narrowed.MatchedEmployeeId);
            Assert.Equal(all.MatchStatus, narrowed.MatchStatus);
            Assert.Equal(all.BlockingReasons.Count, narrowed.BlockingReasons.Count);
            Assert.Equal(all.MatchReasons, narrowed.MatchReasons);
        }
        await Compare();
        employee.EmployeeCode = "TEST-1"; await Compare();
        employee.EmployeeCode = "unmatched"; employee.WorkEmail = "one@test.invalid"; await Compare();
        employee.WorkEmail = ""; employee.PersonalDetails.Mobile = "9000011223"; await Compare();
        employee.PersonalDetails.Mobile = ""; employee.PersonalDetails.AadhaarNumber = "123456789012"; await Compare();
        employee.PersonalDetails.AadhaarNumber = ""; employee.PersonalDetails.PanNumber = "AAAAA1234A"; await Compare();
        employee.PersonalDetails.PanNumber = "";
        foreach (var bank in new[] { "00991177", "11111111", "45672300", "1.2345E+08" })
        {
            employee.PaymentDetails.BankAccountNo = bank;
            await Compare();
        }
        employee.PaymentDetails.BankAccountNo = "00991177"; employee.WorkEmail = "two@test.invalid"; await Compare();
        employee.EmployeeCode = ""; Assert.Null(ImportIdentityKeys(employee));
        employee.EmployeeCode = "टेस्ट01"; Assert.Null(ImportIdentityKeys(employee));
    });

    [SyntheticMySqlFact]
    public Task Bulk_400_hires_preserve_late_conflicts_row_rollback_audit_and_attendance() => WithDatabaseAsync(async connection =>
    {
        await using var db = new MySqlConnection(connection);
        await db.OpenAsync();
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["ConnectionStrings:Default"] = connection }).Build();
        var repository = await InitializeRepositoryAsync(db, config);
        await db.ExecuteAsync("""
            CREATE TABLE attendance_groups(id INT PRIMARY KEY,client_id INT,is_active BOOL,work_location_id INT,department VARCHAR(50),designation VARCHAR(50));
            CREATE TABLE attendance_group_employees(attendance_group_id INT,employee_id INT,PRIMARY KEY(attendance_group_id,employee_id));
            INSERT INTO worklocations(Id,Name,ClientId) VALUES(5,'Test site',42);
            INSERT INTO attendance_groups VALUES(1,42,1,5,'All','Gardener'),(2,42,1,0,'All','All'),(3,42,1,5,'All','Other');
            CREATE TABLE excel_payroll_setup_imports(id CHAR(32),client_id INT,status VARCHAR(20),result_json JSON);
            INSERT INTO excel_payroll_setup_imports VALUES('source',42,'Applied','{"attendanceGroupId":2,"employeeIds":[201]}');
            """);
        // Simulate a late row error after base employee and personal data have been written.
        await db.ExecuteAsync("""
            CREATE TRIGGER reject_test_row BEFORE INSERT ON employee_it0002_personal_data FOR EACH ROW
            BEGIN
              IF NEW.FirstName='RejectMe' THEN SIGNAL SQLSTATE '22001' SET MYSQL_ERRNO=1406, MESSAGE_TEXT='Synthetic row error'; END IF;
            END
            """);
        var rows = Enumerable.Range(1,400).Select(i => new[] { $"SYN{i:D4}", i == 205 ? "RejectMe" : $"Employee{i}",
            $"person{i}@test.invalid", "Gardener", "5", "2026-10-01" });
        var file = Workbook([["Employee Code","First Name","Work Email","Designation","Work Location Id","Date Of Joining"], ..rows]);
        var access = new ImportMasterAccess(17, true, true, false);
        var first = await repository.PreflightImportCsvAsync(42, file, "insert", masterAccess: access, masterApprovals: "review");
        var master = Assert.Single(first.MasterReview!.Groups);
        Assert.Equal(400, master.Rows.Count);
        var review = await repository.PreflightImportCsvAsync(42, file, "insert", masterAccess: access, masterApprovals: master.Key);
        Assert.Null(review.MasterReview);
        Assert.True(review.CanImport);
        await db.ExecuteAsync("UPDATE employees SET WorkEmail='PERSON13@test.invalid' WHERE Id=201");
        var saved = await repository.ImportCsvAsync(42, file, "insert", review.ReviewToken, "[]", requestedByUserId: 17, masterAccess: access);
        Assert.True(saved.Inserted == 398, string.Join(" | ",saved.Errors.Take(3)));
        Assert.Equal(2, saved.Errors.Count);
        Assert.Contains(saved.Errors, error => error.Contains("row 14:"));
        Assert.Contains(saved.Errors, error => error.Contains("row 206:"));
        Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE EmployeeCode IN ('SYN0013','SYN0205')"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM dropdownmasters WHERE Type='Designation' AND Value='Gardener' AND IsActive"));
        Assert.Equal(398, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_group_employees WHERE attendance_group_id=1"));
        Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attendance_group_employees WHERE attendance_group_id<>1"));
        Assert.Equal(398, await db.ExecuteScalarAsync<int>("SELECT COUNT(DISTINCT EmployeeId) FROM employee_audit_trail WHERE EmployeeCode LIKE 'SYN%'"));
        Assert.Equal(398, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employee_it0000_actions WHERE CreatedBy='Bulk Upload'"));
    });
}
