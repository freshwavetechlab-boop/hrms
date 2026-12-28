using System.Data;
using Dapper;
using Microsoft.Extensions.Configuration;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public class EmployeeHardDeleteDatabaseTests
{
    [Fact]
    public async Task EmployeeBulkCleanupRequiresClientCleanupAndRosterAccessAndOnlyAllowsKnownGroups()
    {
        var actor = new AuthUser { Id = 100, IsActive = true, Permissions = ["employees.manage"] };
        Assert.Empty(EmployeeRepository.AllowedCleanupKeys(actor, 10));
        actor.Permissions.Add("settings.manage");
        Assert.DoesNotContain("adjustments", EmployeeRepository.AllowedCleanupKeys(actor, 10));
        actor.Permissions.Add("payroll.run");
        Assert.Equal(new[] { "monthly-attendance", "daily-attendance", "adjustments" }, EmployeeRepository.AllowedCleanupKeys(actor, 10));
        var repository = new EmployeeRepository(new ConfigurationBuilder().Build(), null!, null!);
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repository.PreviewEmployeeCleanupAsync(new(10, [1], "payroll"), actor, default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => repository.PreviewEmployeeCleanupAsync(new(10, [1, 1], "adjustments"), actor, default));
        actor.ClientAccessMode = "Selected";
        actor.AssignedClientIds = [10];
        Assert.Empty(EmployeeRepository.AllowedCleanupKeys(actor, 10));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repository.ApplyEmployeeCleanupAsync(new(10, [1], "adjustments"), "", actor, "", "", default));
    }

    private sealed class IsolatedMySqlAttribute : FactAttribute
    {
        public IsolatedMySqlAttribute()
        {
            if (Environment.GetEnvironmentVariable("FREVO_EMPLOYEE_DELETE_TEST_DB") is null)
                Skip = "Isolated localhost MySQL fixture required.";
        }
    }

    [IsolatedMySql]
    public async Task SingleAndBulkDeleteRemoveOwnedDataAndKeepLinkedAndOtherClientEmployees()
    {
        var settings = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("FREVO_EMPLOYEE_DELETE_TEST_DB")!);
        Assert.Equal("127.0.0.1", settings.Server);
        Assert.Equal("employee_delete_test", settings.Database);
        await using var db = new MySqlConnection(settings.ConnectionString);
        await db.OpenAsync();
        await db.ExecuteAsync("""
            CREATE TABLE employees(Id INT PRIMARY KEY, ClientId INT NOT NULL, EmployeeCode VARCHAR(50), FirstName VARCHAR(40),
                LastName VARCHAR(40), IsActive BOOLEAN NOT NULL, UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP);
            CREATE TABLE employeepersonaldetails(EmployeeId INT PRIMARY KEY);
            CREATE TABLE employee_it0002_personal_data(Id INT PRIMARY KEY, EmployeeId INT NOT NULL, ClientId INT NOT NULL);
            CREATE TABLE employee_audit_trail(Id INT PRIMARY KEY, EmployeeId INT NOT NULL);
            CREATE TABLE payruns(Id INT PRIMARY KEY, ClientId INT NOT NULL, PayPeriod CHAR(7));
            CREATE TABLE payrunemployees(Id INT PRIMARY KEY, PayRunId INT NOT NULL, EmployeeId INT NOT NULL);
            CREATE TABLE reserved_employee_link(Id INT PRIMARY KEY, OwnerId INT NOT NULL,
                FOREIGN KEY (OwnerId) REFERENCES employees(Id) ON DELETE CASCADE);
            INSERT INTO employees(Id, ClientId, EmployeeCode, FirstName, LastName, IsActive)
                VALUES(1,10,'INACTIVE','Test','One',FALSE),(2,10,'ACTIVE','Test','Two',TRUE),
                      (3,10,'PAYROLL','Test','Three',TRUE),(4,20,'OTHER','Test','Four',TRUE),
                      (5,10,'UNKNOWN_LINK','Test','Five',FALSE),(6,10,'TRANSFER','Test','Six',FALSE);
            INSERT INTO employeepersonaldetails VALUES(1),(2),(3),(4),(5),(6);
            INSERT INTO employee_it0002_personal_data VALUES(1,1,10),(2,2,10),(3,6,20);
            INSERT INTO employee_audit_trail VALUES(1,1),(2,2),(3,3),(4,4);
            INSERT INTO payruns VALUES(1,10,'2026-10');
            INSERT INTO payrunemployees VALUES(1,1,3);
            INSERT INTO reserved_employee_link VALUES(1,5);
            """);
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        { ["ConnectionStrings:Default"] = settings.ConnectionString }).Build();
        var repository = new EmployeeRepository(config, new AuthRepository(config), null!);

        Assert.True((await repository.GetDeletePreviewAsync(1, 10))!.CanDelete);
        Assert.True((await repository.DeleteAsync(1, 10)).Ok);
        Assert.Null(await repository.GetDeletePreviewAsync(1, 10));
        Assert.False((await repository.GetDeletePreviewAsync(3, 10))!.CanDelete);
        Assert.False((await repository.DeleteAsync(5, 10)).Ok);

        var bulk = await repository.PreviewBulkDeleteAsync(new(10, [2, 3, 4, 5, 6]), default);
        Assert.Equal(2, Assert.Single(bulk.Eligible).EmployeeId);
        Assert.Equal(4, bulk.Rows.Count(row => !row.CanDelete));
        var result = await repository.ConfirmBulkDeleteAsync(10, bulk.Eligible, default);
        Assert.Equal(2, Assert.Single(result.DeletedEmployeeIds));
        Assert.Equal(new[] { 3, 4, 5, 6 }, await db.QueryAsync<int>("SELECT Id FROM employees ORDER BY Id"));
        Assert.Equal(new[] { 3, 4, 5, 6 }, await db.QueryAsync<int>("SELECT EmployeeId FROM employeepersonaldetails ORDER BY EmployeeId"));
        Assert.Equal(new[] { 6 }, await db.QueryAsync<int>("SELECT EmployeeId FROM employee_it0002_personal_data"));
        Assert.Equal(new[] { 3, 4 }, await db.QueryAsync<int>("SELECT EmployeeId FROM employee_audit_trail ORDER BY EmployeeId"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM payrunemployees WHERE EmployeeId=3"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM reserved_employee_link WHERE OwnerId=5"));
        await CheckUnlinkAsync(db, repository);
    }

    private static async Task CheckUnlinkAsync(MySqlConnection db, EmployeeRepository repository)
    {
        await db.ExecuteAsync("""
            CREATE TABLE authusers(Id INT PRIMARY KEY, ClientId INT, EmployeeId INT, IsActive BOOLEAN NOT NULL);
            CREATE TABLE authsessions(UserId INT PRIMARY KEY, RevokedAt DATETIME NULL);
            CREATE TABLE employee_it0000_actions(Id INT PRIMARY KEY, EmployeeId INT NOT NULL, ClientId INT NOT NULL,
                ActionType VARCHAR(40), Status VARCHAR(40), EffectiveFrom DATE NOT NULL);
            CREATE TABLE attendance_groups(id INT PRIMARY KEY, client_id INT NOT NULL);
            CREATE TABLE attendance_group_employees(id INT PRIMARY KEY, attendance_group_id INT NOT NULL, employee_id INT NOT NULL);
            CREATE TABLE auditlogs(UserId INT, UserEmail VARCHAR(190), Action VARCHAR(100), Resource VARCHAR(80),
                Method VARCHAR(10), Path VARCHAR(240), StatusCode INT, IpAddress VARCHAR(80), UserAgent VARCHAR(500), DetailsJson JSON);
            INSERT INTO employees(Id,ClientId,EmployeeCode,FirstName,LastName,IsActive)
                VALUES(7,10,'OTHER_LINK','Test','Seven',TRUE),(8,10,'CLEANUP','Test','Eight',TRUE);
            INSERT INTO authusers VALUES(100,10,3,TRUE),(101,10,7,TRUE),(102,20,4,TRUE),(103,20,7,TRUE),(104,10,5,TRUE);
            INSERT INTO authsessions VALUES(100,NULL),(101,NULL),(102,NULL),(103,NULL),(104,NULL);
            INSERT INTO employee_it0000_actions VALUES(1,5,10,'Resign','Active','2025-01-01');
            INSERT INTO attendance_groups VALUES(10,10),(20,20);
            INSERT INTO attendance_group_employees VALUES(11,10,3),(12,10,7),(13,20,4),(14,20,3);
            INSERT INTO attendance_group_employees VALUES(16,10,8);
            """);
        var actor = new AuthUser { Id = 100, ClientId = 10, IsActive = true, Permissions = ["employees.manage", "client.users.manage", "attendance.manage"] };
        var requested = new BulkEmployeeDeletePreviewRequest(10, [3, 4, 5, 7, 8]);
        var review = await repository.PreviewBulkDeleteAsync(requested, default, actor);
        Assert.Empty(review.Eligible);
        Assert.Equal(new[] { 101, 104 }, review.Unlink.Logins.Select(link => link.Id));
        Assert.Equal(new[] { 11, 12, 16 }, review.Unlink.Attendance.Select(link => link.Id));

        var unlink = new BulkEmployeeUnlinkRequest(10, "", true, true);
        var hr = new AuthUser { Id = 999, ClientId = 10, IsActive = true, Permissions = ["employees.manage"] };
        Assert.Empty((await repository.PreviewBulkDeleteAsync(requested, default, hr)).Unlink.Logins);
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repository.ApplyBulkUnlinkAsync(unlink, review.Unlink, hr, "", "", default));
        await db.ExecuteAsync("INSERT INTO attendance_group_employees VALUES(15,10,5)");
        await Assert.ThrowsAsync<DBConcurrencyException>(() => repository.ApplyBulkUnlinkAsync(unlink, review.Unlink, actor, "", "", default));
        Assert.Equal(7, await db.ExecuteScalarAsync<int>("SELECT EmployeeId FROM authusers WHERE Id=101"));
        Assert.Null(await db.ExecuteScalarAsync<DateTime?>("SELECT RevokedAt FROM authsessions WHERE UserId=101"));
        await db.ExecuteAsync("DELETE FROM attendance_group_employees WHERE id=15");

        var applied = await repository.ApplyBulkUnlinkAsync(unlink, review.Unlink, actor, "", "", default);
        Assert.Equal(new BulkEmployeeUnlinkResult(2, 3), applied);
        Assert.Equal(5, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM authusers"));
        Assert.Equal(6, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees"));
        Assert.Equal(3, await db.ExecuteScalarAsync<int>("SELECT EmployeeId FROM authusers WHERE Id=100"));
        Assert.Equal(7, await db.ExecuteScalarAsync<int>("SELECT EmployeeId FROM authusers WHERE Id=103"));
        Assert.Null(await db.ExecuteScalarAsync<int?>("SELECT EmployeeId FROM authusers WHERE Id=101"));
        Assert.False(await db.ExecuteScalarAsync<bool>("SELECT IsActive FROM authusers WHERE Id=104"));
        Assert.Equal(new[] { 101, 104 }, await db.QueryAsync<int>("SELECT UserId FROM authsessions WHERE RevokedAt IS NOT NULL ORDER BY UserId"));
        Assert.Equal(new[] { 13, 14 }, await db.QueryAsync<int>("SELECT id FROM attendance_group_employees ORDER BY id"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM payrunemployees WHERE EmployeeId=3"));
        Assert.Equal(100, await db.ExecuteScalarAsync<int>("SELECT UserId FROM auditlogs WHERE Action='employees.bulk-unlink'"));
        var refreshed = await repository.PreviewBulkDeleteAsync(requested, default, actor);
        Assert.Equal(8, Assert.Single(refreshed.Eligible).EmployeeId);
        Assert.False(refreshed.Rows.Single(row => row.EmployeeId == 3).CanDelete);
        await Assert.ThrowsAsync<DBConcurrencyException>(() => repository.ApplyBulkUnlinkAsync(unlink, review.Unlink, actor, "", "", default));

        await db.ExecuteAsync("""
            CREATE TABLE employee_daily_attendance(id INT PRIMARY KEY, client_id INT, employee_id INT, attendance_date DATE, status VARCHAR(20));
            CREATE TABLE employee_monthly_attendance(id INT PRIMARY KEY, client_id INT, employee_id INT, attendance_month CHAR(7));
            CREATE TABLE payrolladjustments(Id INT PRIMARY KEY, ClientId INT, EmployeeId INT, PayPeriod CHAR(7),
                PayRunId INT, TravelAdvanceId INT, Status VARCHAR(30));
            INSERT INTO employee_daily_attendance VALUES (1,10,8,'2026-01-02','Present'),(2,20,4,'2026-01-03','Present'),
                (3,10,3,'2026-01-02','Present'),(4,10,7,'2026-01-02','Present');
            INSERT INTO employee_monthly_attendance VALUES (1,10,8,'2026-01');
            INSERT INTO payrolladjustments VALUES (1,10,8,'2026-01',NULL,NULL,'Approved'),(2,10,7,'2026-01',32,NULL,'Applied'),
                (3,10,7,'2026-01',NULL,18,'Approved'),(4,10,7,'2026-01',NULL,NULL,'Cancelled');
            """);
        var admin = new AuthUser { Id = 100, IsActive = true, Permissions = ["employees.manage","settings.manage","payroll.run"] };
        var daily = new EmployeeCleanupRequest(10, [3,8], "daily-attendance");
        await Assert.ThrowsAsync<DBConcurrencyException>(() => repository.PreviewEmployeeCleanupAsync(daily with { EmployeeIds = [4] }, admin, default));
        var snapshot = await repository.PreviewEmployeeCleanupAsync(daily, admin, default);
        Assert.Equal(1, snapshot.Removable);
        Assert.Equal(0, snapshot.Rows.Single(row => row.EmployeeId == 3).Removable);
        await db.ExecuteAsync("UPDATE employee_daily_attendance SET status='Absent' WHERE id=1");
        await Assert.ThrowsAsync<DBConcurrencyException>(() => repository.ApplyEmployeeCleanupAsync(daily, snapshot.Version, admin, "", "", default));
        async Task<int> Cleanup(EmployeeCleanupRequest request)
        {
            var plan = await repository.PreviewEmployeeCleanupAsync(request, admin, default);
            return await repository.ApplyEmployeeCleanupAsync(request, plan.Version, admin, "", "", default);
        }
        Assert.Equal(1, await Cleanup(daily));
        Assert.Equal(new[] {2,3,4}, await db.QueryAsync<int>("SELECT id FROM employee_daily_attendance ORDER BY id"));
        Assert.Equal(1, await Cleanup(new(10, [8], "monthly-attendance")));
        Assert.Equal(2, await Cleanup(new(10, [7,8], "adjustments")));
        Assert.Equal(new[] {2,3}, await db.QueryAsync<int>("SELECT Id FROM payrolladjustments ORDER BY Id"));
        Assert.Equal(3, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM auditlogs WHERE Action='employees.bulk-cleanup'"));
        Assert.Equal(8, Assert.Single((await repository.PreviewBulkDeleteAsync(new(10, [8]), default, admin)).Eligible).EmployeeId);
        await CheckNestedCleanupAsync(repository, db, admin);
    }

    private static async Task CheckNestedCleanupAsync(EmployeeRepository repository, MySqlConnection db, AuthUser admin)
    {
        await db.ExecuteAsync("""
            CREATE TABLE employee_tax_declaration_headers(id BIGINT PRIMARY KEY, employee_id INT, client_id INT, financial_year VARCHAR(10));
            CREATE TABLE employee_tax_declaration_lines(id BIGINT PRIMARY KEY,header_id BIGINT, amount DECIMAL(12,2));
            CREATE TABLE employee_tax_declarations(id BIGINT PRIMARY KEY,employee_id INT,client_id INT,financial_year VARCHAR(10));
            CREATE TABLE employee_tax_declaration_proofs(id BIGINT PRIMARY KEY,declaration_id BIGINT);
            CREATE TABLE ess_device_registrations(Id INT PRIMARY KEY,EmployeeId INT,ClientId INT);
            CREATE TABLE device_history(Id INT PRIMARY KEY, DeviceId INT, FOREIGN KEY(DeviceId) REFERENCES ess_device_registrations(Id) ON DELETE CASCADE);
            CREATE TABLE entity_attachments(id BIGINT PRIMARY KEY,entity_type VARCHAR(50),entity_id BIGINT,client_id INT,
                is_deleted BOOLEAN DEFAULT FALSE,is_current BOOLEAN DEFAULT TRUE,deleted_by_user_id INT,deleted_at_utc DATETIME(6));
            CREATE TABLE attachment_audit_logs(attachment_id BIGINT,client_id INT,entity_type VARCHAR(50),entity_id BIGINT,action VARCHAR(40),
                actor_user_id INT,success BOOLEAN,failure_reason VARCHAR(30),ip_address VARCHAR(80),user_agent VARCHAR(500),metadata_json JSON);
            INSERT INTO employee_tax_declaration_headers VALUES(1,8,10,'2026'),(2,8,10,'2025'),(3,7,10,'2026');
            INSERT INTO employee_tax_declaration_lines VALUES(1,1,100),(2,3,200);
            INSERT INTO employee_tax_declarations VALUES (1,8,10,'2026'),(2,8,10,'2026'),(3,8,10,'2026'),
              (4,8,10,'2026'),(5,8,10,'2026'),(6,8,10,'2026'),(7,8,10,'2026'),(8,7,10,'2026');
            INSERT INTO employee_tax_declaration_proofs VALUES (1,1),(2,8);
            INSERT INTO ess_device_registrations VALUES (1,8,10),(2,7,10),(3,4,20);
            INSERT INTO device_history VALUES(1,1),(2,2);
            INSERT INTO entity_attachments(id,entity_type,entity_id,client_id) VALUES
              (1,'TAX_DECLARATION_PROOF',1,10),(2,'EMPLOYEE',1,10),(3,'TAX_DECLARATION_PROOF',2,10);
            """);
        var roots = (await repository.PreviewBulkDeleteAsync(new(10, [8]), default, admin)).Rows.Single().Groups;
        Assert.Equal(2, roots.Single(r => r.Key == "tax-declarations").Count);
        Assert.Equal(7, roots.Single(r => r.Key == "tax-sections").Count);
        var devices = roots.Single(g => g.Label.Contains("device")).Key;
        Assert.Equal("ess-devices", devices);
        Task<EmployeeRepository.CleanupPlan> Preview(EmployeeCleanupRequest r) => repository.PreviewEmployeeCleanupAsync(r, admin, default);
        async Task Run(EmployeeCleanupRequest r, int n)
        {
            var review = await Preview(r);
            Assert.Equal(n, review.Removable);
            Assert.Equal(n, await repository.ApplyEmployeeCleanupAsync(r, review.Version, admin, "", "", default));
        }
        var headers = new EmployeeCleanupRequest(10, [8], "tax-declarations", []);
        var top = await Preview(headers);
        Assert.Equal(0, top.Removable);
        await Assert.ThrowsAsync<DBConcurrencyException>(() => repository.ApplyEmployeeCleanupAsync(headers, top.Version, admin, "", "", default));
        await Assert.ThrowsAsync<InvalidOperationException>(() => Preview(headers with { Path = ["employees.Id"] }));
        await Assert.ThrowsAsync<DBConcurrencyException>(() => Preview(headers with { EmployeeIds = [4] }));
        var lines = headers with { Path = [top.Children.Single().Key] };
        var details = await Preview(lines);
        Assert.Equal(0, details.Removable);
        await Run(headers with { Path = [..lines.Path!, details.Children.Single().Key] }, 1);
        Assert.Equal(new long[] { 2,3 }, await db.QueryAsync<long>("SELECT id FROM entity_attachments WHERE is_deleted=FALSE ORDER BY id"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_audit_logs"));
        var stale = await Preview(lines);
        await db.ExecuteAsync("UPDATE employee_tax_declaration_lines SET amount=999 WHERE id=1");
        await Assert.ThrowsAsync<DBConcurrencyException>(() => repository.ApplyEmployeeCleanupAsync(lines, stale.Version, admin, "", "", default));
        await Run(lines, 1);
        await Run(headers, 2);
        var sections = headers with { Group = "tax-sections" };
        await Run(sections with { Path = [(await Preview(sections)).Children.Single().Key] }, 1);
        await Run(sections, 7);
        var device = headers with { Group = devices };
        await Assert.ThrowsAsync<InvalidOperationException>(() => Preview(device));
        var all = headers with { Group = "all-links" };
        await Assert.ThrowsAsync<InvalidOperationException>(() => Preview(all));
        admin.Permissions.Add("security.manage");
        var registration = await Preview(device);
        Assert.Equal(0, registration.Removable);
        await Run(device with { Path = [registration.Children.Single().Key] }, 1);
        await Run(device, 1);
        Assert.Equal(8, Assert.Single((await repository.PreviewBulkDeleteAsync(new(10, [8]), default, admin)).Eligible).EmployeeId);
        Assert.Equal(2, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM ess_device_registrations"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employee_tax_declaration_proofs"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employee_tax_declaration_lines"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE Id=8"));
        await db.ExecuteAsync("""
            INSERT INTO employees(Id,ClientId,EmployeeCode,FirstName,LastName,IsActive)
                VALUES(9,10,'GROUP','Test','Nine',TRUE);
            INSERT INTO employee_tax_declaration_headers VALUES (11,8,10,'2026'),(12,8,10,'2025');
            INSERT INTO employee_tax_declaration_lines SELECT 10+n,11,100 FROM
                (SELECT 1 n UNION SELECT 2 UNION SELECT 3 UNION SELECT 4 UNION SELECT 5 UNION SELECT 6 UNION SELECT 7
                 UNION SELECT 8 UNION SELECT 9 UNION SELECT 10 UNION SELECT 11 UNION SELECT 12 UNION SELECT 13 UNION SELECT 14) t;
            INSERT INTO employee_tax_declarations VALUES (11,8,10,'2026'),(12,8,10,'2026'),(13,8,10,'2026'),
              (14,8,10,'2026'),(15,8,10,'2026'),(16,8,10,'2026'),(17,8,10,'2026');
            INSERT INTO ess_device_registrations VALUES(11,8,10);
            INSERT INTO attendance_group_employees VALUES(99,10,9);
            INSERT INTO authusers VALUES (109,10,9,TRUE);
            INSERT INTO authsessions VALUES (109,NULL);
            INSERT INTO employee_daily_attendance VALUES(21,10,9,'2026-04-03','Present');
            """);
        var one = await Preview(all);
        Assert.Equal(24, one.Removable);
        Assert.Equal(new[] { 14, 7, 2, 1 }, one.Steps.Select(s => s.Count).OrderDescending());
        Assert.True(Array.FindIndex(one.Steps, s => s.Count == 14) < Array.FindIndex(one.Steps, s => s.Count == 2));
        await Assert.ThrowsAsync<DBConcurrencyException>(() => Preview(all with { EmployeeIds = [8,4] }));
        await Assert.ThrowsAsync<InvalidOperationException>(() => Preview(all with { Path = ["unexpected"] }));
        await db.ExecuteAsync("UPDATE employee_tax_declaration_lines SET amount=200 WHERE id=11");
        await Assert.ThrowsAsync<DBConcurrencyException>(() => repository.ApplyEmployeeCleanupAsync(all, one.Version, admin, "", "", default));
        Assert.Equal(24, (await Preview(all)).Removable);
        var both = all with { EmployeeIds = [8,9] };
        var combined = await Preview(both);
        Assert.Equal(27, combined.Removable);
        Assert.Equal(2, combined.Steps.Count(s => s.Action == "unlink"));
        await db.ExecuteAsync("CREATE TRIGGER reject_cleanup BEFORE DELETE ON employee_tax_declarations FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='rollback test'");
        await Assert.ThrowsAsync<MySqlException>(() => repository.ApplyEmployeeCleanupAsync(both, combined.Version, admin, "", "", default));
        Assert.Equal(27, (await Preview(both)).Removable);
        await db.ExecuteAsync("DROP TRIGGER reject_cleanup");
        await Run(both, 27);
        Assert.Equal(0, (await Preview(both)).Removable);
        Assert.Equal(2, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE Id IN (8,9)"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM authusers WHERE Id=109 AND EmployeeId IS NULL"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM authsessions WHERE UserId=109 AND RevokedAt IS NOT NULL"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employee_tax_declaration_lines WHERE header_id=3"));
        // An employee-owned row also linked through a parent must be reviewed and removed only once.
        await db.ExecuteAsync("""
            CREATE TABLE linked_test_parent (Id INT PRIMARY KEY,EmployeeId INT,ClientId INT);
            CREATE TABLE linked_test_child (Id INT PRIMARY KEY,EmployeeId INT,ClientId INT,ParentId INT,
                FOREIGN KEY(ParentId) REFERENCES linked_test_parent(Id) ON DELETE CASCADE);
            INSERT INTO linked_test_parent VALUES(1,8,10),(2,7,10);
            INSERT INTO linked_test_child VALUES(1,8,10,1),(2,7,10,2);
            """);
        await Run(all, 2);
        Assert.Equal(0, (await Preview(all)).Removable);
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM linked_test_child WHERE EmployeeId=7"));
        await db.ExecuteAsync("""
            ALTER TABLE employees ADD ReportingManagerId INT NULL;
            UPDATE employees SET ReportingManagerId=8 WHERE Id IN (7,4);
            """);
        var reporting = headers with { Group = "reporting" };
        Assert.Equal("unlink", (await Preview(reporting)).Action);
        await Run(reporting, 1);
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE Id=7 AND ReportingManagerId IS NULL"));
        Assert.Equal(8, await db.ExecuteScalarAsync<int>("SELECT ReportingManagerId FROM employees WHERE Id=4"));
        await db.ExecuteAsync("""
            ALTER TABLE payruns ADD Status VARCHAR(20), ADD RunCode VARCHAR(40), ADD PayrollCost INT, ADD NetPay INT;
            ALTER TABLE payrunemployees ADD ClientId INT, ADD PaymentStatus VARCHAR(20), ADD PaymentDate DATE,
                ADD NetPay INT, ADD GrossPay INT, ADD IsSkipped BOOLEAN;
            CREATE TABLE modulesettings(client_id INT, ModuleCode VARCHAR(40));
            CREATE TABLE payrunemployeelines(Id INT PRIMARY KEY, PayRunId INT, PayRunEmployeeId INT);
            CREATE TABLE payroll_calculation_traces(Id INT PRIMARY KEY,PayRunId INT, EmployeeId INT);
            CREATE TABLE payroll_validation_issues(Id INT PRIMARY KEY,PayRunId INT, EmployeeId INT);
            CREATE TABLE tax_computation_snapshots(id INT PRIMARY KEY, pay_run_id INT, employee_id INT);
            CREATE TABLE payroll_reconciliation_results(PayRunId INT);
            CREATE TABLE payrun_step_logs(Id INT PRIMARY KEY AUTO_INCREMENT,PayRunId INT,EmployeeId INT,StepNumber INT,StepName VARCHAR(90),
                StartTime DATETIME,EndTime DATETIME,Status VARCHAR(20),PerformedBy VARCHAR(90),OldValueJson JSON,NewValueJson JSON);
            INSERT INTO payruns VALUES(2,10,'2026-10','Draft','D',100,100),(3,10,'2026-09','Paid','P',100,100);
            INSERT INTO payrunemployees VALUES(2,2,8,10,'Pending',NULL,100,100,FALSE),(3,3,8,10,'Paid','2026-09-30',100,100,FALSE);
            INSERT INTO payrunemployeelines VALUES(2,2,2),(3,3,3);
            INSERT INTO payrolladjustments VALUES(20,10,8,'2026-10',2,NULL,'Applied');
            """);
        var pay = headers with { Group = "payroll" };
        var payroll = await Preview(pay);
        var components = payroll.Children.Single();
        Assert.Equal(1, components.Count);
        await Run(pay with { Path = [components.Key] }, 1);
        await Run(pay, 1);
        Assert.Equal("Superseded", await db.ExecuteScalarAsync<string>("SELECT Status FROM payruns WHERE Id=2"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM payrolladjustments WHERE Id=20 AND PayRunId IS NULL AND Status='Approved'"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM payrunemployeelines WHERE Id=3"));
        Assert.Equal(0, (await Preview(pay)).Removable);
        var paidBlock = await Assert.ThrowsAsync<InvalidOperationException>(() => Preview(all));
        Assert.Contains("unpaid draft payroll", paidBlock.Message);
        await db.ExecuteAsync("""
            INSERT INTO payruns VALUES(4,10,'2026-11','Draft','D4',120,120);
            INSERT INTO payrunemployees VALUES(4,4,9,10,'Pending',NULL,120,120,FALSE);
            INSERT INTO payrunemployeelines VALUES(4,4,4);
            INSERT INTO payrolladjustments VALUES(21,10,9,'2026-11',4,NULL,'Applied');
            INSERT INTO employee_daily_attendance VALUES(22,10,9,'2026-11-01','Present');
            INSERT INTO payroll_calculation_traces VALUES(4,4,9);
            """);
        await Assert.ThrowsAsync<InvalidOperationException>(() => Preview(both));
        await Run(all with { EmployeeIds = [9] }, 5);
        Assert.Equal("Superseded", await db.ExecuteScalarAsync<string>("SELECT Status FROM payruns WHERE Id=4"));
        Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM payrolladjustments WHERE Id=21"));
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM payrunemployees WHERE Id=3"));
    }
}
