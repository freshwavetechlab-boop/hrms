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

    private static RecruitmentDocumentRequestField CatalogField(AttachmentFieldConfiguration field) => new()
    {
        FieldConfigurationId = field.Id, Label = AttachmentRepository.JoiningDocumentDisplayLabel(field), IsRequired = field.IsRequired,
        DefaultSelected = IsSelectedByDefault(field),
        DocumentNumberLabel = NumberFieldLabel(field), DefaultDocumentNumberMode = DefaultNumberMode(field)
    };

    private static bool IsSelectedByDefault(AttachmentFieldConfiguration field) => AttachmentRepository.IsDefaultJoiningDocument(field)
        || field.IsRequired && AttachmentRepository.JoiningDocumentKind(field) is null;

    // These uploads have no standard number. Keep any explicit HR selection or custom field.
    internal static string DefaultNumberMode(AttachmentFieldConfiguration field)
    {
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
