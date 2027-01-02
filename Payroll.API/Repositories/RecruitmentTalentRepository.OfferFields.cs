using System.Security.Cryptography;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    // Like the Q salary snapshot, these values belong to one offer, never to the shared candidate.
    private const string DocumentFieldsAudit = "Q offer document fields";
    internal sealed record DocumentFieldSnapshot(int ClientId, long ApplicationId, long TemplateId, Dictionary<string,string> Values);
    internal sealed record OfferFields(long OfferId, long ApplicationId, int ClientId, long TemplateId, string TemplateName,
        List<DocumentInput> Fields, Dictionary<string,string> Values, string Revision, List<string> Issues,
        string OfferNumber, string CandidateName, string PositionTitle, decimal OfferedCtc, string Currency,
        DateTime? ProposedJoiningDate, DateTime? ExpiryDate, string Remarks, Guid? OfferLetterAttachmentPublicId,
        string? UnavailableReason = null);

    internal sealed class OfferSource
    {
        public int ClientId { get; set; }
        public long ApplicationId { get; set; }
        public long OfferId { get; set; }
        public string OfferNumber { get; set; } = "";
        public string CandidateName { get; set; } = "";
        public string PositionTitle { get; set; } = "";
        public string City { get; set; } = "";
        public string State { get; set; } = "";
        public decimal OfferedCtc { get; set; }
        public string Currency { get; set; } = "";
        public DateTime? ProposedJoiningDate { get; set; }
        public DateTime? ExpiryDate { get; set; }
        public string Remarks { get; set; } = "";
        public Guid? OfferLetterAttachmentPublicId { get; set; }
        public DateTime? UpdatedAt { get; set; }
        public long? SavedTemplateId { get; set; }
        public long TemplateId { get; set; }
        public string? SavedJson { get; set; }
    }

    private sealed class FieldTemplate
    {
        public long Id { get; set; }
        public string TemplateName { get; set; } = "";
        public string TemplateCode { get; set; } = "";
        public string BodyTemplate { get; set; } = "";
    }

    private static readonly HashSet<string> NativeOfferKeys = new(StringComparer.OrdinalIgnoreCase)
    {
        "offerNumber", "candidateName", "candidateFirstName", "candidateLastName", "candidateCode",
        "positionTitle", "clientName", "companyName", "organizationName", "candidateEmail", "candidatePhone",
        "jobLocation", "ctcInWords", "currency", "offeredCtc", "formattedCtc", "proposedJoiningDate",
        "joiningDate", "expiryDate", "offerDate", "date", "remarks"
    };

    private static string FieldRevision(object source) => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(source)));

    internal static OfferFields ReadFieldValues(OfferSource source, string templateName, string templateVersion, List<DocumentInput> inputs)
    {
        var fields = inputs.Where(f => !NativeOfferKeys.Contains(f.Key)).ToList();
        var values = new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        var saved = source.SavedJson is null ? null : JsonSerializer.Deserialize<DocumentFieldSnapshot>(source.SavedJson);
        if (saved?.ClientId != source.ClientId || saved.ApplicationId != source.ApplicationId || saved.TemplateId != source.TemplateId)
            saved = null;
        foreach (var field in fields)
        {
            var fallback = field.Key.ToLowerInvariant() switch
            {
                "workcity" or "worklocationcity" => source.City,
                "workstate" or "worklocationstate" => source.State,
                _ => ""
            };
            values[field.Key] = saved?.Values.GetValueOrDefault(field.Key)
                ?? (string.IsNullOrWhiteSpace(fallback) ? field.DefaultValue : fallback);
        }
        LayoutDocumentPdfService.PrepareValues(new() { Inputs = fields }, values, false, out var issues);
        return new(source.OfferId, source.ApplicationId, source.ClientId, source.TemplateId, templateName, fields, values,
            FieldRevision(new { source, templateVersion }), issues, source.OfferNumber, source.CandidateName, source.PositionTitle,
            source.OfferedCtc, source.Currency, source.ProposedJoiningDate, source.ExpiryDate, source.Remarks, source.OfferLetterAttachmentPublicId);
    }

    internal static DocumentFieldSnapshot ValidateFieldUpdate(OfferFields current, SaveRecruitmentOffer request, out List<string> missing)
    {
        if (current.UnavailableReason is not null) throw new InvalidOperationException(current.UnavailableReason);
        if (request.DocumentRevision != current.Revision || request.Id != current.OfferId ||
            request.ApplicationId != current.ApplicationId || (request.ExpectedOfferTemplateId ?? 0) != current.TemplateId)
            throw new InvalidOperationException("The draft or template has changed. Reopen Edit or download a fresh Offer Excel file.");
        var supplied = request.DocumentValues ?? throw new InvalidOperationException("Document values are required.");
        var values = new Dictionary<string,string>(current.Values, StringComparer.OrdinalIgnoreCase);
        foreach (var (key, raw) in supplied)
        {
            if (!current.Values.ContainsKey(key) || !current.Fields.Any(f => f.Key == key))
                throw new InvalidOperationException("This field is not editable in the selected template.");
            if (raw is null || raw.Length > 4000) throw new InvalidOperationException("Enter up to 4,000 characters per document field.");
            values[key] = raw.Trim();
        }
        // Missing data is allowed in a draft. Malformed numbers/dates cannot be stored as if valid.
        var present = current.Fields.Where(f => values[f.Key].Length > 0 &&
            !f.EmptyValues.Contains(values[f.Key], StringComparer.OrdinalIgnoreCase)).ToList();
        LayoutDocumentPdfService.PrepareValues(new() { Inputs = present }, values, true, out _);
        LayoutDocumentPdfService.PrepareValues(new() { Inputs = current.Fields }, values, false, out missing);
        return new(current.ClientId, current.ApplicationId, current.TemplateId, values);
    }

    internal async Task<List<OfferFields>> GetDraftFieldsAsync(AuthUser user, int clientId, long? applicationId, long? offerId, long? templateId)
    {
        if (clientId <= 0 || user.Id <= 0 || !user.IsActive || user.MustChangePassword || !AllowsListClient(user, clientId)
            || !RecruitmentPermissions.Has(user, "recruitment.offer.manage", "recruitment.proposal.manage"))
            throw new UnauthorizedAccessException();
        await using var db = Db();
        await db.OpenAsync();
        return await DraftFieldsAsync(db, user, clientId, applicationId, offerId, templateId);
    }

    private static async Task<List<OfferFields>> DraftFieldsAsync(MySqlConnection db, AuthUser user, int clientId,
        long? applicationId, long? offerId, long? templateId)
    {
        var restricted = RecruitmentAccessScope.IsRestricted(user);
        var branches = restricted ? (await RecruitmentAccessScope.WorkLocationsAsync(db, user, clientId)).Select(w => w.Id).ToArray() : [0];
        if (branches.Length == 0) return [];
        // Resolve the current stage first, matching PipelineOfferPolicyAsync. A new draft (0) has no saved terms.
        var rows = (await db.QueryAsync<OfferSource>(@"SELECT a.ClientId,a.Id ApplicationId,COALESCE(o.Id,0) OfferId,o.OfferNumber,
TRIM(CONCAT(COALESCE(c.FirstName,''),' ',COALESCE(c.LastName,''))) CandidateName,p.PositionTitle,
w.City,w.State,o.OfferedCtc,o.Currency,o.ProposedJoiningDate,o.ExpiryDate,o.Remarks,o.OfferLetterAttachmentPublicId,
o.UpdatedAt,o.OfferTemplateId SavedTemplateId,COALESCE(oc.OfferTemplateId,prior.OfferTemplateId,@TemplateId,o.OfferTemplateId,0) TemplateId,
(SELECT CAST(ra.NewValueJson AS CHAR) FROM recruitment_audit ra WHERE ra.EntityType='RecruitmentOffer' AND ra.EntityId=o.Id
 AND ra.Action=@Action ORDER BY ra.Id DESC LIMIT 1) SavedJson
FROM recruitment_candidate_applications a
JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=a.ClientId
JOIN recruitment_candidates c ON c.Id=a.CandidateId
LEFT JOIN worklocations w ON w.Id=p.BranchId AND w.ClientId=a.ClientId AND p.PositionCode NOT LIKE @IntakeCode
LEFT JOIN recruitment_offers o ON o.ApplicationId=a.Id AND o.ClientId=a.ClientId AND o.Status='Draft'
 AND (@OfferId IS NULL OR o.Id=@OfferId)
LEFT JOIN recruitment_application_pipeline_instances pi ON pi.ApplicationId=a.Id AND pi.Status='Active'
LEFT JOIN recruitment_application_stage_instances si ON si.Id=pi.CurrentStageInstanceId AND si.ApplicationId=a.Id AND si.Status IN ('Active','Paused')
LEFT JOIN recruitment_pipeline_stages ps ON ps.Id=si.PipelineStageId AND ps.PipelineVersionId=pi.PipelineVersionId AND ps.StageType='Offer'
LEFT JOIN recruitment_stage_offer_configurations oc ON oc.PipelineStageId=ps.Id
LEFT JOIN recruitment_stage_offer_configurations prior ON prior.Id=o.StageOfferConfigurationId
WHERE a.ClientId=@ClientId AND (@ApplicationId IS NULL OR a.Id=@ApplicationId)
 AND (o.Id IS NOT NULL OR (@OfferId=0 AND a.Id=@ApplicationId))
 AND (@Restricted=FALSE OR p.BranchId IN @Branches)
ORDER BY o.Id DESC", new { ClientId = clientId, ApplicationId = applicationId, OfferId = offerId, TemplateId = templateId,
            Action = DocumentFieldsAudit, Restricted = restricted, Branches = branches, IntakeCode = RecruitmentQuickRepository.CandidateIntakeCodePrefix + "%" })).ToList();
        if (rows.Count == 0) return [];
        var allowed = await RecruitmentPipelineStageAccess.AllowedApplicationIdsAsync(db, rows.Select(r => r.ApplicationId), user);
        var visible = rows.Where(r => allowed.Contains(r.ApplicationId)).DistinctBy(r => r.OfferId).ToList();
        var ids = visible.Select(r => r.TemplateId).Where(id => id > 0).Distinct().ToArray();
        var templates = new Dictionary<long,(string Name, string Version, List<DocumentInput> Inputs)> { [0] = ("", "", []) };
        if (ids.Length > 0)
        {
            foreach (var t in await db.QueryAsync<FieldTemplate>(@"SELECT Id,TemplateName,TemplateCode,BodyTemplate FROM recruitment_templates
WHERE Id IN @Ids AND ClientId IN (0,@ClientId) AND TemplateType='Offer Letter' AND IsActive=TRUE", new { Ids = ids, ClientId = clientId }))
            {
                var layout = t.TemplateCode != IrctcQuickOfferContract.TemplateCode && LayoutDocumentPdfService.IsLayout(t.BodyTemplate);
                try
                {
                    templates[t.Id] = (t.TemplateName, FieldRevision(t), layout ? LayoutDocumentPdfService.Parse(t.BodyTemplate).Inputs : []);
                }
                catch (InvalidOperationException) when (applicationId is null)
                {
                    // A broken historical template should not block other drafts in the same workbook.
                    continue;
                }
            }
        }
        return visible.Select(row =>
        {
            if (!templates.TryGetValue(row.TemplateId, out var t))
            {
                const string reason = "Select a valid active offer letter template for this draft before editing.";
                if (applicationId is not null) throw new InvalidOperationException(reason);
                return ReadFieldValues(row, "Template unavailable", "unavailable", []) with { UnavailableReason = reason };
            }
            return ReadFieldValues(row, t.Name, t.Version, t.Inputs);
        }).ToList();
    }

    private static async Task ApplyLayoutFieldsAsync(MySqlConnection db, OfferLetterContext context, Dictionary<string,string> values)
    {
        var source = await db.QuerySingleAsync<OfferSource>(@"SELECT o.ClientId,o.ApplicationId,o.Id OfferId,w.City,w.State,
(SELECT CAST(ra.NewValueJson AS CHAR) FROM recruitment_audit ra WHERE ra.EntityType='RecruitmentOffer' AND ra.EntityId=o.Id
 AND ra.Action=@Action ORDER BY ra.Id DESC LIMIT 1) SavedJson
FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId AND a.ClientId=o.ClientId
JOIN recruitment_open_positions p ON p.Id=a.PositionId AND p.ClientId=a.ClientId
LEFT JOIN worklocations w ON w.Id=p.BranchId AND w.ClientId=a.ClientId AND p.PositionCode NOT LIKE @IntakeCode
WHERE o.Id=@Id AND o.ClientId=@ClientId", new { context.Id, context.ClientId, Action = DocumentFieldsAudit,
            IntakeCode = RecruitmentQuickRepository.CandidateIntakeCodePrefix + "%" });
        source.TemplateId = context.TemplateId ?? 0;
        var fields = ReadFieldValues(source, "", "", LayoutDocumentPdfService.Parse(context.BodyTemplate).Inputs);
        foreach (var pair in fields.Values) values.TryAdd(pair.Key, pair.Value);
    }
}
