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
    public async Task CleanupRequiresAnUnchangedReviewAndPreservesTheOtherClient()
    {
        var settings = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("FREVO_CLIENT_CLEANUP_TEST_DB")!);
        Assert.Equal("127.0.0.1", settings.Server);
        Assert.Equal("client_cleanup_test", settings.Database);
        await using var db = new MySqlConnection(settings.ConnectionString);
        await db.OpenAsync();
        await db.ExecuteAsync("""
            CREATE TABLE clients(Id INT PRIMARY KEY, Name VARCHAR(80), Code VARCHAR(80));
            CREATE TABLE worklocations(Id INT PRIMARY KEY, ClientId INT NOT NULL);
            CREATE TABLE employees(Id INT PRIMARY KEY, ClientId INT NOT NULL, WorkLocationId INT NOT NULL);
            CREATE TABLE employee_audit_trail(Id INT PRIMARY KEY, EmployeeId INT NOT NULL);
            CREATE TABLE payruns(Id INT PRIMARY KEY, ClientId INT NOT NULL, Status VARCHAR(40));
            CREATE TABLE payrunemployees(Id INT PRIMARY KEY, ClientId INT NOT NULL, EmployeeId INT NOT NULL,
                PayRunId INT NOT NULL, FOREIGN KEY (PayRunId) REFERENCES payruns(Id) ON DELETE CASCADE);
            CREATE TABLE payrunemployeelines(Id INT PRIMARY KEY, PayRunId INT NOT NULL, PayRunEmployeeId INT NOT NULL);
            CREATE TABLE unreviewed_history(Id INT PRIMARY KEY, Owner INT NOT NULL, FOREIGN KEY (Owner) REFERENCES employees(Id) ON DELETE CASCADE);
            INSERT INTO clients VALUES(1,'Old client','OLD'),(2,'Current client','CURRENT');
            INSERT INTO worklocations VALUES(11,1),(22,2);
            INSERT INTO employees VALUES(101,1,11),(202,2,22);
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
        await Assert.ThrowsAsync<InvalidOperationException>(() => repository.ApplyClientCleanupAsync(1, new("DELETE 2", preview.Version, false)));

        await db.ExecuteAsync("INSERT INTO unreviewed_history VALUES(1,101)");
        var blocked = (await repository.PreviewClientCleanupAsync(1))!;
        Assert.Contains(blocked.ReviewRequired, row => row.Table == "unreviewed_history");
        await Assert.ThrowsAsync<InvalidOperationException>(() => repository.ApplyClientCleanupAsync(1, new("DELETE 1", blocked.Version, false)));
        await db.ExecuteAsync("DELETE FROM unreviewed_history WHERE Id=1; INSERT INTO employee_audit_trail VALUES(1,101),(2,202)");
        await Assert.ThrowsAsync<InvalidOperationException>(() => repository.ApplyClientCleanupAsync(1, new("DELETE 1", preview.Version, false)));

        preview = (await repository.PreviewClientCleanupAsync(1))!;
        await Assert.ThrowsAsync<InvalidOperationException>(() => repository.ApplyClientCleanupAsync(1, new("DELETE 1", preview.Version, true)));
        Assert.True(await repository.ApplyClientCleanupAsync(1, new("DELETE 1", preview.Version, false)));
        var empty = (await repository.PreviewClientCleanupAsync(1))!;
        Assert.Empty(empty.Records);
        Assert.True(await repository.ApplyClientCleanupAsync(1, new("DELETE 1", empty.Version, true)));

        Assert.Equal(new[] { 2 }, await db.QueryAsync<int>("SELECT Id FROM clients"));
        Assert.Equal(new[] { 202 }, await db.QueryAsync<int>("SELECT Id FROM employees"));
        Assert.Equal(new[] { 2 }, await db.QueryAsync<int>("SELECT Id FROM payruns"));
        Assert.Equal(new[] { 20002 }, await db.QueryAsync<int>("SELECT Id FROM payrunemployeelines"));
        Assert.Equal(new[] { 2 }, await db.QueryAsync<int>("SELECT Id FROM employee_audit_trail"));
    }
}
