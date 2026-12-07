using Dapper;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentFormRepository
{
    public sealed class DraftUploadReceipt
    {
        public long FieldId { get; set; }
        public Guid AttachmentPublicId { get; set; }
        public string OriginalFileName { get; set; } = "";
        public long FileSizeBytes { get; set; }
        public DateTime UploadedAtUtc { get; set; }
        public string ParsingStatus { get; set; } = "NotApplicable";
    }

    public async Task<DraftUploadReceipt?> FindDraftUploadAsync(string token, long fieldId, string digest)
    {
        if (digest.Length != 64 || !digest.All(Uri.IsHexDigit)) return null;
        var (scope, _) = await AuthorizeUploadAsync(token, fieldId);
        if (scope is null) return null;
        await using var db = Db();
        var receipt = await db.QueryFirstOrDefaultAsync<DraftUploadReceipt>("""
            SELECT link.FieldId, link.AttachmentPublicId, file.original_file_name OriginalFileName,
                   file.file_size_bytes FileSizeBytes, file.uploaded_at_utc UploadedAtUtc
            FROM form_submission_attachments link
            JOIN entity_attachments file ON file.id=link.AttachmentId AND file.public_id=link.AttachmentPublicId
            WHERE link.SubmissionId=@SubmissionId AND link.FieldId=@fieldId AND file.sha256_hash=@digest
              AND file.entity_type='FORM_SUBMISSION' AND file.entity_id=@SubmissionId AND file.client_id=@ClientId
              AND file.is_current=TRUE AND file.is_deleted=FALSE
            ORDER BY link.Id DESC LIMIT 1
            """, new { scope.SubmissionId, scope.ClientId, fieldId, digest });
        if (receipt is not null && (await GetPublicResumeParsingContextAsync(token, fieldId))?.EnableResumeParsing == true)
            receipt.ParsingStatus = "Pending";
        return receipt;
    }
}
