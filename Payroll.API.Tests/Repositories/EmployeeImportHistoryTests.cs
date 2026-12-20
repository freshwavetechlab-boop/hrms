using System.Text.RegularExpressions;
using Payroll.API.Models;
using static Payroll.API.Repositories.EmployeeRepository;

namespace Payroll.API.Tests.Repositories;

public sealed class EmployeeImportHistoryTests
{
    private static readonly DateTime Effective = new(2026, 6, 17, 14, 23, 55);

    [Fact]
    public void HireCombinesSixOrderedHistoryPairsAndOneAuditInsertWithBoundValues()
    {
        var employee = new Employee
        {
            Id = 23, ClientId = 7, EmployeeCode = "SYN1", FirstName = "O'Neil", Department = "Finance & collections",
            AnnualCtc = 430000.12m, SalaryJson = " ", ReportingManagerUserId = null,
            PersonalDetails = new() { AadhaarNumber = "00001234", Address = "A;B", EmploymentType = "Part time" },
            PaymentDetails = new() { BankAccountNo = "00123", IfscCode = "SYN001" }
        };
        var (sql, args) = BuildImportHistory(employee, null, "Hire", Effective, "X'Y", "Admin B");
        var statements = sql.Split(';', StringSplitOptions.RemoveEmptyEntries);
        Assert.Equal(13, statements.Length);
        string[] tables = ["0000_actions", "0001_org_assignment", "0002_personal_data", "0006_addresses", "0008_basic_pay", "0009_bank_details"];
        for (var i = 0; i < tables.Length; i++)
        {
            var close = statements[i * 2];
            Assert.StartsWith("UPDATE employee_it" + tables[i], close);
            Assert.Contains("EffectiveTo=DATE_SUB(@EffectiveFrom, INTERVAL 1 DAY)", close);
            Assert.Contains("WHERE EmployeeId=@EmployeeId AND Status='Active' AND EffectiveFrom<=@EffectiveFrom", close);
            Assert.StartsWith("INSERT INTO employee_it" + tables[i] + " ", statements[i * 2 + 1]);
        }
        Assert.StartsWith("INSERT INTO employee_audit_trail", statements[^1]);
        Assert.Equal(Regex.Matches(sql, @"@\w+").Select(m => m.Value[1..]).Distinct().Order(),
            args.ParameterNames.Order());
        Assert.Equal(23, args.Get<int>("EmployeeId"));
        Assert.Equal(7, args.Get<int>("ClientId"));
        Assert.Equal(Effective.Date, args.Get<DateTime>("EffectiveFrom"));
        Assert.Equal(430000.12m, args.Get<decimal>("AnnualCtc"));
        Assert.Equal("{}", args.Get<string>("SalaryJson"));
        Assert.Null(args.Get<int?>("ReportingManagerUserId"));
        Assert.Equal("Admin B", args.Get<string>("CreatedBy"));
        Assert.Equal("X'Y", args.Get<string>("ChangeReason"));
        Assert.Equal("O'Neil", args.Get<string>("FirstName"));
        Assert.Equal("A;B", args.Get<string>("Address"));
        Assert.Equal("00123", args.Get<string>("BankAccountNo"));
        Assert.Equal("00001234", args.Get<string>("AadhaarNumber"));
        Assert.DoesNotContain("O'Neil", sql);
        Assert.DoesNotContain("X'Y", sql);
        Assert.DoesNotContain("00123", sql);
    }

    [Fact]
    public void SelectedChangesKeepTheirPriorValuesAndExcludeUnselectedAndUnchangedInfotypes()
    {
        var before = new Employee { FirstName = "Abc", Department = "North", Designation = "Clerk", AnnualCtc = 1 };
        var after = new Employee { FirstName = "Abc", Department = "South", Designation = "Manager", AnnualCtc = 2 };
        var (sql, args) = BuildImportHistory(after, before, "Master Update", Effective, "Reason", "Bulk Upload", ["0001", "0002"]);
        Assert.Contains("employee_it0001_org_assignment", sql);
        Assert.DoesNotContain("employee_it0002", sql);
        Assert.DoesNotContain("employee_it0008", sql);
        Assert.Equal(2, Regex.Matches(sql, "@Field[0-9]+").Count);
        Assert.Equal("0001", args.Get<string>("Code0"));
        Assert.Equal("Department", args.Get<string>("Field0"));
        Assert.Equal("North", args.Get<string>("Old0"));
        Assert.Equal("South", args.Get<string>("New0"));
        Assert.Equal("Designation", args.Get<string>("Field1"));
        Assert.Equal("Clerk", args.Get<string>("Old1"));
        Assert.Equal("Manager", args.Get<string>("New1"));
        Assert.Empty(BuildImportHistory(after, after, "Master Update", Effective, "", "Bulk Upload").Sql);
    }

    [Fact]
    public void DatedHireExcludesBasicPayAndSeparateSalaryAuditNeverAddsPhysicalSnapshots()
    {
        var before = new Employee { AnnualCtc = 100 };
        var after = new Employee { AnnualCtc = 200, Department = "Test" };
        var hire = BuildImportHistory(after, null, "Hire", Effective, "", "Bulk Upload", ["0000", "0001", "0002", "0006", "0009"]);
        Assert.DoesNotContain("employee_it0008", hire.Sql);
        Assert.DoesNotContain("AnnualCtc", hire.Parameters.ParameterNames);
        var (sql, args) = BuildImportHistory(after, before, "Salary", Effective, "", "Authorized user", ["0008"], auditOnly: true);
        Assert.StartsWith("INSERT INTO employee_audit_trail", sql);
        Assert.DoesNotContain("employee_it", sql);
        Assert.Equal("Authorized user", args.Get<string>("CreatedBy"));
        Assert.Equal("AnnualCtc", args.Get<string>("Field0"));
        Assert.Equal("100", args.Get<string>("Old0"));
        Assert.Equal("200", args.Get<string>("New0"));
        Assert.DoesNotContain("Field1", args.ParameterNames);
    }
}
