using Payroll.API.Models;
using static Payroll.API.Repositories.PayrollDataTableStore;

namespace Payroll.API.Tests.Repositories;

public sealed class EmployeeBulkPersistenceTests
{
    [Fact]
    public void EmptySalaryStillReplacesSalaryAndSavesEmployeeDetailsInOneCommand()
    {
        var command = BulkEmployeeDetailsWrite(42, new() { Mobile = "test-mobile" }, new() { BankAccountNo = "001234" },
            [], [], first: true, last: true);
        Assert.Equal(42, command.Args.Get<int>("EmployeeId"));
        var statements = command.Sql.Split(';');
        Assert.Equal(3, statements.Length);
        Assert.Equal("DELETE FROM employeesalarycomponents WHERE EmployeeId=@EmployeeId", statements[0]);
        Assert.StartsWith("INSERT INTO employeepersonaldetails ", statements[1]);
        Assert.StartsWith("INSERT INTO employeepaymentdetails ", statements[2]);
        Assert.Contains("Mobile=@Mobile", statements[1]);
        Assert.Contains("BankAccountNo=@BankAccountNo", statements[2]);
        Assert.DoesNotContain("test-mobile", command.Sql);
        Assert.DoesNotContain("001234", command.Sql);
    }

    [Fact]
    public void ComponentIdsAndLabelsKeepTheirOwnAmountsAndMissingCodeFallsBackToOriginalKey()
    {
        KeyValuePair<string, decimal>[] salary = [new("00010", 145.2356m), new("BASIC", 0), new("Worker's adjustment", -3.5m)];
        var lookup = BulkSalaryCodeLookup(salary);
        var write = BulkEmployeeDetailsWrite(42, new(), new(), salary, ["BASIC", "BASIC", null], first: true, last: true);
        Assert.Equal(salary.Length, lookup.Sql.Split(';', StringSplitOptions.RemoveEmptyEntries).Length);
        for (var i = 0; i < salary.Length; i++)
        {
            Assert.Contains($"WHERE Id=@Key{i} OR Code=@Key{i} LIMIT 1;", lookup.Sql);
            Assert.Equal(salary[i].Key, lookup.Args.Get<string>($"Key{i}"));
            Assert.Equal(salary[i].Key, write.Args.Get<string>($"Key{i}"));
            Assert.Equal(salary[i].Value, write.Args.Get<decimal>($"Amount{i}"));
            Assert.Contains($"(@EmployeeId,@Key{i},@Code{i},@Amount{i})", write.Sql);
        }
        Assert.Equal("BASIC", write.Args.Get<string>("Code0"));
        Assert.Equal("BASIC", write.Args.Get<string>("Code1"));
        Assert.Equal("Worker's adjustment", write.Args.Get<string>("Code2"));
        Assert.DoesNotContain("Worker's adjustment", lookup.Sql + write.Sql);
    }

    [Fact]
    public void MultipleChunksClearOnlyOnceAndWritePersonalAndPaymentOnlyAtTheEnd()
    {
        var first = BulkEmployeeDetailsWrite(42, new(), new(), [new("1", 1m)], ["A"], first: true, last: false);
        var last = BulkEmployeeDetailsWrite(42, new(), new(), [new("2", 2m)], ["B"], first: false, last: true);
        Assert.Contains("DELETE FROM employeesalarycomponents", first.Sql);
        Assert.DoesNotContain("DELETE", last.Sql);
        Assert.DoesNotContain("employeepersonaldetails", first.Sql);
        Assert.DoesNotContain("employeepaymentdetails", first.Sql);
        Assert.Contains("employeepersonaldetails", last.Sql);
        Assert.Contains("employeepaymentdetails", last.Sql);
        Assert.All(new[] { first, last }, command => Assert.Contains("INSERT INTO employeesalarycomponents", command.Sql));
    }
}
