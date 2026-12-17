using Dapper;
using Microsoft.Extensions.Configuration;
using MySqlConnector;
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
    }
}
