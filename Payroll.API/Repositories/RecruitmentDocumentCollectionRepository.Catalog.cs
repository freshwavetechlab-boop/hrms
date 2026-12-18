using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentCollectionRepository
{
    public async Task InitializeAsync()
    {
        await using var db = Db(); await db.OpenAsync();
        await EnsureSchemaAsync(db);
        await EnsureCatalogAsync(db);
    }

    public async Task ValidateSelectionsAsync(int clientId, IReadOnlyList<RecruitmentRequestedDocument> documentRequests, AuthUser user)
    {
        var catalog = await GetCatalogAsync(clientId, user);
        ValidateSelections(documentRequests, catalog.Select(field => field.FieldConfigurationId));
    }

    public async Task<IReadOnlyList<RecruitmentDocumentRequestField>> GetCatalogAsync(int clientId, AuthUser user)
    {
        if (clientId <= 0 || user.Id <= 0 || !user.IsActive || user.MustChangePassword
            || !SelectedClientAccess.Allows(user, clientId) || user.ClientId.HasValue && user.ClientId != clientId
            || !RecruitmentPermissions.Has(user, "recruitment.candidate.manage", "recruitment.offer.manage", "recruitment.offer.issue"))
            throw new UnauthorizedAccessException("The document list is outside your permitted client scope.");
        await using var db = Db(); await db.OpenAsync();
        await EnsureCatalogAsync(db);
        var fields = await LoadConfigurationsAsync(db, null, clientId);
        return fields.Select(CatalogField).ToArray();
    }

    public async Task<RecruitmentDocumentRequestField> AddCatalogFieldAsync(int clientId, CreateRecruitmentDocumentRequestField request, AuthUser user)
        => CatalogField(await attachments.CreateOfferDocumentFieldAsync(clientId, request, user));

    public async Task SaveNumberSettingsAsync(int clientId, IReadOnlyList<RecruitmentRequestedDocument> changes, AuthUser user)
    {
        if (clientId <= 0 || user.Id <= 0 || !user.IsActive || user.MustChangePassword
            || !SelectedClientAccess.Allows(user, clientId) || user.ClientId.HasValue && user.ClientId != clientId
            || !RecruitmentPermissions.Has(user, "recruitment.offer.manage", "recruitment.offer.issue"))
            throw new UnauthorizedAccessException();
        await using var db = Db();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@clientId)", new { clientId }, tx))
            throw new RecruitmentDocumentCollectionValidationException("Select an available client.");
        var settings = await ClientDocumentNumbers.ReadAsync(db, tx, clientId, locked: true);
        var fields = (await LoadConfigurationsAsync(db, tx, clientId)).ToDictionary(f => f.Id);
        ValidateSelections(changes, fields.Keys);
        foreach (var change in changes)
        {
            if (change.FileMode is not (null or "Hidden" or "Optional" or "Required")
                || change.DocumentInputType is not (null or "Text" or "Number" or "Date")
                || change.DocumentNumberMode is null && change.FileMode is null && change.DocumentInputType is null)
                throw new RecruitmentDocumentCollectionValidationException("Choose a valid file, field or input type.");
            var attributeId = fields[change.FieldConfigurationId].AttachmentAttributeId;
            if (change.DocumentNumberMode is { } number) settings.Modes[attributeId] = number;
            if (change.FileMode is { } upload) settings.Files[attributeId] = upload;
            if (change.DocumentInputType is { } type) settings.InputTypes[attributeId] = type;
        }
        await ClientDocumentNumbers.SaveAsync(db, tx, settings);
        await db.ExecuteAsync("""
            INSERT INTO recruitment_audit(EntityType,EntityId,Action,NewValueJson,ChangedByUserId)
            VALUES ('Client',@clientId,@action,@payload,@actor)
            """, new { clientId, action = changes.Any(c => c.FileMode is not null || c.DocumentInputType is not null) ? "Updated document settings" : "Updated document number settings",
                payload = JsonSerializer.Serialize(changes.Select(c => new { c.FieldConfigurationId, c.FileMode, c.DocumentNumberMode, c.DocumentInputType }), Json), actor = user.Id }, tx);
        await tx.CommitAsync();
    }

    private static RecruitmentDocumentRequestField CatalogField(AttachmentFieldConfiguration field) => new()
    {
        FieldConfigurationId = field.Id, Label = AttachmentRepository.JoiningDocumentDisplayLabel(field), IsRequired = field.IsRequired,
        DefaultSelected = IsSelectedByDefault(field), DefaultRequired = field.ClientFileMode is null or "Required",
        ClientFileMode = field.ClientFileMode, DocumentInputType = field.DocumentInputType,
        DocumentNumberLabel = NumberFieldLabel(field), DefaultDocumentNumberMode = DefaultNumberMode(field),
        ClientNumberRule = field.ClientDocumentNumberMode is not null
    };

    private static bool IsSelectedByDefault(AttachmentFieldConfiguration field) => field.ClientFileMode is { } mode
        ? mode != "Hidden" : AttachmentRepository.IsDefaultJoiningDocument(field)
            || field.IsRequired && AttachmentRepository.JoiningDocumentKind(field) is null;

    // These uploads have no standard number. Keep any explicit HR selection or custom field.
    internal static string DefaultNumberMode(AttachmentFieldConfiguration field)
    {
        if (field.ClientDocumentNumberMode is { } clientMode) return clientMode;
        if (field.OfferDocumentNumberMode is { } mode) return mode;
        if (string.IsNullOrWhiteSpace(field.DocumentNumberLabel)
            && AttachmentRepository.JoiningDocumentKind(field) is "RESUME" or "PREVIOUS_APPOINTMENT" or "REFERENCES")
            return field.RequiresDocumentNumber ? "Required" : "Hidden";
        return "Optional";
    }

    private static string NumberFieldLabel(AttachmentFieldConfiguration field) => field.DocumentNumberLabel
        ?? (AttachmentRepository.JoiningDocumentKind(field) switch
        {
            "AADHAAR" => "Aadhaar number", "PAN" => "PAN number", "BANK" => "Bank account number",
            "UAN" => "UAN number", "ESIC" => "ESIC number", _ => "Document number"
        });

    // Request delivery is a consumer of the attachment core, not another catalog.
    public static Task EnsureCatalogAsync(MySqlConnection db) => AttachmentRepository.EnsureJoiningDocumentCatalogAsync(db);

    private static Task<IReadOnlyList<AttachmentFieldConfiguration>> LoadConfigurationsAsync(MySqlConnection db, MySqlTransaction? tx, int clientId)
        => AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(db, tx, clientId);
}
