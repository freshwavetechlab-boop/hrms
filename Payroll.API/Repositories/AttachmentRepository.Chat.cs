using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AttachmentRepository
{
    internal const string ChatEntity = "ESS_CHAT_MESSAGE";
    internal sealed record ChatFile(string Name, string Extension, string Mime, string Hash, AttachmentFieldConfiguration Field);

    internal async Task<ChatFile> CheckChatFileAsync(int client, IFormFile file, bool admin, CancellationToken ct)
    {
        await using var db = Connection();
        await db.OpenAsync(ct);
        var field = await db.QueryFirstOrDefaultAsync<AttachmentFieldConfiguration>(ConfigurationSelect + """

            WHERE f.client_id IN (0,@Client) AND f.module_code='EMPLOYEE' AND f.form_code='EMPLOYEE_COMMUNICATION'
              AND f.field_key='MESSAGE_ATTACHMENTS' AND f.is_active AND a.is_active
              AND (f.effective_from_utc IS NULL OR f.effective_from_utc<=UTC_TIMESTAMP(6))
              AND (f.effective_until_utc IS NULL OR f.effective_until_utc>=UTC_TIMESTAMP(6))
            ORDER BY f.client_id DESC, f.id LIMIT 1
            """, new { Client = client })
            ?? throw new ArgumentException("Enable Message attachments in Attachment settings.");
        if (!admin && !field.OwnerCanUpload) throw new UnauthorizedAccessException();
        if (ValidateMetadata(field, new AttachmentUploadMetadata(), file) is { } problem)
            throw new ArgumentException(problem);
        if (file.Length > field.MaximumTotalSizeBytes || field.MaximumFileCount < 1)
            throw new ArgumentException("This attachment exceeds the configured message limit.");
        var name = SafeDisplayFileName(file.FileName.Replace('\\', '/'));
        if (name.Any(char.IsControl)) throw new ArgumentException("Choose a valid file name.");
        var extension = Path.GetExtension(name).TrimStart('.').ToLowerInvariant();
        var allowed = ReadJsonList(field.AllowedExtensionsJson);
        if (!allowed.Contains(extension, StringComparer.OrdinalIgnoreCase))
            throw new ArgumentException($"Allowed message files: {string.Join(", ", allowed)}.");
        var inspection = await InspectFileAsync(file, ct);
        if (!inspection.Ok) throw new ArgumentException(inspection.Error);
        var mimeTypes = ReadJsonList(field.AllowedMimeTypesJson);
        if (mimeTypes.Count > 0 && !mimeTypes.Contains(inspection.DetectedMimeType, StringComparer.OrdinalIgnoreCase))
            throw new ArgumentException("This file type is disabled for message attachments.");
        return new(name, extension, inspection.DetectedMimeType, inspection.Sha256Hash, field);
    }

    internal async Task StoreChatFileAsync(MySqlConnection db, MySqlTransaction tx, int client, long message,
        AuthUser user, ChatFile info, IFormFile file, CancellationToken ct)
    {
        var publicId = Guid.NewGuid();
        var storedName = $"{publicId:N}.{info.Extension}";
        var field = info.Field;
        var key = BuildStorageKey(client, ChatEntity, message, field.AttributeCode, storedName);
        var written = await WriteWithFailoverAsync(file, key, ct, allowLocalFallback: false);
        if (written.Server is null) throw new ArgumentException("No configured attachment server could save this file.");
        var committing = false;
        try
        {
            var id = await db.ExecuteScalarAsync<long>("""
                INSERT INTO entity_attachments(public_id,client_id,attachment_attribute_id,field_configuration_id,
                    storage_server_id,entity_type,entity_id,original_file_name,stored_file_name,storage_key,
                    file_extension,declared_mime_type,detected_mime_type,file_size_bytes,sha256_hash,
                    version_number,verification_status,uploaded_by_user_id)
                VALUES(@PublicId,@Client,@Attribute,@Field,@Storage,@Entity,@Message,@Name,@Stored,@Key,
                    @Extension,@Mime,@Mime,@Size,@Hash,1,@Verification,@Actor);
                SELECT LAST_INSERT_ID();
                """, new { PublicId = publicId.ToString(), Client = client, Attribute = field.AttachmentAttributeId,
                    Field = field.Id, Storage = written.Server.Id, Entity = ChatEntity, Message = message, info.Name,
                    Stored = storedName, Key = written.StorageKey, info.Extension, info.Mime, Size = file.Length,
                    info.Hash, Verification = field.RequiresVerification ? "Pending" : "NotRequired", Actor = user.Id }, tx);
            await db.ExecuteAsync("UPDATE ess_thread_messages SET ChatAttachmentId=@Id WHERE Id=@Message",
                new { Id = id, Message = message }, tx);
            await WriteAuditAsync(db, tx, id, client, ChatEntity, message, "UPLOAD", user.Id, true, "", "", "", new { publicId, file.Length });
            // A lost commit acknowledgement must never delete a successfully linked document.
            committing = true;
            await tx.CommitAsync(CancellationToken.None);
        }
        catch
        {
            if (!committing)
            {
                try { await storageService.DeleteAsync(written.Server, written.StorageKey, CancellationToken.None); }
                catch (Exception error) { logger.LogWarning(error, "Failed to remove staged chat attachment {Id}", publicId); }
            }
            throw;
        }
    }

    internal async Task<IResult> DownloadChatFileAsync(long id, long message, int client, AuthUser user, bool admin)
    {
        var file = await GetAttachmentByIdAsync(id);
        if (file is null || file.EntityType != ChatEntity || file.EntityId != message || file.ClientId != client
            || file.IsDeleted || !file.IsCurrent || file.VerificationStatus is "Rejected" or "Pending"
            || file.MalwareScanStatus is "Infected" or "Blocked") return Results.NotFound();
        await using var db = Connection();
        await db.OpenAsync();
        if (!admin && !await db.ExecuteScalarAsync<bool>(
            "SELECT owner_can_view FROM attachment_field_configurations WHERE id=@Id", new { Id = file.FieldConfigurationId }))
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        var server = await GetStorageServerAsync(file.StorageServerId, true);
        if (server is not { IsActive: true, IsReadEnabled: true }) return Results.NotFound();
        await WriteAuditAsync(db, null, id, client, ChatEntity, message, "DOWNLOAD", user.Id, true, "", "", "", new { file.PublicId });
        return new AttachmentContentResult(storageService, server, file, false);
    }
}
