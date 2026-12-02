using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed record SalaryTemplateBulkDeleteRequest(long[] TemplateIds, string? Version);
public sealed record SalaryTemplateBulkDeleteItem(long Id, string Name, bool Shared);
public sealed record SalaryTemplateBulkDeleteResult(int ClientId, SalaryTemplateBulkDeleteItem[] Templates,
    int AssignedEmployees, int PayrollResults, int ExcelBatches, string Version, string[] Problems, bool Deleted);

public partial class SettingsRepository
{
    private sealed class BulkDeleteEmployeeRef
    {
        public long Id { get; init; }
        public int EmployeeId { get; init; }
        public string TemplateId { get; init; } = "";
    }
    private sealed record BulkDeleteExcelRef(string Id, string Fingerprint);

    public async Task<SalaryTemplateBulkDeleteResult> BulkDeleteSalaryTemplatesAsync(
        int clientId, SalaryTemplateBulkDeleteRequest request, string actor)
    {
        var ids = request.TemplateIds;
        if (clientId <= 0 || ids is not { Length: >= 1 and <= 500 } || ids.Any(id => id <= 0) || ids.Distinct().Count() != ids.Length)
            throw new InvalidOperationException("Select 1 to 500 distinct salary templates from one client.");
        if (request.Version is not null && (request.Version.Length != 64 || !request.Version.All(Uri.IsHexDigit)))
            throw new InvalidOperationException("Review the selected salary templates before deleting.");

        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.Serializable);
        if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@clientId AND IsActive=TRUE)", new { clientId }, tx))
            throw new InvalidOperationException("The selected client is unavailable.");
        await db.ExecuteScalarAsync<int>("SELECT Id FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
        var templates = (await db.QueryAsync<DeletionHeader>("""
            SELECT Id,ClientId,ClientRef,Name,AnnualCtc,Active FROM salarystructures WHERE Id IN @ids ORDER BY Id FOR UPDATE
            """, new { ids }, tx)).ToArray();
        var owners = templates.ToDictionary(row => row.Id, row => ReadClientRefs(new JsonObject
        {
            ["clientId"] = string.IsNullOrWhiteSpace(row.ClientRef) ? row.ClientId.ToString(CultureInfo.InvariantCulture) : row.ClientRef
        }) ?? []);
        if (templates.Length != ids.Length || templates.Any(row => !owners[row.Id].Contains(clientId)
            || row.ClientId > 0 && !owners[row.Id].Contains(row.ClientId)))
            throw new InvalidOperationException("Select templates linked to this client. Global templates and templates owned by another client are outside this selection.");

        var templateKeys = templates.Select(row => row.Id.ToString(CultureInfo.InvariantCulture)).ToArray();
        var ownedKeys = templates.Where(row => owners[row.Id].Count == 1).Select(row => row.Id.ToString(CultureInfo.InvariantCulture)).ToArray();
        var args = new { clientId, ids, templateKeys, ownedKeys };
        var lineVersions = await db.QueryAsync<string>("""
            SELECT SHA2(CONCAT_WS('|',Id,StructureId,ComponentId,ValueText,CalculationType,Formula,BaseComponent,ProRataOverride,RoundingMode,SortOrder),256)
            FROM salarystructurelines WHERE StructureId IN @ids ORDER BY StructureId,Id FOR UPDATE
            """, args, tx);
        var tables = (await db.QueryAsync<string>("SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()", transaction: tx))
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var problems = new List<string>();
        var assignments = new List<BulkDeleteEmployeeRef>();
        var sources = new[] {
            ("employees", "Id", "SalaryStructureId"),
            ("employee_it0008_basic_pay", "EmployeeId", "SalaryStructureId"),
            ("employee_salary_template_policies", "EmployeeId", "SalaryStructureId"),
            ("employee_payroll_location_assignments", "employee_id", "salary_structure_id"),
        };
        foreach (var (table, employeeKey, templateKey) in sources.Where(source => tables.Contains(source.Item1)))
        {
            var clientKey = table == "employee_payroll_location_assignments" ? "client_id" : "ClientId";
            var idKey = table == "employee_salary_template_policies" ? employeeKey : "Id";
            assignments.AddRange(await db.QueryAsync<BulkDeleteEmployeeRef>(
                $"SELECT {idKey} Id,{employeeKey} EmployeeId,{templateKey} TemplateId FROM {table} WHERE {clientKey}=@clientId AND {templateKey} IN @templateKeys ORDER BY {idKey}", args, tx));
            if (ownedKeys.Length > 0 && await db.ExecuteScalarAsync<bool>(
                $"SELECT EXISTS(SELECT 1 FROM {table} WHERE {clientKey}<>@clientId AND {templateKey} IN @ownedKeys)", args, tx))
                problems.Add("A selected template has an assignment outside this client. That assignment must be resolved separately.");
        }
        var payroll = await PayRunRepository.BulkTemplatePayrollAsync(db, tx, clientId, ids, actor, false);
        problems.AddRange(payroll.Problems);
        var batches = tables.Contains("excel_payslip_batches")
            ? (await db.QueryAsync<BulkDeleteExcelRef>("""
                SELECT id Id,SHA2(CONCAT_WS('|',batch_json,send_state_json),256) Fingerprint FROM excel_payslip_batches
                WHERE client_id=@clientId AND JSON_UNQUOTE(JSON_EXTRACT(batch_json,'$.salaryTemplateId')) IN @templateKeys ORDER BY id
                """, args, tx)).ToArray() : [];
        var batchIds = batches.Select(row => row.Id).ToArray();
        var batchArgs = new { clientId, batchIds };
        if (batchIds.Length > 0 && await db.ExecuteScalarAsync<bool>("""
            SELECT EXISTS(SELECT 1 FROM excel_payslip_batches b WHERE b.client_id=@clientId AND b.id NOT IN @batchIds
              AND JSON_UNQUOTE(JSON_EXTRACT(b.batch_json,'$.parentBatchId')) IN @batchIds)
            """, batchArgs, tx))
            problems.Add("A retained Excel payslip batch uses one of these batches as its source.");
        if (batchIds.Length > 0 && tables.Contains("excel_payslip_calculation_sources") && await db.ExecuteScalarAsync<bool>("""
            SELECT EXISTS(SELECT 1 FROM excel_payslip_calculation_sources WHERE client_id=@clientId AND batch_id NOT IN @batchIds
              AND JSON_UNQUOTE(JSON_EXTRACT(source_json,'$.sourceBatchId')) IN @batchIds)
            """, batchArgs, tx))
            problems.Add("A retained Excel payslip calculation uses one of these batches as its source.");
        var version = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
            new { clientId, templates, lineVersions, assignments, batches, payroll, problems })));
        var result = new SalaryTemplateBulkDeleteResult(clientId, templates.Select(row => new SalaryTemplateBulkDeleteItem(
            row.Id, row.Name, owners[row.Id].Count > 1)).ToArray(), assignments.Select(row => row.EmployeeId).Distinct().Count(),
            payroll.Count, batches.Length, version, problems.Distinct().ToArray(), false);
        if (request.Version is null) return result;
        if (version != request.Version)
            throw new DBConcurrencyException("Records changed. Review the current selection again.");
        if (result.Problems.Length > 0)
            throw new InvalidOperationException(string.Join(" ", result.Problems));

        var applied = await PayRunRepository.BulkTemplatePayrollAsync(db, tx, clientId, ids, actor, true);
        if (applied.Version != payroll.Version || applied.Problems.Length > 0)
            throw new DBConcurrencyException("Payroll changed. Review the current selection again.");
        await RemoveTemplateExcelBatchesAsync(db, tx, clientId, batchIds, tables);
        await ClearBulkTemplateAssignmentsAsync(db, tx, clientId, templateKeys, tables, actor);

        // Clear only this client's mappings. Other clients retain the original shared template and lines.
        foreach (var row in templates)
        {
            foreach (var mapping in await ReadEditableExcelMappingsAsync(db, tx, clientId, row.Id, includeDrafts: false))
                await UnlinkExcelMappingAsync(db, tx, clientId, row.Id, mapping);
            var remaining = owners[row.Id].Where(owner => owner != clientId).ToArray();
            if (remaining.Length > 0)
            {
                await db.ExecuteAsync("UPDATE salarystructures SET ClientId=@primary,ClientRef=@scope WHERE Id=@id",
                    new { id = row.Id, primary = remaining.Contains(row.ClientId) ? row.ClientId : remaining[0], scope = string.Join(",", remaining) }, tx);
            }
            else
            {
                await PayrollDataTableStore.ReserveDeletedTemplateIdAsync(db, tx, clientId, row.Id);
                await db.ExecuteAsync("DELETE FROM salarystructurelines WHERE StructureId=@id; DELETE FROM salarystructures WHERE Id=@id",
                    new { id = row.Id }, tx);
            }
        }
        await tx.CommitAsync();
        return result with { Deleted = true };
    }

    private async Task ClearBulkTemplateAssignmentsAsync(MySqlConnection db, MySqlTransaction tx, int clientId, string[] templateKeys,
        HashSet<string> tables, string actor)
    {
        var args = new { clientId, templateKeys, actor };
        if (tables.Contains("employee_audit_trail"))
            await db.ExecuteAsync("""
                INSERT INTO employee_audit_trail(EmployeeId,EmployeeCode,ActionType,InfotypeCode,FieldName,OldValue,NewValue,EffectiveFrom,ChangedBy)
                SELECT Id,EmployeeCode,'Bulk salary template delete','0008','SalaryStructureId',SalaryStructureId,'',UTC_DATE(),@actor
                FROM employees WHERE ClientId=@clientId AND SalaryStructureId IN @templateKeys
                """, args, tx);
        await db.ExecuteAsync("UPDATE employees SET SalaryStructureId='' WHERE ClientId=@clientId AND SalaryStructureId IN @templateKeys", args, tx);
        if (tables.Contains("employee_salary_template_policies"))
            await db.ExecuteAsync("DELETE FROM employee_salary_template_policies WHERE ClientId=@clientId AND SalaryStructureId IN @templateKeys", args, tx);
        if (tables.Contains("employee_it0008_basic_pay"))
        {
            var historyIds = (await db.QueryAsync<long>("SELECT Id FROM employee_it0008_basic_pay WHERE ClientId=@clientId AND SalaryStructureId IN @templateKeys", args, tx)).ToHashSet();
            if (historyIds.Count > 0)
            {
                var indexes = await db.QueryAsync<(string Code, string Json)>("""
                    SELECT ModuleCode,CAST(SettingsJson AS CHAR) FROM modulesettings
                    WHERE client_id=@clientId AND ModuleCode LIKE 'reported-input-e:%'
                    """, args, tx);
                var keys = historyIds.SelectMany(id => new[] { ReportedPeriodHistoricalInputStore.Key(id), $"named-input-h:{id}" })
                    .Concat(indexes.Where(item => historyIds.Contains(ReportedPeriodHistoricalInputStore.ReadIndexForCleanup(item.Json, configuration).HistoryId)).Select(item => item.Code)).ToArray();
                await db.ExecuteAsync("DELETE FROM modulesettings WHERE client_id=@clientId AND ModuleCode IN @keys", new { clientId, keys }, tx);
                await db.ExecuteAsync("UPDATE employee_it0008_basic_pay SET SalaryStructureId='' WHERE ClientId=@clientId AND Id IN @historyIds", new { clientId, historyIds }, tx);
            }
        }
        if (tables.Contains("employee_infotype_records"))
            foreach (var path in new[] { "$.SalaryStructureId", "$.salaryStructureId", "$.RecurringInputs.TemplateId", "$.RecurringInputs.PolicyAtAssignment" })
                await db.ExecuteAsync("""
                    UPDATE employee_infotype_records SET DataJson=JSON_REMOVE(DataJson,@path)
                    WHERE ClientId=@clientId AND InfotypeCode='0008' AND JSON_UNQUOTE(JSON_EXTRACT(DataJson,@path)) IN @templateKeys
                    """, new { clientId, templateKeys, path }, tx);
        if (tables.Contains("employee_payroll_location_assignments"))
            await db.ExecuteAsync("""
                DELETE m FROM modulesettings m JOIN employee_payroll_location_assignments a
                  ON m.client_id=a.client_id AND m.ModuleCode=CONCAT('named-input-a:',a.id)
                WHERE a.client_id=@clientId AND a.salary_structure_id IN @templateKeys;
                DELETE FROM employee_payroll_location_assignments WHERE client_id=@clientId AND salary_structure_id IN @templateKeys
                """, args, tx);
        var profileKeys = templateKeys.SelectMany(id => new[] { ReviewedNamedFormulaInputs.ProfileKey(id), ReportedPeriodInputProfileStore.Key(id) }).ToArray();
        await db.ExecuteAsync("DELETE FROM modulesettings WHERE client_id=@clientId AND ModuleCode IN @profileKeys", new { clientId, profileKeys }, tx);

        var location = await LocationSalaryRulesRepository.ReadAsync(db, tx, clientId, true);
        if (location.Bindings.RemoveAll(binding => templateKeys.Contains(binding.TemplateId)) > 0)
        {
            location.Revision = checked(location.Revision + 1);
            location.UpdatedAtUtc = DateTime.UtcNow;
            location.UpdatedBy = actor;
            await ClientModuleSettings.WriteVerifiedAsync(db, tx, clientId, LocationSalaryRules.ModuleCode,
                JsonSerializer.Serialize(location, LocationSalaryRules.Json));
        }
        var pf = await PfPolicyRepository.ReadVersionsAsync(db, tx, clientId, true);
        if (pf.RemoveAll(row => templateKeys.Contains(row.SalaryStructureId)) > 0)
            await db.ExecuteAsync("""
                UPDATE modulesettings SET SettingsJson=JSON_SET(SettingsJson,'$.pfPolicyVersions',CAST(@json AS JSON))
                WHERE client_id=@clientId AND ModuleCode='payroll'
                """, new { clientId, json = JsonSerializer.Serialize(pf, new JsonSerializerOptions(JsonSerializerDefaults.Web)) }, tx);
    }

    private static async Task RemoveTemplateExcelBatchesAsync(MySqlConnection db, MySqlTransaction tx, int clientId,
        string[] batchIds, HashSet<string> tables)
    {
        if (batchIds.Length == 0) return;
        var args = new { clientId, batchIds, legacyKeys = batchIds.Select(id => "excel_payslip:" + id).ToArray() };
        if (tables.Contains("notification_queue"))
        {
            var predicate = """
                ClientId=@clientId AND ResourceType IN ('ExcelPayslipBatch','ExcelPayslipEmailRequest')
                AND SUBSTRING_INDEX(ResourceId,':',1) IN @batchIds
                """;
            if (await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM notification_queue WHERE " + predicate +
                " AND Status IN ('Processing','Sending'))", args, tx))
                throw new InvalidOperationException("A selected Excel payslip email is being sent. Try again when it finishes.");
            await db.ExecuteAsync("UPDATE notification_queue SET Status='Cancelled',ErrorMessage='Salary template deleted.' WHERE " +
                predicate + " AND SentAt IS NULL AND Status IN ('Pending','Retry','Failed','PayslipPdfPending','PayslipPdfRetry')", args, tx);
        }
        foreach (var table in new[] { "excel_payslip_batch_originals", "excel_payslip_calculation_sources", "excel_payroll_setup_imports" }.Where(tables.Contains))
            await db.ExecuteAsync($"DELETE FROM {table} WHERE client_id=@clientId AND batch_id IN @batchIds", args, tx);
        await db.ExecuteAsync("""
            DELETE FROM modulesettings WHERE client_id=@clientId AND ModuleCode IN @legacyKeys;
            DELETE FROM excel_payslip_batches WHERE client_id=@clientId AND id IN @batchIds
            """, args, tx);
    }
}
