using Dapper;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed partial class SalaryTemplateCreateTests
{
    [LocalWorkflowScopeDatabaseFact]
    public async Task Bulk_salary_template_delete_cleans_owned_declarations_keeps_employee_and_unlinks_shared_client()
    {
        await using var f = await Fixture.CreateAsync();
        await f.Db.ExecuteAsync("""
            CREATE TABLE employees(Id INT PRIMARY KEY,ClientId INT,SalaryStructureId VARCHAR(100),AnnualCtc DECIMAL(18,2));
            INSERT INTO employees VALUES(101,20,'32',360000),(102,10,'31',480000);
            ALTER TABLE excel_payslip_batches ADD client_id INT, ADD batch_json JSON, ADD send_state_json JSON;
            UPDATE salarystructures SET ClientRef='10,20' WHERE Id=31;
            INSERT INTO salarystructures(Id,ClientId,ClientRef,Name) VALUES(32,20,'20','Closed period'),(33,0,'0','Global');
            INSERT INTO salarystructurelines(StructureId,ComponentId) VALUES(32,'1');
            INSERT INTO modulesettings VALUES(20,'reported-input-t:32',TRUE,JSON_OBJECT()),(10,'reported-input-t:31',TRUE,JSON_OBJECT());
            """);
        var request = new SalaryTemplateBulkDeleteRequest([31, 32], null);
        var review = await f.Repository.BulkDeleteSalaryTemplatesAsync(20, request, "test");
        Assert.Empty(review.Problems);
        Assert.Equal(1, review.AssignedEmployees);
        Assert.Equal([true, false], review.Templates.Select(row => row.Shared));
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            f.Repository.BulkDeleteSalaryTemplatesAsync(20, new([32, 33], null), "test"));
        await f.Db.ExecuteAsync("UPDATE salarystructurelines SET ValueText='35' WHERE StructureId=32");
        await Assert.ThrowsAsync<System.Data.DBConcurrencyException>(() =>
            f.Repository.BulkDeleteSalaryTemplatesAsync(20, request with { Version = review.Version }, "test"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM salarystructures WHERE Id=32"));
        review = await f.Repository.BulkDeleteSalaryTemplatesAsync(20, request, "test");
        var applied = await f.Repository.BulkDeleteSalaryTemplatesAsync(20, request with { Version = review.Version }, "test");
        Assert.True(applied.Deleted);
        Assert.Equal("10", await f.Db.ExecuteScalarAsync<string>("SELECT ClientRef FROM salarystructures WHERE Id=31"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM salarystructures WHERE Id=32"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM modulesettings WHERE client_id=20 AND ModuleCode='reported-input-t:32'"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM modulesettings WHERE client_id=10 AND ModuleCode='reported-input-t:31'"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employees WHERE Id=101 AND SalaryStructureId='' AND AnnualCtc=360000"));
        Assert.Equal("31", await f.Db.ExecuteScalarAsync<string>("SELECT SalaryStructureId FROM employees WHERE Id=102"));
    }
}
