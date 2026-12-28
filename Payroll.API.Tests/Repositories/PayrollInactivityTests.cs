using Dapper;
using Microsoft.Extensions.Configuration;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public class PayrollInactivityTests
{
    private sealed class ReminderDatabaseAttribute : FactAttribute
    {
        public ReminderDatabaseAttribute()
        {
            if (Environment.GetEnvironmentVariable("FREVO_PAYROLL_REMINDER_TEST_DB") is null)
                Skip = "An empty, isolated localhost payroll_reminder_test database is required.";
        }
    }

    [Fact]
    public void PageSizeAndCategoryAreStillValidated()
    {
        Assert.NotNull(EmployeeRepository.EmployeePayrollInactivityRequestError(0, 101, null));
        Assert.NotNull(EmployeeRepository.EmployeePayrollInactivityRequestError(0, 25, "other"));
        Assert.Null(EmployeeRepository.EmployeePayrollInactivityRequestError(0, 25, "NeverRun"));
    }

    [ReminderDatabase]
    public async Task FullTableAndBadgeTrackSavedRegularRunsForPermittedEmployees()
    {
        var settings = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("FREVO_PAYROLL_REMINDER_TEST_DB")!);
        Assert.Equal("127.0.0.1", settings.Server);
        Assert.Equal("payroll_reminder_test", settings.Database);
        await using var db = new MySqlConnection(settings.ConnectionString);
        await db.OpenAsync();
        var today = EmployeeEmploymentRules.Today;
        await db.ExecuteAsync("""
            CREATE TABLE clients(Id INT PRIMARY KEY,Name VARCHAR(20),IsActive BOOLEAN);
            CREATE TABLE employees(Id INT PRIMARY KEY, ClientId INT,EmployeeCode VARCHAR(20),FirstName VARCHAR(20),LastName VARCHAR(20),
                WorkLocationId INT,DateOfJoining VARCHAR(10),CreatedAt DATETIME,IsActive BOOLEAN,PersonalJson JSON);
            CREATE TABLE employee_it0000_actions(Id INT,EmployeeId INT,ClientId INT,EffectiveFrom DATE,ActionType VARCHAR(20),Status VARCHAR(20));
            CREATE TABLE worklocations(Id INT,ClientId INT,Name VARCHAR(30));
            CREATE TABLE employeepersonaldetails(EmployeeId INT,PanNumber VARCHAR(20),AadhaarNumber VARCHAR(20),UanNumber VARCHAR(20));
            CREATE TABLE payruns(Id INT PRIMARY KEY,ClientId INT,PayPeriod CHAR(7),RunType VARCHAR(20),Status VARCHAR(20),ProcessingError TEXT);
            CREATE TABLE payrunemployees(EmployeeId INT,ClientId INT,PayRunId INT,IsSkipped BOOLEAN,DetailsJson JSON);
            INSERT INTO clients VALUES(10,'Test',TRUE),(20,'Other',TRUE);
            """);
        await db.ExecuteAsync("""
            INSERT INTO employees VALUES(@Id,@Client,CONCAT('E',@Id),'Test','User',NULL,@Joined,@Created,TRUE,'{}')
            """, Enumerable.Range(1, 132).Select(id => new { Id = id, Client = id == 132 ? 20 : 10,
                Joined = today.AddDays(id == 131 ? -64 : -65).ToString("yyyy-MM-dd"), Created = today }));
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            { ["ConnectionStrings:Default"] = settings.ConnectionString }).Build();
        var repository = new EmployeeRepository(config, new AuthRepository(config), null!);
        var user = new AuthUser { Id = 1, ClientId = 10, IsActive = true, Permissions = ["employees.view"] };
        Task<EmployeePayrollInactivityPage> Table() => repository.EmployeePayrollInactivityAsync(user, allRows: true);
        var initial = await Table();
        Assert.Equal((130, 130, 0), (initial.Items.Count, initial.NeverRunCount, initial.PayrollGapCount));
        Assert.All(initial.Items, row => Assert.Equal(10, row.ClientId));
        Assert.Equal(25, (await repository.EmployeePayrollInactivityAsync(user, 25, 25)).Items.Count);
        await db.ExecuteAsync("""
            INSERT INTO payruns VALUES(1,10,@Recent,'Regular','Processing','');
            INSERT INTO payrunemployees VALUES(1,10,1,FALSE,'[{"Id":"GROSS_EARNED"},{"Id":"NET_PAY"}]');
            """, new { Recent = today.ToString("yyyy-MM") });
        Assert.Equal(130, (await Table()).Total);
        await db.ExecuteAsync("UPDATE payruns SET Status='Draft'");
        var badge = await repository.EmployeePayrollInactivityAsync(user, limit: 1);
        var recent = await Table();
        Assert.Equal(129, badge.Total);
        Assert.Equal(129, recent.Items.Count);
        Assert.Equal(badge.Total, recent.NeverRunCount + recent.PayrollGapCount);
        Assert.DoesNotContain(recent.Items, row => row.EmployeeId == 1);
        await db.ExecuteAsync("UPDATE payruns SET PayPeriod=@Old", new { Old = today.AddMonths(-4).ToString("yyyy-MM") });
        var old = await Table();
        Assert.Equal((130, 129, 1), (old.Total, old.NeverRunCount, old.PayrollGapCount));
        Assert.Equal(1, Assert.Single((await repository.EmployeePayrollInactivityAsync(user, kind: "PayrollGap")).Items).EmployeeId);
        await db.ExecuteAsync("UPDATE payrunemployees SET IsSkipped=TRUE");
        Assert.Equal(130, (await Table()).NeverRunCount);
        await db.ExecuteAsync("UPDATE payrunemployees SET IsSkipped=FALSE; UPDATE payruns SET RunType='Off Cycle'");
        Assert.Equal(130, (await Table()).NeverRunCount);
        user.Permissions.Clear();
        Assert.Empty((await Table()).Items);
    }
}
