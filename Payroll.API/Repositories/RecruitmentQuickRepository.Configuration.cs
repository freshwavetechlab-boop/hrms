using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentQuickRepository
{
    private const string QuickOfferTemplateCode = IrctcQuickOfferContract.DefaultQuickTemplateCode;

    internal static bool CanPrepareHiringDefaults(int clientId, AuthUser user) =>
        user.Id > 0 && user.IsActive && !user.MustChangePassword && RecruitmentPermissions.CanConfigure(user)
        && SelectedClientAccess.Allows(user, clientId) && (!user.ClientId.HasValue || user.ClientId == clientId);

    // Use the same client lock as first publication and internal intake. An
    // existing definition, even a draft or a disabled one, belongs to the admin.
    internal Task<bool> EnsureHiringDefaultsAsync(int clientId, AuthUser user)
    {
        if (!CanPrepareHiringDefaults(clientId, user)) throw new UnauthorizedAccessException();
        return WithSetupLockAsync(clientId, async db =>
        {
            if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@ClientId AND IsActive=TRUE)", new { ClientId = clientId }))
                throw new InvalidOperationException("Select an active client.");
            if (await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM recruitment_pipeline_definitions WHERE ClientId=@ClientId)", new { ClientId = clientId }))
                return false;

            var canPublish = RecruitmentPermissions.CanCreateRequisitions(user) && RecruitmentPermissions.CanPublishJobs(user);
            var templateId = await EnsureQuickOfferAsync(db, clientId, user, prepareAttachment: canPublish);
            var (versionId, error) = await pipelines.EnsureQuickPipelineAsync(clientId, templateId, user);
            if (versionId <= 0) throw new InvalidOperationException(error);

            // A candidate application form is optional for offers. Job publication
            // checks it again. Never promote a client's draft during setup.
            if (canPublish)
            {
                try { await EnsureQuickFormAsync(db, clientId, user, onlyIfMissing: true); }
                catch (Exception ex) when (ex is InvalidOperationException or MySqlException)
                {
                    logger?.LogWarning(ex, "Application form setup deferred for client {ClientId}", clientId);
                }
            }
            return true;
        });
    }

    private async Task<long> EnsureQuickFormAsync(MySqlConnection db, int clientId, AuthUser user, bool onlyIfMissing = false)
    {
        var code = RecruitmentPipelineRepository.QuickFormCode;
        var existing = await db.QuerySingleOrDefaultAsync<DynamicFormDefinition>(@"SELECT * FROM form_definitions WHERE ClientId=@ClientId AND FormCode=@Code",
            new { ClientId = clientId, Code = code });
        if (onlyIfMissing && existing is not null) return existing.CurrentPublishedVersionId ?? 0;
        if (existing is not null && (existing.Status != "Active" || existing.PurposeCode != "CANDIDATE_APPLICATION" || existing.ModuleCode != "RECRUITMENT"))
            throw new InvalidOperationException("The client's Q application form is inactive or no longer configured for candidate applications.");
        if (existing?.CurrentPublishedVersionId is > 0) return existing.CurrentPublishedVersionId.Value;

        var resumeId = await attachments.EnsureQuickRecruitmentAttachmentAsync(clientId, resume: true, user);
        if (existing is null)
        {
            var (definition, error) = await forms.SaveDefinitionAsync(new()
            { ClientId = clientId, FormCode = code, FormName = "Quick Candidate Application" }, user);
            existing = definition ?? throw new InvalidOperationException(error);
        }
        var draftId = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM form_versions WHERE FormDefinitionId=@Id AND Status='Draft' ORDER BY Id DESC LIMIT 1", new { existing.Id });
        if (draftId is not > 0)
        {
            var (draft, error) = await forms.SaveVersionAsync(new()
            { FormDefinitionId = existing.Id, Sections = [new() { SectionCode = "APPLICATION", SectionLabel = "Your application", Fields = QuickApplicationFields(resumeId) }] }, user);
            draftId = (draft ?? throw new InvalidOperationException(error)).Id;
        }
        var (published, publishError) = await forms.PublishAsync(draftId.Value, user);
        return (published ?? throw new InvalidOperationException(publishError)).Id;
    }

    private static List<DynamicFormField> QuickApplicationFields(long resumeId)
    {
        DynamicFormField Field(string type, string code, string label, bool required = false, int? maxLength = null, bool mapped = true) => new()
        {
            FieldTypeCode = type, StableFieldCode = code, Label = label, IsRequired = required, MaximumLength = maxLength,
            MinimumNumber = type == "NUMBER" ? 0 : null, WidthColumns = type is "UPLOAD" or "TEXTAREA" ? 12 : 6,
            SemanticCodes = mapped ? [code] : []
        };
        var resume = Field("UPLOAD", "RESUME", "Resume / CV", true);
        resume.AttachmentFieldConfigurationId = resumeId;
        var experience = Field("NUMBER", "TOTAL_EXPERIENCE_YEARS", "Years of work");
        experience.MaximumNumber = 60;
        List<DynamicFormField> fields =
        [
            Field("TEXT", "FIRST_NAME", "First name", true, 120), Field("TEXT", "LAST_NAME", "Last name", false, 120),
            Field("EMAIL", "EMAIL", "Email", true, 200), Field("PHONE", "PHONE", "Phone number", true, 30),
            Field("TEXT", "CURRENT_DESIGNATION", "Current job title", false, 120), Field("TEXT", "CURRENT_COMPANY", "Current company", false, 120),
            experience, Field("TEXT", "CURRENT_LOCATION", "Your city", false, 120),
            Field("NUMBER", "CURRENT_CTC", "Current annual CTC (INR)"), Field("NUMBER", "EXPECTED_CTC", "Expected annual CTC (INR)"),
            Field("NUMBER", "NOTICE_PERIOD_DAYS", "Notice period (days)"),
            resume, Field("TEXTAREA", "COVER_NOTE", "Anything you want to tell us?", false, 3000, mapped: false)
        ];
        for (var index = 0; index < fields.Count; index++) fields[index].DisplayOrder = index + 1;
        return fields;
    }

    private async Task<long> EnsureQuickOfferAsync(MySqlConnection db, int clientId, AuthUser user, bool prepareAttachment = true)
    {
        if (prepareAttachment) await attachments.EnsureQuickRecruitmentAttachmentAsync(clientId, resume: false, user);
        if (await IrctcQuickOfferContract.FindReplacementAsync(db, clientId) is long contractId)
            return contractId;
        var existing = await db.QuerySingleOrDefaultAsync<RecruitmentTemplate>(@"SELECT * FROM recruitment_templates WHERE ClientId=@ClientId AND TemplateCode=@QuickOfferTemplateCode",
            new { ClientId = clientId, QuickOfferTemplateCode });
        if (existing is not null)
        {
            if (!existing.IsActive || existing.TemplateType != "Offer Letter")
                throw new InvalidOperationException("The client's Q offer template is inactive. Ask its administrator to review it.");
            return existing.Id;
        }
        var template = await admin.SaveTemplateAsync(new()
        {
            ClientId = clientId, TemplateCode = QuickOfferTemplateCode, TemplateName = "Quick Offer Letter",
            TemplateType = "Offer Letter", SubjectTemplate = "Offer letter - {{positionTitle}}", IsActive = true,
            BodyTemplate = "Offer reference: {{offerNumber}}\nDate: {{offerDate}}\n\nDear {{candidateName}},\n\nWe are pleased to offer you the position of {{positionTitle}} with {{organizationName}}.\n\nWork location: {{jobLocation}}\nAnnual CTC: {{currency}} {{formattedCtc}}\nProposed joining date: {{joiningDate}}\n\n{{remarks}}\n\nFor {{organizationName}}\nAuthorized Signatory"
        }, user.Id, insertOnly: true);
        return template.Id;
    }
}
