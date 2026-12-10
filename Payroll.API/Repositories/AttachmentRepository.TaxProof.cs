using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AttachmentRepository
{
    internal const string TaxProofEntity = "TAX_DECLARATION_PROOF";
    private const string TaxProofField = "TAX_PROOF";

    internal const string TaxProofRegistrationSql = """
        INSERT IGNORE INTO attachment_attributes (client_id,attribute_code,attribute_name,data_classification)
        VALUES (0,'TAX_PROOF','Income tax proof','Confidential');
        INSERT IGNORE INTO attachment_field_configurations (client_id,attachment_attribute_id,module_code,form_code,field_key,field_label,
          allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes,owner_can_upload,owner_can_replace,versioning_enabled)
        SELECT 0,id,'PAYROLL','TAX_DECLARATIONS','TAX_PROOF','Income tax proof',
          '["pdf","jpg","jpeg","png"]','["application/pdf","image/jpeg","image/png"]',10485760,TRUE,TRUE,TRUE
        FROM attachment_attributes WHERE client_id=0 AND attribute_code='TAX_PROOF';
        """;

    internal async Task<(EntityAttachment? Attachment, string? Error)> UploadTaxProofAsync(long lineId, IFormFile file, AuthUser user,
        string ip, string agent, CancellationToken cancellationToken)
    {
        var clientId = await GetEntityClientIdAsync(TaxProofEntity, lineId);
        if (clientId is null || !await CanUploadTaxProofAsync(user, lineId, clientId.Value)) return (null, "This proof is not editable.");
        var field = (await GetEffectiveConfigurationsAsync(clientId.Value, "PAYROLL", "TAX_DECLARATIONS")).FirstOrDefault(row => row.FieldKey == TaxProofField);
        if (field is null) return (null, "The income tax proof attachment field is not configured.");
        return await UploadAsync(new AttachmentUploadMetadata { EntityType=TaxProofEntity, EntityId=lineId, FieldConfigurationId=field.Id },
            file,user,ip,agent,cancellationToken);
    }

    private static bool CanReviewTaxProof(AuthUser user, int clientId) => HasAnyPermission(user,"payroll.run","settings.manage") &&
        SelectedClientAccess.Allows(user,clientId) && (user.ClientId is null || user.ClientId==clientId);

    private async Task<bool> CanUploadTaxProofAsync(AuthUser user, long lineId, int clientId)
    {
        if (!user.EmployeeId.HasValue || !HasAnyPermission(user,"ess.self") || user.ClientId is int ownClient && ownClient!=clientId) return false;
        await using var db=Connection(); await db.OpenAsync();
        return await db.ExecuteScalarAsync<bool>("""
          SELECT EXISTS(SELECT 1 FROM employee_tax_declaration_lines l JOIN employee_tax_declaration_headers h ON h.id=l.header_id
          JOIN employees e ON e.Id=h.employee_id AND e.ClientId=h.client_id AND e.IsActive=TRUE
          WHERE l.id=@LineId AND h.client_id=@ClientId AND h.employee_id=@EmployeeId AND h.activity_code='POI' AND h.status='Draft')
          """,new { LineId=lineId,ClientId=clientId,user.EmployeeId });
    }
}
