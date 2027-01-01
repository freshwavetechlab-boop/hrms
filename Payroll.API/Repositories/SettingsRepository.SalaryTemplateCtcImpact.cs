using System.Data;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dapper;
using Microsoft.AspNetCore.DataProtection;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class SettingsRepository
{
    internal static bool CanReviewSalaryImpact(AuthUser actor, int clientId) =>
        SelectedClientAccess.Allows(actor, clientId) && PayrollAdvisorService.CanAccess(actor, clientId)
        && actor.Permissions.Contains("employees.manage", StringComparer.OrdinalIgnoreCase);

    public async Task<SalaryTemplateCtcImpact?> PreviewSalaryTemplateCtcImpactAsync(int clientId, long templateId,
        SalaryTemplateCtcImpactRequest request, AuthUser actor, IDataProtector protector)
    {
        if (request?.Expected is null || request.Template is null || !CanReviewSalaryImpact(actor, clientId))
            throw new InvalidOperationException("Open an editable salary template and review its CTC impact.");
        var draft = request.Template;
        var annualCtc = ValidateTemplateDraft(draft);
        var month = request.EffectiveMonth;

        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true);
        var scope = await ReadDeletionScopeAsync(db, tx, clientId, templateId, locked: false);
        if (scope is null || scope.Value.Owners.Count != 1 || scope.Value.Header.ClientId > 0 && scope.Value.Header.ClientId != clientId)
            return null;
        var published = CreatePreviousTemplate(scope.Value.Header, await ReadTemplateLinesAsync(db, tx, templateId));
        var current = RevisionTemplateContent(published);
        var wanted = TemplateContent(draft.Name.Trim(), annualCtc, draft.Active, draft.PfCappingEnabled, draft.Lines);
        RequireExpectedTemplate(current, request.Expected);
        await RequireEditableTemplateAsync(db, tx, templateId);
        var cutover = await SalaryTemplateRevisionStore.ResolveCutoverAsync(db, tx, clientId, templateId, month);
        var pending = await SalaryTemplateRevisionStore.ReadPendingAsync(db, tx, clientId, templateId);
        var previous = pending?.Previous ?? published;
        var baseline = RevisionTemplateContent(previous);
        if (SalaryTemplateRevisionStore.IsApprovedVersion(request.DraftVersion))
        {
            if (pending is not null || !draft.Active || !JsonNode.DeepEquals(current, wanted)
                || await ReadSalaryTemplateDraftAsync(db, tx, clientId, templateId) is not null)
                throw new DBConcurrencyException("Reopen the saved salary template and review the current revision.");
            await RequireApprovedMoveAsync(db, tx, clientId, templateId, cutover, request.DraftVersion!);
        }
        else
        {
            if (pending is not null && !string.Equals(pending.Version, request.DraftVersion, StringComparison.Ordinal))
                throw new DBConcurrencyException("Reopen the saved salary template and review the current revision.");
            RequireRevisionChange(previous, draft, baseline, wanted);
        }
        var rows = await PayRunRepository.CalculateSalaryTemplateCtcImpactAsync(db, tx, clientId, templateId, month,
            cutover.ReviewBaseline?.Previous ?? previous, draft, cutover.ReviewBaseline?.PreviousBindings ?? pending?.PreviousBindings);
        var token = protector.Protect(RevisionFingerprint(clientId, templateId, actor.Id, month, baseline, wanted, cutover, rows));
        await tx.CommitAsync();
        return new(rows, token);
    }

    private static async Task ApplyReviewedTemplateRevisionAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId,
        SalaryTemplateRevisionConfirmation confirmation, AuthUser actor, IDataProtector protector, SalaryTemplateCreateRequest previous,
        SalaryTemplateCreateRequest draft, JsonObject current, JsonObject wanted, IReadOnlyList<LocationSalaryBinding>? previousBindings = null)
    {
        var month = confirmation.EffectiveMonth;
        var movingApprovedRevision = SalaryTemplateRevisionStore.IsApprovedVersion(confirmation.DraftVersion);
        if (!movingApprovedRevision) RequireRevisionChange(previous, draft, current, wanted);
        if (string.IsNullOrEmpty(confirmation.ReviewToken) || confirmation.ReviewToken.Length > 2000)
            throw new InvalidOperationException("Review the employee CTC impact before applying this salary revision.");
        string fingerprint;
        try { fingerprint = protector.Unprotect(confirmation.ReviewToken); }
        catch (Exception error) when (error is CryptographicException or FormatException)
        {
            throw new DBConcurrencyException("The CTC impact review is no longer valid. Review the current amounts again.");
        }

        var cutover = await SalaryTemplateRevisionStore.ResolveCutoverAsync(db, tx, clientId, templateId, month);
        if (movingApprovedRevision)
            await RequireApprovedMoveAsync(db, tx, clientId, templateId, cutover, confirmation.DraftVersion!);
        await db.QueryAsync<int>("SELECT Id FROM employees WHERE ClientId=@clientId AND IsActive=TRUE ORDER BY Id FOR UPDATE",
            new { clientId }, tx);
        var componentIds = previous.Lines.Concat(draft.Lines)
            .Select(line => long.TryParse(line.ComponentId, NumberStyles.None, CultureInfo.InvariantCulture, out var id) ? id : 0)
            .Where(id => id > 0).Distinct().ToArray();
        if (componentIds.Length > 0)
            await db.QueryAsync<long>("SELECT Id FROM salarycomponents WHERE Id IN @componentIds ORDER BY Id LOCK IN SHARE MODE",
                new { componentIds }, tx);
        var rows = await PayRunRepository.CalculateSalaryTemplateCtcImpactAsync(db, tx, clientId, templateId, month,
            cutover.ReviewBaseline?.Previous ?? previous, draft, cutover.ReviewBaseline?.PreviousBindings ?? previousBindings);
        var freshFingerprint = RevisionFingerprint(clientId, templateId, actor.Id, month, current, wanted, cutover, rows);
        if (!string.Equals(fingerprint, freshFingerprint, StringComparison.Ordinal))
            throw new DBConcurrencyException("The employee CTC impact changed. Review the current amounts before applying this revision.");
        await SalaryTemplateRevisionStore.ReplaceAsync(db, tx, clientId, templateId, month, cutover.PreviousEffectiveMonth,
            previous, rows, previousBindings, cutover.EarlierBaseline);
    }

    private static async Task RequireApprovedMoveAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId,
        SalaryTemplateRevisionStore.RevisionCutover cutover, string version)
    {
        var approved = await SalaryTemplateRevisionStore.ReadLatestApprovedAsync(db, tx, clientId, templateId);
        if (approved is null || !string.Equals(version, approved.Version, StringComparison.Ordinal))
            throw new DBConcurrencyException("The approved revision changed. Reopen it and review the CTC impact again.");
        if (cutover.ReviewBaseline is null)
            throw new InvalidOperationException($"Choose a payroll month before the approved revision ({approved.EffectiveMonth}).");
    }

    private static async Task RequireNoRevisionNeededAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long templateId)
    {
        if (await SalaryTemplateRevisionStore.HasRevisionsAsync(db, tx, clientId, templateId))
            throw new DBConcurrencyException("Review the employee CTC impact to save this salary template change.");

        var currentMonth = EmployeeEmploymentRules.Today.ToString("yyyy-MM", CultureInfo.InvariantCulture);
        var employees = await PayRunRepository.ReadSalaryTemplateRevisionEmployeeIdsAsync(db, tx, clientId, templateId, currentMonth);
        if (employees.Length > 0)
            throw new DBConcurrencyException("Review the employee CTC impact to save this salary template change.");
    }

    private static bool HasPayrollChanges(JsonObject current, JsonObject wanted) =>
        !JsonNode.DeepEquals(current["lines"], wanted["lines"])
        || !JsonNode.DeepEquals(current["pfCappingEnabled"], wanted["pfCappingEnabled"])
        || !JsonNode.DeepEquals(current["annualCtc"], wanted["annualCtc"]);

    private static JsonObject RevisionTemplateContent(SalaryTemplateCreateRequest template) =>
        TemplateContent(template.Name, ParseTemplateAnnualCtc(template.AnnualCtc), template.Active, template.PfCappingEnabled, template.Lines);

    private static void RequireRevisionChange(SalaryTemplateCreateRequest previous, SalaryTemplateCreateRequest draft,
        JsonObject current, JsonObject wanted)
    {
        if (!previous.Active || !draft.Active || !HasPayrollChanges(current, wanted))
            throw new InvalidOperationException("Review a salary change to an active template before applying it to employees.");
    }

    private static string RevisionFingerprint(int clientId, long templateId, int userId, string month, JsonObject current,
        JsonObject wanted, SalaryTemplateRevisionStore.RevisionCutover cutover, IReadOnlyList<SalaryTemplateCtcImpactRow> rows) =>
        Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(new
        {
            clientId, templateId, userId, month, current, wanted, cutover, rows = rows.OrderBy(row => row.EmployeeId)
        }, TemplateUpdateJson)));

    private static SalaryTemplateCreateRequest CreatePreviousTemplate(DeletionHeader header, List<StoredTemplateLine> lines) => new()
    {
        Name = header.Name,
        AnnualCtc = header.AnnualCtc.ToString("0.00", CultureInfo.InvariantCulture),
        Active = header.Active,
        PfCappingEnabled = header.PfCappingEnabled,
        Lines = lines.Select(row => row.Line).ToList()
    };

    private static decimal ValidateTemplateDraft(SalaryTemplateCreateRequest draft)
    {
        if (string.IsNullOrWhiteSpace(draft.Name) || draft.Name.Trim().Length > 200 || draft.Lines is not { Count: >= 1 and <= 100 }
            || draft.Lines.Any(line => line is null || string.IsNullOrWhiteSpace(line.ComponentId))
            || draft.Lines.Select(line => line.ComponentId).Distinct(StringComparer.Ordinal).Count() != draft.Lines.Count)
            throw new InvalidOperationException("Name the template and select up to 100 distinct saved components.");
        ValidateTemplateRounding(draft.Lines);
        return ParseTemplateAnnualCtc(draft.AnnualCtc);
    }

    private static void RequireExpectedTemplate(JsonObject current, SalaryTemplateCreateRequest expected)
    {
        if (!JsonNode.DeepEquals(current, TemplateContent(expected.Name, ParseTemplateAnnualCtc(expected.AnnualCtc), expected.Active, expected.PfCappingEnabled, expected.Lines)))
            throw new DBConcurrencyException("This salary template changed after you opened it. Reopen the current template and review your edit.");
    }

    private static async Task RequireEditableTemplateAsync(MySqlConnection db, MySqlTransaction tx, long templateId)
    {
        var key = templateId.ToString(CultureInfo.InvariantCulture);
        var managedKeys = new[] { ReviewedNamedFormulaInputs.ProfileKey(key), ReportedPeriodInputProfileStore.Key(key) };
        if (await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM modulesettings WHERE ModuleCode IN @managedKeys)",
                new { managedKeys }, tx))
            throw new DBConcurrencyException("This template has reviewed payroll inputs. Use its reviewed configuration workflow to change it.");
    }
}
