using System.Data;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class PayslipDesignRepository
{
    private sealed record DeleteSetting(int ClientId, string ModuleCode, bool IsEnabled, string Payload);
    private sealed record DeleteWitness(string StateHash, int ActorId, DateTime ExpiresUtc);
    private sealed record DeletePlan(PayslipTemplateDeletePreview Preview, string StateHash, List<string> SettingCodes);
    internal static string RetiredPayslipId(long id) => $"payslip.retired:{id}";
    private const string PayslipSaveRequestPrefix = "payslip.design.request:";
    private const string RetiredSaveRequestPrefix = "payslip.retired.request:";

    private static void RequirePayslipDeleteAccess(int clientId, AuthUser actor)
    {
        bool allowed = clientId == 0
            ? SelectedClientAccess.IsUnrestrictedAdministrator(actor) && (actor.Roles.Contains("super_admin", StringComparer.OrdinalIgnoreCase)
                || actor.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase))
            : CanManage(actor, clientId);
        if (!allowed) throw new UnauthorizedAccessException();
    }

    public async Task<PayslipTemplateDeletePreview> DeletePreviewAsync(long id, int clientId, AuthUser actor)
    {
        RequirePayslipDeleteAccess(clientId, actor);
        await using var db = Db();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true);
        var plan = await PlanPayslipDeleteAsync(db, tx, id, clientId, false);
        await tx.CommitAsync();
        if (!plan.Preview.CanDelete) return plan.Preview;
        var token = new DeleteWitness(plan.StateHash, actor.Id, DateTime.UtcNow.AddMinutes(15));
        return plan.Preview with { PreviewToken = protector.ProtectPayslipDesign(JsonSerializer.Serialize(token, Json)) };
    }

    public async Task HardDeleteAsync(long id, PayslipTemplateDeleteRequest request, AuthUser actor)
    {
        RequirePayslipDeleteAccess(request.ClientId, actor);
        const string refresh = "This deletion preview has expired or changed. Open a new preview before deleting.";
        var plain = request.PreviewToken is { Length: > 0 and < 3000 } ? protector.UnprotectPayslipDesign(request.PreviewToken) : null;
        var witness = plain is null ? null : JsonSerializer.Deserialize<DeleteWitness>(plain, Json);
        if (witness is null || witness.ActorId != actor.Id || witness.ExpiresUtc < DateTime.UtcNow)
            throw new InvalidOperationException(refresh);
        await using var db = Db();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead);
        if (request.ClientId > 0)
            await db.QueryAsync<int>("SELECT Id FROM clients WHERE Id=@ClientId FOR UPDATE", request, tx);
        var plan = await PlanPayslipDeleteAsync(db, tx, id, request.ClientId, true);
        if (!plan.Preview.CanDelete) throw new InvalidOperationException(string.Join(" ", plan.Preview.Blockers));
        if (plan.StateHash != witness.StateHash || witness.ExpiresUtc < DateTime.UtcNow) throw new InvalidOperationException(refresh);
        if (plan.Preview.HasMappings && !request.RemoveMappings)
            throw new InvalidOperationException("Confirm removal of the template's owned mappings before deleting.");
        var args = new { request.ClientId, Id = id, Codes = plan.SettingCodes, Retirement = RetiredPayslipId(id) };
        if (plan.SettingCodes.Count > 0)
        {
            // A replay of an old reviewed create has Id=0. Retire only its opaque request key.
            await db.ExecuteAsync("""
                INSERT INTO modulesettings(client_id,ModuleCode,IsEnabled,SettingsJson)
                SELECT client_id, CONCAT(@RetiredPrefix,SUBSTRING(ModuleCode,CHAR_LENGTH(@SavePrefix)+1)), FALSE, JSON_OBJECT()
                FROM modulesettings WHERE client_id=@ClientId AND ModuleCode IN @Codes AND ModuleCode LIKE CONCAT(@SavePrefix,'%')
                """, new { request.ClientId, Codes = plan.SettingCodes, RetiredPrefix = RetiredSaveRequestPrefix, SavePrefix = PayslipSaveRequestPrefix }, tx);
            if (await db.ExecuteAsync("DELETE FROM modulesettings WHERE client_id=@ClientId AND ModuleCode IN @Codes", args, tx) != plan.SettingCodes.Count)
                throw new InvalidOperationException(refresh);
        }
        if (await db.ExecuteAsync("DELETE FROM paysliptemplates WHERE Id=@Id AND ClientId=@ClientId", args, tx) != 1)
            throw new InvalidOperationException(refresh);
        // Older setup clients can post a full list with caller-assigned IDs. Keep only the ID
        // reservation so those clients cannot silently recreate a permanently deleted row.
        await db.ExecuteAsync("INSERT INTO modulesettings(client_id,ModuleCode,IsEnabled,SettingsJson) VALUES(@ClientId,@Retirement,FALSE,JSON_OBJECT())", args, tx);
        await tx.CommitAsync();
    }

    private async Task<DeletePlan> PlanPayslipDeleteAsync(MySqlConnection db, MySqlTransaction tx, long id, int clientId, bool locked)
    {
        var suffix = locked ? " FOR UPDATE" : "";
        var args = new { Id = id, ClientId = clientId, Profile = Code(id) };
        var rows = (await db.QueryAsync<PayslipDesignTemplate>("SELECT * FROM paysliptemplates WHERE ClientId=0 OR ClientId=@ClientId ORDER BY Id" + suffix, args, tx)).AsList();
        var template = rows.Find(row => row.Id == id && row.ClientId == clientId)
            ?? throw new InvalidOperationException("This payslip template is unavailable in the selected scope. Refresh the table.");
        var refs = SettingsRepository.ReadClientRefs(template.ClientRef);
        if (!string.IsNullOrWhiteSpace(template.ClientRef) && (clientId == 0 ? refs is not { Count: 0 } : refs is not { Count: 1 } || refs[0] != clientId))
            throw new InvalidOperationException("This template has shared or inconsistent client assignments. It cannot be deleted from this scope.");

        var impact = new List<string>();
        var blockers = new List<string>();
        var settings = (await db.QueryAsync<DeleteSetting>("""
            SELECT client_id ClientId,ModuleCode,IsEnabled,CAST(SettingsJson AS CHAR) Payload FROM modulesettings
            WHERE ModuleCode=@Profile OR (client_id=@ClientId AND ModuleCode LIKE 'payslip.design.request:%')
            ORDER BY client_id,ModuleCode
            """ + suffix, args, tx)).AsList();
        var owned = new List<DeleteSetting>();
        PayslipDesignProfile? design = null;
        foreach (var row in settings)
        {
            if (row.ClientId != clientId)
            {
                blockers.Add("A different client owns a design profile for this template ID. Check the assignment before deleting.");
                continue;
            }
            var encoded = JsonSerializer.Deserialize<ProtectedProfile>(row.Payload, Json)?.Value;
            var data = encoded is null ? null : protector.UnprotectPayslipDesign(encoded);
            if (data is null) throw new InvalidOperationException("Saved payslip metadata could not be authenticated. Review its ownership before deleting.");
            if (string.Equals(row.ModuleCode, args.Profile, StringComparison.OrdinalIgnoreCase))
            {
                design = JsonSerializer.Deserialize<PayslipDesignProfile>(data, Json);
                if (design is null || design.TemplateId != id || design.ClientId != clientId || design.Fields is null)
                    throw new InvalidOperationException("The saved design profile does not match this client and template.");
                owned.Add(row);
            }
            else
            {
                var receipt = JsonSerializer.Deserialize<Receipt>(data, Json);
                if (receipt is not { TemplateId: > 0 } || string.IsNullOrEmpty(receipt.RequestHash))
                    throw new InvalidOperationException("The owner of a payslip save receipt could not be verified.");
                if (receipt.TemplateId == id) owned.Add(row);
            }
        }
        var mappingCount = design?.Fields.Count ?? 0;
        if (design != null)
        {
            impact.Add($"Deleting this reviewed design removes its {mappingCount} field mappings" +
                (mappingCount == 0 ? "." : $" ({string.Join(", ", design.Fields.Select(field => field.Label))})."));
            if (design.PayPeriods is { } periods)
                impact.Add($"It covers {string.Join(", ", periods)}. Its retained Classic layout for other months will also be removed.");
        }
        var receipts = owned.Count - (design is null ? 0 : 1);
        if (receipts > 0) impact.Add($"{receipts} save receipt(s) owned by this design will be removed.");
        blockers.AddRange(await PayslipDeletionHistoryBlockersAsync(db, tx, template, design));

        var ordered = rows.Where(row => row.Active).OrderByDescending(row => row.ClientId == clientId).ThenByDescending(row => row.Id).ToArray();
        var current = ordered.FirstOrDefault();
        var next = ordered.FirstOrDefault(row => row.Id != id);
        static string Describe(PayslipDesignTemplate? row) => row is null ? "the application's built-in payslip layout"
            : $"{row.Name} (#{row.Id}, {(row.ClientId == 0 ? "global" : "client")} template)";
        if (current?.Id == id && clientId == 0)
        {
            var clients = await db.ExecuteScalarAsync<int>("""
                SELECT COUNT(*) FROM clients c WHERE c.IsActive=TRUE AND NOT EXISTS
                (SELECT 1 FROM paysliptemplates p WHERE p.ClientId=c.Id AND p.Active=TRUE)
                """, transaction: tx);
            impact.Add($"This is the effective global default for {clients} active client(s) without their own active template. After deletion they will use {Describe(next)}.");
        }
        else if (current?.Id == id) impact.Add($"This client currently uses this template. After deletion it will use {Describe(next)}.");
        else impact.Add($"This is not the effective template. The current selection remains {Describe(current)}.");

        if (current?.Id == id && next?.Theme == NativePayslipDesignService.Theme && next.ClientId > 0)
        {
            var fallbackDesign = await ReadProfileAsync(db, next.ClientId, next.Id, tx);
            if (fallbackDesign?.PayPeriods is { } months)
                impact.Add($"{Describe(next)} applies in {string.Join(", ", months)}. Outside those months it uses its retained Classic layout {fallbackDesign.PreviousClassicTemplate?.Name}.");
        }
        var preview = new PayslipTemplateDeletePreview(id, clientId, template.Name, template.Active, blockers.Count == 0,
            design != null, mappingCount, impact, blockers, "");
        var state = Hash(JsonSerializer.Serialize(new { Action = "HardDeletePayslipTemplate", Template = template, template.ClientRef,
            Effective = current, Replacement = next, Owned = owned.Select(row => new { row.ModuleCode, row.IsEnabled, Hash = Hash(row.Payload) }),
            Impact = impact, Blockers = blockers }, Json));
        return new(preview, state, owned.Select(row => row.ModuleCode).ToList());
    }
}
