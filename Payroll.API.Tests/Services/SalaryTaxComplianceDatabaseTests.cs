using Dapper;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class SalaryTaxComplianceDatabaseTests
{
    private const string EnvironmentKey="FREVO_SALARY_TAX_TEST_DB";
    private sealed class IsolatedFactAttribute : FactAttribute
    {
        public IsolatedFactAttribute() { if (Environment.GetEnvironmentVariable(EnvironmentKey) is null) Skip="An isolated MySQL fixture is required."; }
    }

    [IsolatedFact]
    public async Task ProofApprovalUpdatesWithholdingAndReportsUseRecordedPaymentQuarter()
    {
        var connection=new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable(EnvironmentKey)!);
        Assert.Equal("127.0.0.1",connection.Server);
        Assert.Equal(33348u,connection.Port);
        Assert.Equal("salary_tax_isolated",connection.Database);
        await using var db=new MySqlConnection(connection.ConnectionString); await db.OpenAsync();
        Assert.Equal("salary-tax-test-only",await db.ExecuteScalarAsync<string>("SELECT scope FROM salary_tax_test_guard"));
        var fy=SalaryTaxCalculation.TaxYear(DateTime.Today);
        var year=int.Parse(fy[..4]);
        var start=new DateTime(year,4,1);
        var end=start.AddYears(1).AddDays(-1);
        var month=start.ToString("yyyy-MM");
        var config=new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?> { ["ConnectionStrings:Default"]=connection.ConnectionString }).Build();
        var tax=new TaxEngineRepository(config);
        var ess=new EssMssRepository(config);
        await tax.InitializeAsync();
        var environment=new RecruitmentRosterMailDatabaseTests.SyntheticEnvironment { ContentRootPath=Path.Combine(AppContext.BaseDirectory,"salary-tax-fixture-files") };
        var storage=new AttachmentStorageService(null!,environment,config,null!);
        var protector=new PortableIntegrationCredentialProtector(config,new EphemeralDataProtectionProvider(),NullLogger<PortableIntegrationCredentialProtector>.Instance);
        var attachments=new AttachmentRepository(config,environment,protector,storage,null!,NullLogger<AttachmentRepository>.Instance);
        await attachments.InitializeAsync();
        await db.ExecuteAsync("""
            INSERT INTO clients(Id,Name) VALUES(9910,'Synthetic Tax Client'),(9911,'Synthetic Other Client');
            INSERT INTO employees(Id,ClientId,EmployeeCode,FirstName,SalaryJson,PersonalJson,PaymentJson)
               VALUES(9910,9910,'TAX01','Synthetic',JSON_OBJECT(),JSON_OBJECT(),JSON_OBJECT());
            INSERT INTO tax_rule_versions(id,financial_year,version_number,effective_from,effective_to) VALUES(9910,@Fy,'FIXTURE',@Start,@End);
            INSERT INTO tax_slabs(rule_version_id,financial_year,regime,income_from,rate_percent,effective_from,effective_to)
               VALUES(9910,@Fy,'Old',0,10,@Start,@End),(9910,@Fy,'New',0,10,@Start,@End);
            INSERT INTO tax_standard_deductions(rule_version_id,financial_year,regime,amount) VALUES(9910,@Fy,'Old',50000);
            INSERT INTO tax_declaration_sections(id,rule_version_id,financial_year,code,name,category,regime,proof_required,requires_approval)
               VALUES(9910,9910,@Fy,'HRA','House Rent Allowance','Exemption','Old',TRUE,TRUE);
            INSERT INTO tax_hra_rules(rule_version_id,financial_year) VALUES(9910,@Fy);
            INSERT INTO tax_client_settings(client_id,financial_year,actual_declaration_window_open,require_approval,require_proof_upload)
               VALUES(9910,@Fy,TRUE,TRUE,TRUE);
            INSERT INTO salarycomponents(Id,Code,Name,Category,Taxable) VALUES (9910,'TAX_HRA_FIXTURE','Synthetic HRA','Earning',TRUE);
            """,new {Fy=fy,Start=start,End=end});
        Assert.Equal("New",(await tax.GetEmployeeTaxProfileAsync(9910,fy,9910))!.Regime);
        Assert.Null(await tax.GetEmployeeTaxProfileAsync(9910,fy,9911));
        await tax.SaveComponentMappingsAsync(9910,fy,[new("TAX_HRA_FIXTURE","HRA")],42);
        Assert.Single((await tax.GetComponentMappingsAsync(9910,fy)).Mappings);
        var profile=(await tax.GetEmployeeTaxProfileAsync(9910,fy,9910))!;
        profile.Regime="Old";
        profile.PayrollInputs=new() { ReconciledTaxableSalary=25_000,ReconciledTds=1_000,ReconciledThrough=DateOnly.FromDateTime(start),SourceReference="Test April statement",
            HraPeriods=[new(DateOnly.FromDateTime(start),DateOnly.FromDateTime(end),60_000,150_000,60_000,false)] };
        await tax.SaveEmployeeTaxProfileAsync(profile,42);
        var savedInputs = (await tax.GetEmployeeTaxProfileAsync(9910,fy,9910))!.PayrollInputs;
        Assert.Equal(profile.PayrollInputs.ReconciledThrough,savedInputs.ReconciledThrough);
        Assert.Equal(profile.PayrollInputs.HraPeriods,savedInputs.HraPeriods);
        var submission=new SaveEssTaxDeclarationsRequest { Phase="Actual",Lines=[new(){ SectionId=9910,Amount=50_000 }] };
        Assert.False((await ess.SaveTaxDeclarationsAsync(9910,9910,submission)).Ok);
        submission.PrepareProofs=true;
        Assert.True((await ess.SaveTaxDeclarationsAsync(9910,9910,submission)).Ok);
        var proofLine=(await ess.GetTaxPortalAsync(9910,9910)).Sections.Single().ProofLineId;
        Assert.NotNull(proofLine);
        using var proofBytes=new MemoryStream("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n"u8.ToArray());
        var proofFile=new FormFile(proofBytes,0,proofBytes.Length,"file","test.pdf") { Headers=new HeaderDictionary(),ContentType="application/pdf" };
        var employeeUser=new AuthUser { Id=42, EmployeeId=9910, ClientId=9910, Permissions=["ess.self"] };
        var upload=await attachments.UploadTaxProofAsync(proofLine!.Value,proofFile,employeeUser,"","",default);
        Assert.True(upload.Attachment is not null,upload.Error);
        var proof=upload.Attachment!.PublicId;
        var reviewer=new AuthUser { Id=43, ClientId=9910, Permissions=["payroll.run"] };
        Assert.NotNull((await attachments.GetForContentAsync(proof,reviewer,"PREVIEW","","")).Attachment);
        reviewer.ClientId=9911;
        Assert.Null((await attachments.GetForContentAsync(proof,reviewer,"PREVIEW","","")).Attachment);
        submission.PrepareProofs=false;
        Assert.True((await ess.SaveTaxDeclarationsAsync(9910,9910,submission)).Ok);
        var request=new TaxComputationRequest { EmployeeId=9910,ClientId=9910,FinancialYear="1900-01",PayPeriod=month,PaymentDate=start.AddDays(10),AnnualGrossSalary=550_000,AnnualTaxableComponents=new() { ["TAX_HRA_FIXTURE"]=60_000 } };
        Assert.Equal(0,(await tax.ComputeAsync(request,persistSnapshot:false))!.Exemptions);
        profile=(await tax.GetEmployeeTaxProfileAsync(9910,fy,9910))!;
        Assert.Equal(proof,profile.Lines.Single().ProofPublicId);
        profile.Lines.Single().ApprovedAmount=50_000;
        await tax.SaveEmployeeTaxProfileAsync(profile,42);
        Assert.Equal(0,(await tax.ComputeAsync(request,persistSnapshot:false))!.Exemptions);
        profile.ReviewDeclarations=true;
        await tax.SaveEmployeeTaxProfileAsync(profile,42);
        var result=(await tax.ComputeAsync(request,persistSnapshot:false))!;
        Assert.Equal(fy,result.FinancialYear);
        Assert.Equal(45_000,result.Exemptions);
        Assert.Equal(480_000,result.TaxableIncome);
        Assert.Equal(47_000,result.RemainingTax);
        Assert.Equal(3_917,result.MonthlyTds);
        Assert.False((await ess.SaveTaxDeclarationsAsync(9910,9910,submission)).Ok);

        var march=start.AddDays(-1).ToString("yyyy-MM");
        await db.ExecuteAsync("""
          INSERT INTO payruns(Id,ClientId,ClientName,PayPeriod,PayDate,RunCode,RunType,RunName,TotalWorkingDays,Status)
             VALUES(9910,9910,'Synthetic Tax Client',@March,@Start,'TEST-9910','Regular','Synthetic payment',30,'Paid');
          INSERT INTO payrunemployees(Id,PayRunId,EmployeeId,ClientId,EmployeeCode,EmployeeName,PayableDays,DetailsJson,PaymentStatus,PaymentDate,GrossPay)
             VALUES(9910,9910,9910,9910,'TAX01','Synthetic',30,JSON_ARRAY(),'Paid',@Start,40000);
          INSERT INTO payrunemployeelines(PayRunEmployeeId,PayRunId,EmployeeId,ComponentCode,Name,Category,StatutoryType,Amount)
             VALUES(9910,9910,9910,'TDS','TDS','Deduction','TDS',1500);
          """,new {March=march,Start=start});
        var reports=new ReportingRepository(config);
        Assert.Empty((await reports.RunAsync("salary-tds-filing",new(){ClientId=9910,Month=march})).Rows);
        var april=Assert.Single((await reports.RunAsync("salary-tds-filing",new(){ClientId=9910,Month=month})).Rows);
        Assert.Equal(1500m,Convert.ToDecimal(april["Salary TDS"]));
        Assert.Single((await reports.RunAsync("form16-register",new(){ClientId=9910,Month=month})).Rows);

        await db.ExecuteAsync("""
            ALTER TABLE employee_tax_regime_selections ADD COLUMN payroll_tax_inputs_json JSON NULL;
            INSERT INTO employees(Id,ClientId,EmployeeCode,FirstName,SalaryJson,PersonalJson,PaymentJson)
               VALUES(9912,9910,'TAX02','Synthetic',JSON_OBJECT(),JSON_OBJECT(),JSON_OBJECT());
            INSERT INTO employee_tax_regime_selections (employee_id,client_id,financial_year,regime,payroll_tax_inputs_json)
               VALUES (9912,9910,@Fy,'Old',JSON_OBJECT('resident',FALSE,'reconciledTaxableSalary',12500.25,'reconciledTds',240,
                   'otherOrdinaryIncome',125,'reconciledThrough',DATE_FORMAT(@Start,'%Y-%m-%d'),'sourceReference','Previous tax statement',
                   'hraPeriods',JSON_ARRAY(JSON_OBJECT('from',DATE_FORMAT(@Start,'%Y-%m-%d'),'to',DATE_FORMAT(@End,'%Y-%m-%d'),
                       'hra',1000,'eligibleSalary',2500,'rentPaid',1700,'metro',TRUE))));
            """,new {Fy=fy,Start=start,End=end});
        await tax.InitializeAsync();
        var migrated = (await tax.GetEmployeeTaxProfileAsync(9912,fy,9910))!;
        Assert.False(migrated.PayrollInputs.Resident);
        Assert.Equal(12500.25m,migrated.PayrollInputs.ReconciledTaxableSalary);
        Assert.Equal(240m,migrated.PayrollInputs.ReconciledTds);
        Assert.Equal(DateOnly.FromDateTime(start),migrated.PayrollInputs.ReconciledThrough);
        Assert.Equal(125m,migrated.PayrollInputs.OtherOrdinaryIncome);
        Assert.Equal("Previous tax statement",migrated.PayrollInputs.SourceReference);
        Assert.Equal(new(DateOnly.FromDateTime(start),DateOnly.FromDateTime(end),1000,2500,1700,true),Assert.Single(migrated.PayrollInputs.HraPeriods));
        migrated.PayrollInputs.HraPeriods.Clear();
        migrated.PayrollInputs.ReconciledTds=300;
        await tax.SaveEmployeeTaxProfileAsync(migrated,42);
        await tax.InitializeAsync();
        var reloaded = (await tax.GetEmployeeTaxProfileAsync(9912,fy,9910))!.PayrollInputs;
        Assert.Equal(300m,reloaded.ReconciledTds);
        Assert.Empty(reloaded.HraPeriods);
    }
}
