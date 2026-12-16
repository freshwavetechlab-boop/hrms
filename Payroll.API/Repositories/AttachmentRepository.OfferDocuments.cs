using System.Security.Cryptography;
using System.Text;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AttachmentRepository
{
    private static async Task EnsureOfferDocumentNumberColumnsAsync(MySqlConnection db)
    {
        if (await db.ExecuteScalarAsync<int>("SELECT GET_LOCK('attachment_offer_document_columns',10)") != 1)
            throw new InvalidOperationException("The attachment settings are being initialized. Please retry.");
        try
        {
            var columns = (await db.QueryAsync<string>(@"SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='attachment_attributes'")).ToHashSet(StringComparer.OrdinalIgnoreCase);
            if (!columns.Contains("document_number_label"))
                await db.ExecuteAsync("ALTER TABLE attachment_attributes ADD COLUMN document_number_label VARCHAR(180) NULL");
            if (!columns.Contains("offer_document_number_mode"))
                await db.ExecuteAsync("ALTER TABLE attachment_attributes ADD COLUMN offer_document_number_mode VARCHAR(12) NULL");
        }
        finally { await db.ExecuteScalarAsync<int>("SELECT RELEASE_LOCK('attachment_offer_document_columns')"); }
    }

    internal async Task<AttachmentFieldConfiguration> CreateOfferDocumentFieldAsync(int clientId, CreateRecruitmentDocumentRequestField request, AuthUser user)
    {
        if (clientId <= 0 || user.Id <= 0 || !user.IsActive || user.MustChangePassword || !SelectedClientAccess.Allows(user, clientId)
            || user.ClientId.HasValue && user.ClientId != clientId || !RecruitmentPermissions.Has(user, "recruitment.offer.issue", "recruitment.offer.manage"))
            throw new UnauthorizedAccessException();

        var label = request.AttachmentName?.Trim() ?? "";
        var numberLabel = request.FieldName?.Trim() ?? "";
        if (label.Length is < 1 or > 180 || numberLabel.Length is < 1 or > 180)
            throw new InvalidOperationException("Enter the attachment name and field name. Use up to 180 characters for each.");

        await using var db = Connection();
        await db.OpenAsync();
        await EnsureJoiningDocumentCatalogAsync(db);
        if (await db.ExecuteScalarAsync<int>("SELECT GET_LOCK('attachment_joining_document_catalog_v1',10)") != 1)
            throw new InvalidOperationException("Document settings are being updated. Please try again.");
        try
        {
            await using var tx = await db.BeginTransactionAsync();
            var kind = JoiningDocumentKind(new() { AttributeName = label });
            var available = await LoadJoiningDocumentConfigurationsAsync(db, tx, clientId);
            var existing = available.FirstOrDefault(field => (kind is not null && JoiningDocumentKind(field) == kind)
                || field.AttributeName.Equals(label, StringComparison.OrdinalIgnoreCase) || field.FieldLabel.Equals(label, StringComparison.OrdinalIgnoreCase));
            if (existing is not null)
            {
                if (existing.DocumentNumberLabel == numberLabel && existing.OfferDocumentNumberMode == (request.Required ? "Required" : "Optional")) return existing;
                throw new InvalidOperationException("This document is already in the list. Change its text field rule there, or edit the field name in Attachment Settings.");
            }
            if (kind is not null) throw new InvalidOperationException("This standard document is disabled. Enable it in Attachment Settings.");

            var key = "JOINING_" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(label.ToUpperInvariant())));
            var attributeId = await db.ExecuteScalarAsync<long>(@"INSERT INTO attachment_attributes
(client_id,attribute_code,attribute_name,data_classification,document_number_label,offer_document_number_mode,created_by_user_id,updated_by_user_id)
VALUES(@ClientId,@Key,@Label,'Confidential',@NumberLabel,@Mode,@UserId,@UserId);SELECT LAST_INSERT_ID();",
                new { ClientId = clientId, Key = key, Label = label, NumberLabel = numberLabel, Mode = request.Required ? "Required" : "Optional", UserId = user.Id }, tx);
            var fieldId = await InsertConfigurationAsync(db, tx, new AttachmentFieldConfiguration
            {
                ClientId = clientId, AttachmentAttributeId = attributeId, ModuleCode = "RECRUITMENT", FormCode = "PRE_ONBOARDING",
                FieldKey = key, FieldLabel = label, IsRequired = true, OwnerCanUpload = true, OwnerCanReplace = false,
                RequiresVerification = true, MaximumFileSizeBytes = Math.Min(10L * 1024 * 1024, GlobalMaximumBytes())
            }, user.Id);
            var created = await db.QuerySingleAsync<AttachmentFieldConfiguration>(ConfigurationSelect + " WHERE f.id=@Id", new { Id = fieldId }, tx);
            await tx.CommitAsync();
            return created;
        }
        catch (MySqlException error) when (error.Number == 1062)
        {
            throw new InvalidOperationException("This document already exists. Enable or edit it in Attachment Settings.");
        }
        finally { await db.ExecuteScalarAsync<int>("SELECT RELEASE_LOCK('attachment_joining_document_catalog_v1')"); }
    }
}
