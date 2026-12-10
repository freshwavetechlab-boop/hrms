using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class TaxEngineRepository
{
    private sealed class ApprovedTaxClaim
    {
        public string Code { get; set; } = "";
        public string Category { get; set; } = "";
        public decimal ApprovedAmount { get; set; }
        public long DeclarationLineId { get; set; }
        public Guid? ProofPublicId { get; set; }
    }
    private static readonly JsonSerializerOptions TaxJson = new(JsonSerializerDefaults.Web);
    private const string MappingModule = "salary-tax-mapping";

    internal static bool IsValidTaxYear(string fy) => fy.Length==7 && fy[4]=='-' && int.TryParse(fy[..4],out var year)
        && year is >= 2000 and < 2100 && fy[5..]==$"{(year+1)%100:00}";

    private static Task<IEnumerable<ApprovedTaxClaim>> ApprovedClaimsAsync(MySqlConnection db, int employeeId, int clientId,
        string fy, int version, string regime, string source, MySqlTransaction? tx) => db.QueryAsync<ApprovedTaxClaim>("""
        SELECT UPPER(s.code) Code, s.category Category,
          GREATEST(0, LEAST(l.approved_amount, COALESCE(s.limit_amount,l.approved_amount))) ApprovedAmount,
          l.id DeclarationLineId, proof.public_id ProofPublicId
        FROM employee_tax_declaration_headers h
        JOIN employee_tax_declaration_lines l ON l.header_id=h.id
        JOIN tax_declaration_sections s ON s.id=l.section_id
        LEFT JOIN entity_attachments proof ON h.activity_code='POI' AND proof.id=(SELECT MAX(a.id) FROM entity_attachments a
          WHERE a.client_id=h.client_id AND a.entity_type='TAX_DECLARATION_PROOF' AND a.entity_id=l.id AND a.is_current=TRUE AND a.is_deleted=FALSE)
        WHERE h.employee_id=@EmployeeId AND h.client_id=@ClientId AND h.financial_year=@Fy
          AND h.activity_code=@Activity AND h.status='Approved' AND l.status='Approved' AND l.approved_amount>0
          AND s.active=TRUE AND s.financial_year=@Fy AND s.rule_version_id=@Version AND s.regime IN (@Regime,'Both')
        ORDER BY s.id
        """, new { EmployeeId=employeeId, ClientId=clientId, Fy=fy, Version=version, Regime=regime, Activity=source=="POI"?"POI":"IT_DECLARATION" }, tx);

    public async Task<SalaryTaxMappingSetup> GetComponentMappingsAsync(int clientId, string financialYear)
    {
        await using var db=Connection(); await db.OpenAsync();
        var rows = (await db.QueryAsync<TaxableSalaryComponent>("SELECT Code,Name FROM salarycomponents WHERE Active=TRUE AND Taxable=TRUE AND Category IN ('Earning','Reimbursement') ORDER BY Name,Code")).ToArray();
        return new(await ReadComponentMappingsAsync(db, clientId, financialYear, null), rows);
    }

    private static async Task<IReadOnlyList<SalaryTaxComponentMapping>> ReadComponentMappingsAsync(MySqlConnection db, int clientId, string fy, MySqlTransaction? tx)
    {
        var json=await db.ExecuteScalarAsync<string?>("SELECT SettingsJson FROM modulesettings WHERE client_id=@ClientId AND ModuleCode=@Code AND IsEnabled=TRUE",
            new { ClientId=clientId, Code=$"{MappingModule}:{clientId}:{fy}" }, tx);
        return json is null ? [] : JsonSerializer.Deserialize<List<SalaryTaxComponentMapping>>(json, TaxJson) ?? [];
    }

    public async Task SaveComponentMappingsAsync(int clientId, string fy, IReadOnlyList<SalaryTaxComponentMapping> mappings, int actorId)
    {
        if (!IsValidTaxYear(fy)) throw new InvalidOperationException("Enter a valid tax year.");
        var rows=mappings.Select(row=>new SalaryTaxComponentMapping((row.ComponentCode??"").Trim().ToUpperInvariant(),(row.SectionCode??"").Trim().ToUpperInvariant())).OrderBy(row=>row.ComponentCode).ToArray();
        if (rows.Any(row=>row.ComponentCode.Length==0 || row.SectionCode.Length==0) || rows.Select(row=>row.ComponentCode).Distinct().Count()!=rows.Length)
            throw new InvalidOperationException("Choose one exemption section per salary component.");
        await using var db=Connection(); await db.OpenAsync();
        await using var tx=await db.BeginTransactionAsync();
        await db.QuerySingleAsync<int>("SELECT Id FROM clients WHERE Id=@ClientId FOR UPDATE",new {ClientId=clientId},tx);
        var components=(await db.QueryAsync<string>("SELECT UPPER(Code) FROM salarycomponents WHERE Active=TRUE AND Taxable=TRUE AND Category IN ('Earning','Reimbursement')",transaction:tx)).ToHashSet();
        var sections=(await db.QueryAsync<string>("""
            SELECT UPPER(s.code) FROM tax_declaration_sections s JOIN tax_rule_versions v ON v.id=s.rule_version_id
            WHERE s.financial_year=@Fy AND s.active=TRUE AND v.active=TRUE AND v.is_published=TRUE AND (s.category='Exemption' OR s.code='HRA')
            """,new {Fy=fy},tx)).ToHashSet();
        if (rows.Any(row=>!components.Contains(row.ComponentCode)||!sections.Contains(row.SectionCode)))
            throw new InvalidOperationException("Select a taxable earning and a published exemption section for the tax year.");
        var auditBefore=await ReadComponentMappingsAsync(db,clientId,fy,tx);
        await db.ExecuteAsync("""
            INSERT INTO modulesettings (ModuleCode,client_id,IsEnabled,SettingsJson) VALUES (@Code,@ClientId,TRUE,@Json)
            ON DUPLICATE KEY UPDATE IsEnabled=TRUE,SettingsJson=@Json
            """,new { Code=$"{MappingModule}:{clientId}:{fy}",ClientId=clientId,Json=JsonSerializer.Serialize(rows,TaxJson) },tx);
        await db.ExecuteAsync("""
            INSERT INTO tax_rule_audit_logs (entity_name,entity_id,action,old_value_json,new_value_json,changed_by,change_reason)
            VALUES ('Salary tax component mapping',@ClientId,'Update',@Before,@After,@Actor,'Component exemptions for tax year')
            """,new {ClientId=clientId,Before=JsonSerializer.Serialize(auditBefore,TaxJson),After=JsonSerializer.Serialize(rows,TaxJson),Actor=actorId},tx);
        await tx.CommitAsync();
    }

    private static async Task<decimal> ComponentExemptionsAsync(MySqlConnection db, int clientId, string fy, int version, string regime,
        IEnumerable<ApprovedTaxClaim> claims, IReadOnlyDictionary<string, decimal> componentAmounts, IReadOnlyList<ReviewedHraPeriod> hraPeriods, MySqlTransaction? tx)
    {
        if (componentAmounts.Count==0) return 0;
        var mappings=await ReadComponentMappingsAsync(db,clientId,fy,tx);
        var amountsBySection=mappings.GroupBy(row=>row.SectionCode).ToDictionary(group=>group.Key,
            group=>group.Sum(row=>Math.Max(0,componentAmounts.GetValueOrDefault(row.ComponentCode))));
        var exemptions = claims.Where(row=>row.Code!="HRA" && row.Category.Equals("Exemption",StringComparison.OrdinalIgnoreCase))
            .Sum(row=>Math.Min(row.ApprovedAmount,amountsBySection.GetValueOrDefault(row.Code)));
        var approvedHra = claims.FirstOrDefault(row=>row.Code=="HRA")?.ApprovedAmount ?? 0;
        var mappedHra = amountsBySection.GetValueOrDefault("HRA");
        if (regime!="Old" || approvedHra<=0 || mappedHra<=0 || hraPeriods.Count==0) return exemptions;
        var rule=await db.QueryFirstOrDefaultAsync<TaxHraRule>("""
            SELECT h.metro_salary_percent MetroSalaryPercent,h.non_metro_salary_percent NonMetroSalaryPercent,
              h.rent_minus_basic_percent RentMinusBasicPercent
            FROM tax_hra_rules h LEFT JOIN tax_regimes r ON r.id=h.regime_id
            WHERE h.financial_year=@Fy AND h.rule_version_id=@Version AND h.active=TRUE AND h.is_applicable=TRUE AND h.formula_type='LeastOf'
              AND (COALESCE(h.regime_id,0)=0 OR r.code='Old') ORDER BY h.regime_id DESC,h.id DESC LIMIT 1
            """,new {Fy=fy,Version=version},tx);
        return rule is null ? exemptions : exemptions+Math.Min(Math.Min(approvedHra,mappedHra),hraPeriods.Sum(period=>SalaryTaxCalculation.HraExemption(period,rule)));
    }
}
