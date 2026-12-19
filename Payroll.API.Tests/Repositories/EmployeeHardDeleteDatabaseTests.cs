using System.Data;
using Dapper;
using Microsoft.Extensions.Configuration;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public class EmployeeHardDeleteDatabaseTests
{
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
    }
}
