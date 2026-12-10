using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class TaxEngineRepository
{
    public async Task<EmployeeTaxProfile?> SaveEmployeeTaxProfileAsync(EmployeeTaxProfile profile, int actorId = 0)
    {
        var fy = string.IsNullOrWhiteSpace(profile.FinancialYear) ? CurrentFinancialYear() : profile.FinancialYear;
        if (!IsValidTaxYear(fy) || profile.Regime is not ("Old" or "New"))
            throw new InvalidOperationException("Choose a valid tax year and regime.");
        var inputs = profile.PayrollInputs ?? new();
        inputs.SourceReference = inputs.SourceReference?.Trim() ?? "";
        if (inputs.ReconciledTaxableSalary < 0 || inputs.ReconciledTds < 0 || inputs.OtherOrdinaryIncome < 0 ||
            inputs.SourceReference.Length > 500 ||
            (inputs.ReconciledTaxableSalary > 0 || inputs.ReconciledTds > 0 || inputs.OtherOrdinaryIncome > 0) && inputs.SourceReference.Length == 0)
            throw new InvalidOperationException("Enter nonnegative amounts and a source reference for reconciled salary, TDS or other income.");
        if (profile.Lines.Select(line=>line.SectionId).Distinct().Count()!=profile.Lines.Count)
            throw new InvalidOperationException("Each declaration section can be reviewed once per request.");
        var (start, end) = FinancialYearRange(fy);
        if ((inputs.ReconciledTaxableSalary > 0 || inputs.ReconciledTds > 0) &&
            (inputs.ReconciledThrough is not DateOnly cutoff || cutoff<DateOnly.FromDateTime(start) || cutoff>DateOnly.FromDateTime(end)))
            throw new InvalidOperationException("Set the last date covered by reconciled salary/TDS within this tax year.");
        var orderedHra = (inputs.HraPeriods ?? []).OrderBy(period => period.From).ToList();
        if (orderedHra.Any(period=>period.From<DateOnly.FromDateTime(start)||period.To>DateOnly.FromDateTime(end)||period.From>period.To||period.Hra<0||period.EligibleSalary<0||period.RentPaid<0)
            || orderedHra.Zip(orderedHra.Skip(1)).Any(pair=>pair.First.To>=pair.Second.From))
            throw new InvalidOperationException("Enter non-overlapping HRA periods within the tax year and nonnegative rent, salary and HRA.");
        inputs.HraPeriods = orderedHra;

        await using var db=Connection(); await db.OpenAsync();
        await using var tx=await db.BeginTransactionAsync();
        var clientId=await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM employees WHERE Id=@Id AND (@ClientId=0 OR ClientId=@ClientId) FOR UPDATE",new {Id=profile.EmployeeId,profile.ClientId},tx);
        if (!clientId.HasValue) return null;
        var args=new { profile.EmployeeId,ClientId=clientId.Value,Fy=fy,profile.Regime,Actor=actorId>0?(int?)actorId:null };
        var sections=(await db.QueryAsync<TaxDeclarationSection>("""
            SELECT s.id Id,s.code Code,s.limit_amount LimitAmount,s.proof_required ProofRequired
            FROM tax_declaration_sections s JOIN tax_rule_versions v ON v.id=s.rule_version_id
            WHERE s.financial_year=@Fy AND s.active=TRUE AND v.active=TRUE AND v.is_published=TRUE AND s.regime IN (@Regime,'Both')
            """,args,tx)).ToDictionary(row=>row.Id);
        var lines=profile.ReviewDeclarations ? profile.Lines.Where(row=>sections.ContainsKey(row.SectionId)).ToArray() : [];
        var uploadedProofRequired=await db.ExecuteScalarAsync<bool>("SELECT COALESCE(MAX(require_proof_upload),FALSE) FROM tax_client_settings WHERE client_id=@ClientId AND financial_year=@Fy AND active=TRUE",args,tx);
        var previous=await ReadPayrollTaxInputsAsync(db,profile.EmployeeId,clientId.Value,fy,tx);
        var poi=(await db.QueryAsync<SubmittedTaxLine>("""
            SELECT l.id Id,l.section_id SectionId,l.amount Amount,l.approved_amount ApprovedAmount,h.status HeaderStatus,a.public_id ProofPublicId
            FROM employee_tax_declaration_headers h JOIN employee_tax_declaration_lines l ON l.header_id=h.id
            LEFT JOIN entity_attachments a ON a.id=(SELECT MAX(p.id) FROM entity_attachments p WHERE p.client_id=h.client_id AND p.entity_type='TAX_DECLARATION_PROOF' AND p.entity_id=l.id AND p.is_current=TRUE AND p.is_deleted=FALSE)
            WHERE h.employee_id=@EmployeeId AND h.client_id=@ClientId AND h.financial_year=@Fy AND h.activity_code='POI'
            """,args,tx)).ToDictionary(row=>row.SectionId);
        foreach (var line in lines)
        {
            var section=sections[line.SectionId];
            if (section.Code=="HRA" && (line.PlannedAmount>0 || line.ApprovedAmount>0) && orderedHra.Count==0)
                throw new InvalidOperationException("Enter the reviewed rent and eligible salary periods before allowing an HRA exemption.");
            if (line.PlannedAmount<0 || line.ActualAmount<0 || line.ApprovedAmount<0 || line.ApprovedAmount>line.ActualAmount ||
                section.LimitAmount.HasValue && line.ApprovedAmount>section.LimitAmount.Value || (line.Remarks?.Length??0)>1000)
                throw new InvalidOperationException($"Review the amounts and statutory limit for {section.Code}.");
            if (poi.TryGetValue(line.SectionId,out var submitted) && submitted.HeaderStatus=="Submitted" &&
                (submitted.Id!=line.ProofLineId || submitted.Amount!=line.ActualAmount || submitted.ProofPublicId!=line.ProofPublicId))
                throw new InvalidOperationException($"The employee's {section.Code} submission changed. Reload the profile before reviewing it.");
            if (line.ApprovedAmount>0 && (section.ProofRequired||uploadedProofRequired) && (!poi.TryGetValue(line.SectionId,out var proof)||proof.ProofPublicId is null)
                && !(poi.TryGetValue(line.SectionId,out var legacy) && legacy.HeaderStatus=="Approved" && legacy.Amount==line.ActualAmount && legacy.ApprovedAmount==line.ApprovedAmount))
                throw new InvalidOperationException($"Review the uploaded proof before approving {section.Code}.");
        }
        await db.ExecuteAsync("""
            INSERT INTO employee_tax_regime_selections (employee_id,client_id,financial_year,regime,status,approved_by_user_id,approved_at)
            VALUES (@EmployeeId,@ClientId,@Fy,@Regime,'Approved',@Actor,CURRENT_TIMESTAMP)
            ON DUPLICATE KEY UPDATE client_id=@ClientId,regime=@Regime,status='Approved',approved_by_user_id=@Actor,approved_at=CURRENT_TIMESTAMP
            """,args,tx);
        if (lines.Length>0 && (lines.Any(line=>line.PlannedAmount>0)||await HasTaxHeaderAsync(db,tx,profile.EmployeeId,clientId.Value,fy,"IT_DECLARATION")))
            await ApproveTaxPhaseAsync(db,tx,profile.EmployeeId,clientId.Value,fy,"IT_DECLARATION",actorId,lines);
        if (lines.Length>0 && (lines.Any(line=>line.ApprovedAmount>0)||poi.Values.Any(row=>row.HeaderStatus is "Approved" or "Submitted")))
            await ApproveTaxPhaseAsync(db,tx,profile.EmployeeId,clientId.Value,fy,"POI",actorId,lines);
        if (previous.Resident != inputs.Resident || previous.ReconciledTaxableSalary != inputs.ReconciledTaxableSalary ||
            previous.ReconciledTds != inputs.ReconciledTds || previous.ReconciledThrough != inputs.ReconciledThrough ||
            previous.OtherOrdinaryIncome != inputs.OtherOrdinaryIncome || previous.SourceReference != inputs.SourceReference ||
            !previous.HraPeriods.SequenceEqual(inputs.HraPeriods))
        {
            await SavePayrollTaxInputsAsync(db,tx,profile.EmployeeId,clientId.Value,fy,inputs);
            await db.ExecuteAsync("INSERT INTO tax_rule_audit_logs(entity_name,entity_id,action,old_value_json,new_value_json,changed_by,change_reason) VALUES ('Employee tax inputs',@EmployeeId,'Update',@Before,@Inputs,@Actor,@Reason)",
                new {profile.EmployeeId,Before=JsonSerializer.Serialize(previous,TaxJson),Inputs=JsonSerializer.Serialize(inputs,TaxJson),args.Actor,Reason=$"Payroll tax inputs for {fy}"},tx);
        }
        await tx.CommitAsync();
        return await GetEmployeeTaxProfileAsync(profile.EmployeeId,fy,clientId.Value);
    }

    private static Task<bool> HasTaxHeaderAsync(MySqlConnection db,MySqlTransaction tx,int employeeId,int clientId,string fy,string phase) =>
        db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM employee_tax_declaration_headers WHERE employee_id=@EmployeeId AND client_id=@ClientId AND financial_year=@Fy AND activity_code=@Phase)",new {EmployeeId=employeeId,ClientId=clientId,Fy=fy,Phase=phase},tx);

    private static async Task ApproveTaxPhaseAsync(MySqlConnection db,MySqlTransaction tx,int employeeId,int clientId,string fy,string phase,int actorId,IEnumerable<EmployeeTaxProfileLine> lines)
    {
        var headerId=await db.ExecuteScalarAsync<long>("""
            INSERT INTO employee_tax_declaration_headers (employee_id,client_id,financial_year,activity_code,status,approved_by_user_id,approved_at)
            VALUES (@EmployeeId,@ClientId,@Fy,@Phase,'Approved',@Actor,CURRENT_TIMESTAMP)
            ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id),client_id=@ClientId,status='Approved',approved_by_user_id=@Actor,approved_at=CURRENT_TIMESTAMP;
            SELECT LAST_INSERT_ID();
            """,new {EmployeeId=employeeId,ClientId=clientId,Fy=fy,Phase=phase,Actor=actorId>0?(int?)actorId:null},tx);
        foreach (var line in lines)
        {
            var actual=phase=="POI";
            await db.ExecuteAsync("""
                INSERT INTO employee_tax_declaration_lines (header_id,section_id,amount,approved_amount,status,remarks)
                VALUES (@Id,@SectionId,@Amount,@Approved,'Approved',@Remarks)
                ON DUPLICATE KEY UPDATE amount=@Amount,approved_amount=@Approved,status='Approved',remarks=@Remarks
                """,new {Id=headerId,line.SectionId,Amount=actual?line.ActualAmount:line.PlannedAmount,Approved=actual?line.ApprovedAmount:line.PlannedAmount,Remarks=line.Remarks??""},tx);
        }
    }

    private sealed class SubmittedTaxLine
    {
        public long Id { get; set; }
        public int SectionId { get; set; }
        public decimal Amount { get; set; }
        public decimal? ApprovedAmount { get; set; }
        public string HeaderStatus { get; set; } = "";
        public Guid? ProofPublicId { get; set; }
    }
}
