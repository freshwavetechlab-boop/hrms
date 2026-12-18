using Dapper;
using Microsoft.Extensions.Configuration;
using MySqlConnector;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public class ClientCleanupDatabaseTests
{
    private sealed class IsolatedMySqlAttribute : FactAttribute
    {
        public IsolatedMySqlAttribute()
        {
            if (Environment.GetEnvironmentVariable("FREVO_CLIENT_CLEANUP_TEST_DB") is null)
                Skip = "Isolated localhost MySQL fixture required.";
        }
    }

    [IsolatedMySql]
    public async Task CleanupDeletesOnlyOneReviewedGroupAtATimeAndPreservesTheOtherClient()
    {
        var settings = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("FREVO_CLIENT_CLEANUP_TEST_DB")!);
        Assert.Equal("127.0.0.1", settings.Server);
        Assert.Equal("client_cleanup_test", settings.Database);
        await using var db = new MySqlConnection(settings.ConnectionString);
        await db.OpenAsync();
        await db.ExecuteAsync("""
            CREATE TABLE clients(Id INT PRIMARY KEY, Name VARCHAR(80), Code VARCHAR(80));
            CREATE TABLE worklocations(Id INT PRIMARY KEY, ClientId INT NOT NULL, Name VARCHAR(80));
            CREATE TABLE employees(Id INT PRIMARY KEY, ClientId INT NOT NULL, WorkLocationId INT NOT NULL, EmployeeCode VARCHAR(80));
            CREATE TABLE employee_audit_trail(Id INT PRIMARY KEY, EmployeeId INT NOT NULL);
            CREATE TABLE payruns(Id INT PRIMARY KEY, ClientId INT NOT NULL, Status VARCHAR(40));
            CREATE TABLE payrunemployees(Id INT PRIMARY KEY, ClientId INT NOT NULL, EmployeeId INT NOT NULL,
                PayRunId INT NOT NULL, FOREIGN KEY (PayRunId) REFERENCES payruns(Id) ON DELETE CASCADE);
            CREATE TABLE payrunemployeelines(Id INT PRIMARY KEY, PayRunId INT NOT NULL, PayRunEmployeeId INT NOT NULL);
            CREATE TABLE unreviewed_history(Id INT PRIMARY KEY, Owner INT NOT NULL, FOREIGN KEY (Owner) REFERENCES employees(Id) ON DELETE CASCADE);
            INSERT INTO clients VALUES(1,'Old client','TEST CO'),(2,'Current client','TESTCO');
            INSERT INTO worklocations VALUES(11,1,'Site A'),(22,2,'Site A');
            INSERT INTO employees VALUES(101,1,11,'E-001'),(202,2,22,'E-001');
            INSERT INTO employee_audit_trail VALUES(2,202);
            INSERT INTO payruns VALUES(1,1,'Paid'),(2,2,'Paid');
            INSERT INTO payrunemployees VALUES(1001,1,101,1),(2002,2,202,2);
            INSERT INTO payrunemployeelines VALUES(10001,1,1001),(20002,2,2002);
            """);
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        { ["ConnectionStrings:Default"] = settings.ConnectionString }).Build();
        var repository = new OrganizationRepository(config);
        var preview = (await repository.PreviewClientCleanupAsync(1))!;
        Assert.Empty(preview.ReviewRequired);
        Assert.Contains(preview.Records, row => row.Table == "payruns" && row.Count == 1);
        Task Reject(ClientCleanupRequest request) =>
            Assert.ThrowsAsync<InvalidOperationException>(() => repository.ApplyClientCleanupAsync(1, request));
        await Reject(new(2, preview.Version, false, "payrunemployeelines"));
        await Reject(new(1, preview.Version, false));
        await Reject(new(1, preview.Version, false, "  "));
        await Reject(new(1, preview.Version, false, "clients"));
        await Reject(new(1, preview.Version, false, "employee_audit_trail")); // only client 2 has these
        await Reject(new(1, preview.Version, false, "unreviewed_history"));
        await Reject(new(1, preview.Version, true));

        await db.ExecuteAsync("INSERT INTO unreviewed_history VALUES(1,101); UPDATE employees SET WorkLocationId=11 WHERE Id=202");
        var blocked = (await repository.PreviewClientCleanupAsync(1))!;
        Assert.Contains(blocked.ReviewRequired, row => row.Table == "unreviewed_history");
        Assert.Contains(blocked.ReviewRequired, row => row.Table == "employees" && row.Count == 1);
        await Reject(new(1, blocked.Version, false, "payrunemployeelines"));
        await db.ExecuteAsync("""
            DELETE FROM unreviewed_history WHERE Id=1;
            UPDATE employees SET WorkLocationId=22 WHERE Id=202;
            INSERT INTO employee_audit_trail VALUES(1,101),(3,101);
            """);
        await Reject(new(1, preview.Version, false, "payrunemployeelines"));

        preview = (await repository.PreviewClientCleanupAsync(1))!;
        async Task RemoveGroup(string table)
        {
            var old = preview;
            Assert.Contains(old.Records, row => row.Table == table && row.Requires?.Any() != true);
            Assert.True(await repository.ApplyClientCleanupAsync(1, new(1, old.Version, false, table)));
            preview = (await repository.PreviewClientCleanupAsync(1))!;
            Assert.Empty(preview.ReviewRequired);
            Assert.NotEqual(old.Version, preview.Version);
            Assert.Equal(old.Records.Where(row => row.Table != table).Select(row => (row.Table, row.Count)).Order(),
                preview.Records.Select(row => (row.Table, row.Count)).Order());
        }
        async Task RequireChild(string parent, string child)
        {
            Assert.Contains(child, Assert.Single(preview.Records, row => row.Table == parent).Requires!);
            await Reject(new(1, preview.Version, false, parent));
        }

        await RequireChild("payrunemployees", "payrunemployeelines");
        await RemoveGroup("payrunemployeelines");
        await RequireChild("payruns", "payrunemployees"); // prevent ON DELETE CASCADE
        await RemoveGroup("payrunemployees");
        await RemoveGroup("payruns");
        await RequireChild("employees", "employee_audit_trail"); // no foreign key
        Assert.Contains(preview.Records, row => row.Table == "employee_audit_trail" && row.Count == 2);
        await RemoveGroup("employee_audit_trail");
        await RequireChild("worklocations", "employees");
        await RemoveGroup("employees");
        await RemoveGroup("worklocations");
        Assert.Empty(preview.Records);
        await Reject(new(1, preview.Version, false));
        await Reject(new(1, preview.Version, true, "employees"));
        Assert.True(await repository.ApplyClientCleanupAsync(1, new(1, preview.Version, true)));

        Assert.Equal(new[] { 2 }, await db.QueryAsync<int>("SELECT Id FROM clients"));
        Assert.Equal(new[] { 22 }, await db.QueryAsync<int>("SELECT Id FROM worklocations"));
        Assert.Equal(new[] { 202 }, await db.QueryAsync<int>("SELECT Id FROM employees"));
        Assert.Equal(new[] { 2 }, await db.QueryAsync<int>("SELECT Id FROM payruns"));
        Assert.Equal(new[] { 2002 }, await db.QueryAsync<int>("SELECT Id FROM payrunemployees"));
        Assert.Equal(new[] { 20002 }, await db.QueryAsync<int>("SELECT Id FROM payrunemployeelines"));
        Assert.Equal(new[] { 2 }, await db.QueryAsync<int>("SELECT Id FROM employee_audit_trail"));
    }
}
