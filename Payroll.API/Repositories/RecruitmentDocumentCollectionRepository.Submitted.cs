using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentCollectionRepository
{
    private sealed class CollectedDocument
    {
        public long AttachmentId { get; set; }
        public long FieldId { get; set; }
        public Guid PublicId { get; set; }
        public string FileName { get; set; } = "";
        public long Size { get; set; }
        public string Number { get; set; } = "";
    }

    // Restrict review and edits to the original files attached to this exact completed request.
    private static async Task<List<CollectedDocument>> SubmittedFilesAsync(MySqlConnection db, RequestRow row, MySqlTransaction? tx)
        => (await db.QueryAsync<CollectedDocument>("""
            SELECT a.id AttachmentId,a.public_id PublicId,f.FieldConfigurationId FieldId,
                   a.original_file_name FileName,a.file_size_bytes Size,a.document_number Number
            FROM recruitment_document_collection_files f
            JOIN entity_attachments a ON a.id=f.AttachmentId AND a.field_configuration_id=f.FieldConfigurationId
            WHERE f.RequestId=@Id AND a.entity_type='CANDIDATE' AND a.entity_id=@CandidateId AND a.client_id=@ClientId
              AND a.is_current=1 AND a.is_deleted=0 ORDER BY a.id
            """ + (tx is null ? "" : " FOR UPDATE"), row, tx)).AsList();

    private static async Task<string?> SubmissionDetailsAsync(MySqlConnection db, long id, MySqlTransaction? tx)
        => await db.ExecuteScalarAsync<string>("""
            SELECT NewValueJson FROM recruitment_audit WHERE EntityType='RecruitmentDocumentCollection' AND EntityId=@Id
             AND Action IN ('Candidate submitted documents','Superadmin submitted documents','Candidate completed document numbers','Superadmin completed document details')
            ORDER BY Id DESC LIMIT 1
            """, new { Id = id }, tx);

    private static async Task<PublicRecruitmentDocumentRequest> SubmittedFormAsync(MySqlConnection db, RequestRow row,
        QuickDocumentIdentity? identity, MySqlTransaction? tx = null)
    {
        var submitted = await SubmittedFilesAsync(db, row, tx);
        var fields = await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(db, tx, row.ClientId, includeAll: true);
        var items = EffectiveDocuments(row.ClientId, ReadRequirements(row.RequirementsJson), fields, submitted.Select(f => f.FieldId).ToHashSet());
        var form = State("Completed");
        form.CandidateName = identity?.Name;
        form.CandidateEmail = identity?.Email;
        form.PositionTitle = identity?.PositionTitle;
        var details = await SubmissionDetailsAsync(db, row.Id, tx);
        using var parsed = JsonDocument.Parse(details ?? "{}");
        var list = new List<PublicRecruitmentRequestedDocument>();
        foreach (var item in items)
        {
            var files = submitted.Where(file => file.FieldId == item.FieldConfigurationId).ToArray();
            var field = fields.FirstOrDefault(f => f.Id == item.FieldConfigurationId);
            if (field is null)
            {
                if (item.Required) return State("Unavailable");
                continue;
            }
            if (files.Length == 0 && !item.Required && field.ClientFileMode is null) continue;
            var doc = PublicDocument(item, field, identity is not null);
            doc.SubmittedFiles = files.Select(f => new SubmittedJoiningFile(f.PublicId, f.FileName, f.Size)).ToArray();
            if (doc.CollectsDocumentNumber)
                doc.DocumentNumber = files.Select(f => f.Number).FirstOrDefault(n => !string.IsNullOrWhiteSpace(n));
            if (doc.CollectsBankIfsc && parsed.RootElement.TryGetProperty("bankIfsc", out var bank) && bank.ValueKind == JsonValueKind.Object
                && bank.TryGetProperty(doc.Id, out var ifsc) && ifsc.ValueKind == JsonValueKind.String) doc.BankIfsc = ifsc.GetString();
            list.Add(doc);
        }
        form.Documents = list;
        return list.Count == 0 ? State("Unavailable") : form;
    }

    private static async Task CompleteNumbersAsync(MySqlConnection db, MySqlTransaction tx, RequestRow row,
        PublicRecruitmentDocumentMetadata metadata, PublicRecruitmentDocumentRequest form, int? adminId)
    {
        if (form.Status != "Completed") throw new RecruitmentDocumentCollectionValidationException("Some saved documents are unavailable. Please contact HR.");
        var numbers = metadata.Documents;
        if (numbers is null || numbers.Any(n => n is null || !form.Documents.Any(d => d.Id == n.Id))
            || numbers.Select(n => n.Id).Distinct().Count() != numbers.Count)
            throw new RecruitmentDocumentCollectionValidationException("Check the submitted document list and try again.");
        var changed = new List<string>();
        var bank = new Dictionary<string, string>();
        foreach (var doc in form.Documents.Where(d => d.CollectsDocumentNumber && d.SubmittedFiles.Count > 0))
        {
            var input = numbers.SingleOrDefault(n => n.Id == doc.Id);
            var number = input?.DocumentNumber?.Trim() ?? "";
            if (number.Length > 180 || number.Any(char.IsControl))
                throw new RecruitmentDocumentCollectionValidationException($"Check the number for {doc.Label}. Use up to 180 characters.");
            var previousNumber = doc.DocumentNumber ?? "";
            var replacingDate = adminId.HasValue && doc.DocumentInputType == "Date" && input?.PreviousDocumentNumber is not null;
            if (replacingDate && !string.Equals(input!.PreviousDocumentNumber, previousNumber, StringComparison.Ordinal))
                throw new RecruitmentDocumentCollectionValidationException($"The saved value for {doc.Label} has changed. Check the latest value and try again.");
            if (previousNumber.Length > 0 && !replacingDate)
            {
                if (number.Length > 0 && number != previousNumber)
                    throw new RecruitmentDocumentCollectionValidationException($"The saved number for {doc.Label} has changed. Reopen this link.");
                number = previousNumber;
            }
            if (doc.RequiresDocumentNumber && number.Length == 0)
                throw new RecruitmentDocumentCollectionValidationException($"Enter {doc.DocumentNumberLabel} for {doc.Label}.");
            if ((replacingDate || previousNumber.Length == 0) && ClientDocumentNumbers.Validate(doc.DocumentInputType, number) is { } problem)
                throw new RecruitmentDocumentCollectionValidationException($"{doc.Label}: {problem}");
            if (doc.CollectsBankIfsc)
            {
                var ifsc = doc.BankIfsc ?? input?.BankIfsc?.Trim().ToUpperInvariant() ?? "";
                if ((number.Length > 0 || doc.RequiresBankIfsc || ifsc.Length > 0)
                    && !System.Text.RegularExpressions.Regex.IsMatch(ifsc, "^[A-Z]{4}0[A-Z0-9]{6}$"))
                    throw new RecruitmentDocumentCollectionValidationException("Enter a valid IFSC code for the bank document.");
                if (ifsc.Length > 0) bank[doc.Id] = ifsc;
            }
            if (number == previousNumber) continue;
            var updated = await db.ExecuteAsync("""
                UPDATE entity_attachments a JOIN recruitment_document_collection_files f ON f.AttachmentId=a.id
                    AND f.FieldConfigurationId=a.field_configuration_id
                SET a.document_number=@Number,
                    a.verified_by_user_id=IF(a.verification_status='Verified',NULL,a.verified_by_user_id),
                    a.verified_at_utc=IF(a.verification_status='Verified',NULL,a.verified_at_utc),
                    a.verification_status=IF(a.verification_status='Verified','Pending',a.verification_status)
                WHERE f.RequestId=@Id AND f.FieldConfigurationId=@FieldId AND a.client_id=@ClientId
                    AND a.entity_type='CANDIDATE' AND a.entity_id=@CandidateId AND a.is_current=1 AND a.is_deleted=0
                    AND (BINARY COALESCE(TRIM(a.document_number),'')=BINARY @PreviousNumber
                        OR (@ReplacingDate AND COALESCE(TRIM(a.document_number),'')=''))
                """, new { row.Id, row.ClientId, row.CandidateId, FieldId = long.Parse(doc.Id, CultureInfo.InvariantCulture),
                    Number = number, PreviousNumber = previousNumber, ReplacingDate = replacingDate }, tx);
            if (updated != doc.SubmittedFiles.Count)
                throw new RecruitmentDocumentCollectionValidationException("Your documents have changed. Reopen the link to review them.");
            changed.Add(doc.Id);
            doc.DocumentNumber = number;
        }
        if (changed.Count == 0 && bank.Count == 0) return;
        var previous = await SubmissionDetailsAsync(db, row.Id, tx) ?? "{}";
        await db.ExecuteAsync("""
            INSERT INTO recruitment_audit(EntityType,EntityId,Action,NewValueJson,ChangedByUserId)
            VALUES ('RecruitmentDocumentCollection',@Id,@Action,JSON_MERGE_PATCH(@Previous,@Patch),@Actor)
            """, new { row.Id, Previous = previous, Actor = adminId ?? 0,
                Action = adminId.HasValue ? "Superadmin completed document details" : "Candidate completed document numbers",
                Patch = JsonSerializer.Serialize(new { updatedFieldIds = changed, bankIfsc = bank }, Json) }, tx);
    }
}
