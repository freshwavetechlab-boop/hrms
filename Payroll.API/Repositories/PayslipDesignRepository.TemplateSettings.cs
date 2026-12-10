using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;
using System.Text.Json;

namespace Payroll.API.Repositories;

internal sealed record PayslipAppearance(string Theme, bool ShowLogo, bool ShowClient, bool ShowYtd, bool ShowBank, string Note)
{
    internal static PayslipAppearance Of(PayslipDesignTemplate template) => new(template.Theme, template.ShowLogo,
        template.ShowClient, template.ShowYtd, template.ShowBank, template.Note);
}

public sealed partial class PayslipDesignRepository
{
    internal static string TemplateName(string? value) =>
        string.Join(" ", (value ?? "").Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));

    internal const string DuplicateTemplateName = "A payslip template with this name already exists for this client. Edit the saved template or choose a different name.";
    internal const string DuplicatePresentation = "This client already has a payslip template with the same design. Edit the saved template or change the new design before saving.";

    private static async Task<List<PayslipDesignTemplate>> LockTemplatesAsync(MySqlConnection db, MySqlTransaction tx) =>
        (await db.QueryAsync<PayslipDesignTemplate>("SELECT * FROM paysliptemplates ORDER BY Id FOR UPDATE", transaction: tx)).AsList();

    private static void ValidateTemplateIdentity(PayslipDesignTemplate template, IReadOnlyList<PayslipDesignTemplate> rows)
    {
        foreach (var row in rows.Where(row => row.ClientId == template.ClientId && (row.Id == template.Id || row.Active && template.Active)))
            if (!string.IsNullOrWhiteSpace(row.ClientRef) && !(SettingsRepository.ReadClientRefs(row.ClientRef) is { Count: 1 } ids && ids[0] == row.ClientId))
                throw new InvalidOperationException("This change would modify a shared payslip template. Review its client assignments first.");
        template.Name = TemplateName(template.Name);
        if (template.Name.Length is 0 or > 200)
            throw new InvalidOperationException("Enter a payslip template name of up to 200 characters.");
        bool SameName(PayslipDesignTemplate row) => row.ClientId == template.ClientId
            && string.Equals(TemplateName(row.Name), template.Name, StringComparison.OrdinalIgnoreCase);
        if (!rows.Any(row => row.Id == template.Id && SameName(row))
            && rows.Any(row => row.Id != template.Id && SameName(row)))
            throw new InvalidOperationException(DuplicateTemplateName);
    }

    // Exclude row IDs and edit receipts; include the ordered fields actually printed
    // and the retained Classic presentation used outside a design's payroll periods.
    internal static string ProfileConfiguration(PayslipDesignProfile profile) => JsonSerializer.Serialize(new
    {
        profile.SourceKind, profile.SourceBatchId, profile.SourceHash, profile.SimpleLayout, profile.KeepMappedZeroRows,
        profile.AmountDecimalPlaces, PayPeriods = profile.PayPeriods?.Order(StringComparer.Ordinal), profile.Fields,
        Fallback = profile.PreviousClassicTemplate is null ? null : PayslipAppearance.Of(profile.PreviousClassicTemplate)
    }, Json);

    private async Task ValidateUniqueDesignAsync(MySqlConnection db, MySqlTransaction tx, List<PayslipDesignTemplate> rows,
        PayslipDesignTemplate template, PayslipDesignProfile? profile, PayslipDesignProfile? previous = null)
    {
        var style = PayslipAppearance.Of(template);
        var config = profile is null ? null : ProfileConfiguration(profile);
        var original = rows.Find(row => row.Id == template.Id && row.ClientId == template.ClientId);
        if (original != null && PayslipAppearance.Of(original) == style &&
            (previous is null ? null : ProfileConfiguration(previous)) == config) return;

        foreach (var peer in rows.Where(row => row.ClientId == template.ClientId && row.Id != template.Id && PayslipAppearance.Of(row) == style))
        {
            if (profile is null)
            {
                // Some older reviewed profiles still carry a Classic theme on the master row.
                if (!await HasSavedProfileAsync(db, tx, peer.Id)) throw new InvalidOperationException(DuplicatePresentation);
                continue;
            }
            var peerProfile = await ReadProfileAsync(db, peer.ClientId, peer.Id, tx);
            if (peerProfile != null && ProfileConfiguration(peerProfile) == config)
                throw new InvalidOperationException(DuplicatePresentation);
        }
    }

    private static Task<bool> HasSavedProfileAsync(MySqlConnection db, MySqlTransaction tx, long id) =>
        db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM modulesettings WHERE ModuleCode=@Code)", new { Code = Code(id) }, tx);

    private static async Task WriteTemplateAsync(MySqlConnection db, MySqlTransaction tx, PayslipDesignTemplate template, bool isNew)
    {
        if (isNew && await db.QueryFirstOrDefaultAsync<string>("SELECT ModuleCode FROM modulesettings WHERE ModuleCode=@Code LIMIT 1 FOR UPDATE",
            new { Code = RetiredPayslipId(template.Id) }, tx) is not null)
            throw new InvalidOperationException("The allocated payslip template ID was already retired. Retry saving the new template.");
        if (template.Active)
            await db.ExecuteAsync("UPDATE paysliptemplates SET Active=FALSE WHERE ClientId=@ClientId AND Id<>@Id AND Active=TRUE", template, tx);
        if (!isNew)
            await db.ExecuteAsync("""
                UPDATE paysliptemplates SET Name=@Name,Theme=@Theme,ShowLogo=@ShowLogo,ShowClient=@ShowClient,
                ShowYtd=@ShowYtd,ShowBank=@ShowBank,Note=@Note,Active=@Active WHERE Id=@Id AND ClientId=@ClientId
                """, template, tx);
        else
            await db.ExecuteAsync("""
                INSERT INTO paysliptemplates(Id,ClientId,ClientRef,Name,Theme,ShowLogo,ShowClient,ShowYtd,ShowBank,Note,Active)
                VALUES(@Id,@ClientId,CAST(@ClientId AS CHAR),@Name,@Theme,@ShowLogo,@ShowClient,@ShowYtd,@ShowBank,@Note,@Active)
                """, template, tx);
    }

    private static long AllocateTemplateId(List<PayslipDesignTemplate> rows) =>
        Math.Max(DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), (rows.LastOrDefault()?.Id ?? 0) + 1);

    public async Task<PayslipDesignTemplate> SavePresentationAsync(PayslipDesignTemplate template, AuthUser actor)
    {
        if (!CanManage(actor, template.ClientId)) throw new UnauthorizedAccessException();
        if (template.Id < 0 || template.Theme is not ("Classic" or "Modern" or "Compact" or NativePayslipDesignService.StandardTheme)
            || template.Note is null || template.Note.Length > 1000)
            throw new InvalidOperationException("Use a supported payslip theme and footer before saving.");

        await using var db = Db();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        if (await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@ClientId AND IsActive=TRUE FOR UPDATE", template, tx) is null)
            throw new InvalidOperationException("The selected client is unavailable.");
        var isNew = template.Id == 0;
        if (isNew) await RequireClientSalaryTemplateAsync(db, tx, template.ClientId);
        var rows = await LockTemplatesAsync(db, tx);
        ValidateTemplateIdentity(template, rows);
        if (isNew) template.Id = AllocateTemplateId(rows);
        else if (!rows.Any(row => row.Id == template.Id && row.ClientId == template.ClientId && row.Theme != NativePayslipDesignService.Theme))
            throw new InvalidOperationException("Open this client's saved presentation to edit it. Reviewed Excel designs must use the design editor.");
        if (await HasSavedProfileAsync(db, tx, template.Id))
            throw new InvalidOperationException("Edit this reviewed payslip design through its design editor.");
        await ValidateUniqueDesignAsync(db, tx, rows, template, null);
        await WriteTemplateAsync(db, tx, template, isNew);
        await tx.CommitAsync();
        return template;
    }
}
