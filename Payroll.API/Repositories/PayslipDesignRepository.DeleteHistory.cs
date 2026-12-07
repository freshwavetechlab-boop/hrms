using System.Globalization;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class PayslipDesignRepository
{
    private async Task<List<string>> PayslipDeletionHistoryBlockersAsync(MySqlConnection db, MySqlTransaction tx,
        PayslipDesignTemplate template, PayslipDesignProfile? profile)
    {
        if (template.ClientId == 0) return []; // Native payroll evidence always belongs to a specific client.
        var clientId = template.ClientId;
        var codes = await db.QueryAsync<string>("""
            SELECT ModuleCode FROM modulesettings WHERE client_id=@clientId AND
            (ModuleCode LIKE 'prfi:run:%' OR ModuleCode LIKE 'prfi:old:%' OR ModuleCode LIKE 'prfi:req:%')
            """, new { clientId }, tx);
        foreach (var code in codes)
        {
            var (id, runId) = await ReadDeletionReferenceOwnerAsync(db, tx, clientId, code);
            if (id == template.Id)
                return [$"Payroll run #{runId} retains approved reference information for this template."];
        }

        // Basic layouts and core-payroll designs cannot produce source-currency evidence.
        if (profile?.SourceKind == CorePayrollPayslipDesign.SourceKind
            || profile is null && template.Theme != NativePayslipDesignService.Theme) return [];
        var payroll = new PayRunRepository(configuration, new TaxEngineRepository(configuration), nativeCurrencyProtector: protector);
        var captures = await payroll.ReadCurrencyDesignHistoryAsync(db, tx, clientId);
        if (captures.Count == 0) return [];
        var designs = new List<(PayslipDesignTemplate Row, PayslipDesignProfile Profile)>();
        foreach (var peer in await db.QueryAsync<PayslipDesignTemplate>(
            "SELECT * FROM paysliptemplates WHERE ClientId=@clientId AND Theme=@theme",
            new { clientId, theme = NativePayslipDesignService.Theme }, tx))
        {
            var saved = peer.Id == template.Id ? profile : await ReadProfileAsync(db, clientId, peer.Id, tx);
            if (saved?.SourceKind == "ExcelSource" && saved.AmountDecimalPlaces == 0) designs.Add((peer, saved));
        }
        foreach (var (runId, capture) in captures)
        {
            // ProfileHash includes the payslip master ID; the TemplateId on saved employee lines
            // instead identifies a salary structure. Historical source mappings may have changed.
            var owner = designs.FirstOrDefault(design =>
                NativeCurrencyPresentation.Hash(design.Row, design.Profile, capture.PayPeriod) == capture.ProfileHash);
            if (owner.Row?.Id == template.Id) return [$"Payroll run #{runId} retains a currency calculation for this template."];
            if (owner.Row is null)
                return [$"The original payslip design for payroll run #{runId} could not be verified. Review that run before deleting this template."];
        }
        return [];
    }

    private async Task<(long TemplateId, int RunId)> ReadDeletionReferenceOwnerAsync(MySqlConnection db,
        MySqlTransaction tx, int clientId, string code)
    {
        InvalidOperationException Invalid() => new("A saved payroll reference could not be verified. Review its history before deleting this template.");
        if (code.StartsWith("prfi:req:", StringComparison.Ordinal))
        {
            var stored = await ReadReferenceProtectedAsync<ReferenceStoredReceipt>(db, tx, clientId, code);
            var receipt = stored?.Receipt;
            if (stored is not { Version: 1, Kind: "ReferenceInformationReceipt" } || receipt is not { Version: 1, RunId: > 0, TemplateId: > 0 }
                || receipt.ClientId != clientId || ReferenceReceiptCode(receipt.RequestId) != code
                || stored.ManifestCode != ReferenceManifestCode(receipt.RunId) || !ReferenceDigest(stored.ManifestHash)
                || receipt.ManifestHash != stored.ManifestHash) throw Invalid();
            return (receipt.TemplateId, receipt.RunId);
        }
        ReferenceManifest? manifest;
        if (code.StartsWith("prfi:old:", StringComparison.Ordinal))
        {
            var archive = await ReadReferenceProtectedAsync<ReferenceManifestArchive>(db, tx, clientId, code);
            if (archive is not { Version: 1, Kind: "ReferenceInformationArchive", Manifest: not null }
                || archive.ClientId != clientId || archive.Manifest.Request?.RunId != archive.RunId
                || code != ReferenceArchiveCode(archive.RunId, archive.ManifestHash)
                || ReferenceHash(archive.Manifest) != archive.ManifestHash) throw Invalid();
            manifest = archive.Manifest;
        }
        else
        {
            manifest = await ReadReferenceProtectedAsync<ReferenceManifest>(db, tx, clientId, code);
            if (manifest?.Request is null || code != ReferenceManifestCode(manifest.Request.RunId)) throw Invalid();
        }
        if (manifest.Request is not { RunId: > 0, TemplateId: > 0 }) throw Invalid();
        ValidateReferenceStoredManifest(manifest, clientId, manifest.Request.RunId);
        return (manifest.Request.TemplateId, manifest.Request.RunId);
    }
}

public partial class PayRunRepository
{
    internal async Task<List<(int RunId, NativeCurrencyProfile Profile)>> ReadCurrencyDesignHistoryAsync(
        MySqlConnection db, MySqlTransaction tx, int clientId)
    {
        var codes = (await db.QueryAsync<string>("""
            SELECT ModuleCode FROM modulesettings WHERE client_id=@clientId
            AND (ModuleCode LIKE 'pcst:%' OR ModuleCode LIKE 'pcst.active:%')
            """, new { clientId }, tx)).ToHashSet(StringComparer.Ordinal);
        var results = new List<(int, NativeCurrencyProfile)>();
        InvalidOperationException Invalid() => new("A saved payroll currency record could not be verified. Review its history before deleting this template.");
        foreach (var code in codes.Where(code => code.StartsWith("pcst.active:", StringComparison.Ordinal)).ToArray())
        {
            if (!int.TryParse(code.AsSpan("pcst.active:".Length), NumberStyles.None, CultureInfo.InvariantCulture, out var runId)
                || runId <= 0 || CurrencyPointerCode(runId) != code) throw Invalid();
            var linked = await ReadExistingCurrencyReceiptAsync(db, tx, clientId, runId) ?? throw Invalid();
            if (!codes.Remove(linked.Pointer.ReceiptCode)) throw Invalid();
            results.Add((runId, linked.Receipt.Profile));
            codes.Remove(code);
        }
        foreach (var code in codes)
        {
            var receipt = await ReadProtectedCurrencyValueAsync<NativeCurrencyStageReceipt>(db, tx, clientId, code);
            if (receipt is not { Version: 1, RunId: > 0, Profile: { Enabled: true, AmountDecimalPlaces: 0 } }
                || receipt.Profile.ClientId != clientId || code != "pcst:" + receipt.ProcessingEpochHash) throw Invalid();
            results.Add((receipt.RunId, receipt.Profile));
        }
        return results;
    }
}
