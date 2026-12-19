using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentCollectionRepository
{
    internal sealed record QuickDocumentReview(string Status, string DateOfBirth, Dictionary<string, string> VerifiedNumbers, string BankIfsc)
    {
        internal bool Ready => Status == "Verified";
    }

    private sealed record QuickCollectedFile(long RequestId, long FieldConfigurationId, string VerificationStatus,
        string DocumentNumber, string OriginalDocumentNumber, string AttributeCode, string AttributeName, string FieldKey, string FieldLabel, int MinimumFileCount);

    internal static async Task<Dictionary<long, QuickDocumentReview>> ReadQuickDocumentReviewsAsync(
        MySqlConnection db, int clientId, IEnumerable<long> candidateIds, MySqlTransaction? tx = null)
    {
        var ids = candidateIds.Distinct().ToArray();
        if (ids.Length == 0) return [];
        var tablesReady = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE()
AND TABLE_NAME IN ('recruitment_document_collection_requests','recruitment_document_collection_files')", transaction: tx) == 2;
        if (!tablesReady) return [];
        var requests = (await db.QueryAsync<RequestRow>(@"SELECT Id,ClientId,CandidateId,Status,RequirementsJson
FROM recruitment_document_collection_requests WHERE ClientId=@ClientId AND CandidateId IN @Ids"
            + (tx is null ? "" : " FOR UPDATE"), new { ClientId = clientId, Ids = ids }, tx)).AsList();
        var completed = requests.Where(row => row.Status == "Completed").ToList();
        var result = requests.ToDictionary(row => row.CandidateId,
            _ => new QuickDocumentReview("Awaiting documents", "", new(StringComparer.OrdinalIgnoreCase), ""));
        if (completed.Count == 0) return result;

        var requestIds = completed.Select(row => row.Id).ToArray();
        var files = (await db.QueryAsync<QuickCollectedFile>(@"SELECT files.RequestId,files.FieldConfigurationId,
attachment.verification_status VerificationStatus,COALESCE(attachment.document_number,'') DocumentNumber,
COALESCE(original.document_number,'') OriginalDocumentNumber,
attribute.attribute_code AttributeCode,attribute.attribute_name AttributeName,field.field_key FieldKey,field.field_label FieldLabel,
field.minimum_file_count MinimumFileCount
FROM recruitment_document_collection_files files
JOIN entity_attachments original ON original.id=files.AttachmentId AND original.client_id=@ClientId
JOIN attachment_field_configurations field ON field.id=files.FieldConfigurationId
JOIN entity_attachments attachment ON attachment.client_id=original.client_id AND attachment.entity_type=original.entity_type
 AND attachment.entity_id=original.entity_id AND attachment.field_configuration_id=files.FieldConfigurationId
 AND attachment.is_current=TRUE AND attachment.is_deleted=FALSE
 AND (attachment.id=original.id OR (field.allow_multiple=FALSE AND attachment.version_number>original.version_number))
JOIN attachment_attributes attribute ON attribute.id=attachment.attachment_attribute_id
WHERE files.RequestId IN @RequestIds"
            + (tx is null ? "" : " FOR UPDATE"), new { ClientId = clientId, RequestIds = requestIds }, tx)).ToLookup(file => file.RequestId);
        var details = (await db.QueryAsync<(long Id, string Json)>(@"SELECT request.Id,audit.NewValueJson
FROM recruitment_document_collection_requests request
JOIN recruitment_audit audit ON audit.Id=(SELECT MAX(entry.Id) FROM recruitment_audit entry
 WHERE entry.EntityType='RecruitmentDocumentCollection' AND entry.EntityId=request.Id
 AND entry.Action IN ('Candidate submitted documents','Superadmin submitted documents','Candidate completed document numbers','Superadmin completed document details'))
WHERE request.Id IN @RequestIds", new { RequestIds = requestIds }, tx)).ToDictionary(row => row.Id, row => row.Json);

        foreach (var request in completed)
        {
            var attachments = files[request.Id].ToList();
            var required = ReadRequirements(request.RequirementsJson).Where(requirement => requirement.Required);
            var status = "Verified";
            foreach (var requirement in required)
            {
                var matching = attachments.Where(file => file.FieldConfigurationId == requirement.FieldConfigurationId).ToList();
                if (matching.Any(file => file.VerificationStatus == "Rejected")) { status = "Documents rejected"; break; }
                if (matching.Count == 0 || matching.Count(file => file.VerificationStatus is "Verified" or "NotRequired") < Math.Max(1, matching[0].MinimumFileCount))
                    status = "Awaiting verification";
            }
            var verified = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            string dateOfBirth = "", bankIfsc = "";
            if (details.TryGetValue(request.Id, out var json))
            {
                using var payload = JsonDocument.Parse(json);
                if (payload.RootElement.ValueKind == JsonValueKind.Object
                    && payload.RootElement.TryGetProperty("dateOfBirth", out var dob) && dob.ValueKind == JsonValueKind.String)
                    dateOfBirth = dob.GetString() ?? "";
                foreach (var file in attachments.Where(file => file.VerificationStatus == "Verified" && !string.IsNullOrWhiteSpace(file.DocumentNumber)))
                {
                    var kind = AttachmentRepository.JoiningDocumentKind(new AttachmentFieldConfiguration
                    {
                        AttributeCode = file.AttributeCode, AttributeName = file.AttributeName, FieldKey = file.FieldKey, FieldLabel = file.FieldLabel
                    });
                    if (kind is not ("PAN" or "AADHAAR" or "UAN" or "ESIC" or "BANK")) continue;
                    verified.TryAdd(kind, file.DocumentNumber);
                    if (kind == "BANK" && payload.RootElement.TryGetProperty("bankIfsc", out var bank) && bank.ValueKind == JsonValueKind.Object
                        && bank.TryGetProperty(file.FieldConfigurationId.ToString(CultureInfo.InvariantCulture), out var ifsc) && ifsc.ValueKind == JsonValueKind.String)
                    {
                        if (file.DocumentNumber == file.OriginalDocumentNumber) bankIfsc = ifsc.GetString() ?? "";
                        else if (status == "Verified") status = "Bank account changed · Verify updated IFSC";
                    }
                }
            }
            result[request.CandidateId] = new(status, dateOfBirth, verified, bankIfsc);
        }
        return result;
    }
}
