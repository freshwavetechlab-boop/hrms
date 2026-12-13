using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AttachmentRepository
{
    private static bool CanProvisionQuickAttachments(AuthUser user, int clientId) => clientId > 0 && user.Id > 0
        && user.IsActive && !user.MustChangePassword && SelectedClientAccess.Allows(user, clientId)
        && (!user.ClientId.HasValue || user.ClientId.Value == clientId)
        && RecruitmentPermissions.CanCreateRequisitions(user) && RecruitmentPermissions.CanPublishJobs(user);

    internal async Task<long> EnsureQuickRecruitmentAttachmentAsync(int clientId, bool resume, AuthUser user)
    {
        if (!CanProvisionQuickAttachments(user, clientId)) throw new UnauthorizedAccessException();
        var formCode = resume ? "PUBLIC_CANDIDATE_APPLICATION" : "PRE_ONBOARDING";
        var attributeCode = resume ? "RESUME" : "OFFER_LETTER";
        var label = resume ? "Resume / CV" : "Offer letter";
        var attributes = (await GetAttributesAsync(clientId)).Where(row => row.AttributeCode == attributeCode && row.IsActive).ToArray();
        var relevant = (await GetEffectiveConfigurationsAsync(clientId, "RECRUITMENT", formCode)).Where(row => row.AttributeCode == attributeCode);
        if (resume)
            relevant = relevant.Concat((await GetEffectiveConfigurationsAsync(clientId, "RECRUITMENT", "CANDIDATE_APPLICATION"))
                .Where(row => row.AttributeCode == attributeCode));
        var existing = relevant.FirstOrDefault(row => attributes.Any(attribute => attribute.Id == row.AttachmentAttributeId)
            && (!resume || row.OwnerCanUpload && !row.RequiresDocumentNumber && !row.RequiresIssueDate && !row.RequiresExpiryDate));
        if (existing is not null) return existing.Id;

        var attribute = attributes.OrderByDescending(row => row.ClientId == clientId).FirstOrDefault();
        if (attribute is null)
        {
            var (created, error) = await SaveAttributeCoreAsync(new()
            { ClientId = clientId, AttributeCode = attributeCode, AttributeName = label, DataClassification = "Confidential" }, user, quickPreset: true);
            attribute = created ?? throw new InvalidOperationException(error ?? "The recruitment attachment type could not be prepared.");
        }
        if (resume && (attribute.RequiresDocumentNumber || attribute.RequiresIssueDate || attribute.RequiresExpiryDate))
            throw new InvalidOperationException("The active Resume attachment requires document details. Ask your administrator to configure a standard CV upload.");
        var (field, fieldError) = await SaveConfigurationCoreAsync(new()
        {
            ClientId = clientId, AttachmentAttributeId = attribute.Id, ModuleCode = "RECRUITMENT", FormCode = formCode,
            SectionCode = resume ? "APPLICATION" : "DOCUMENTS", FieldKey = resume ? "Q_RESUME" : "Q_OFFER_LETTER", FieldLabel = label,
            IsRequired = false, MinimumFileCount = 0, MaximumFileCount = 1, AllowedExtensionsJson = "[\"pdf\"]",
            AllowedMimeTypesJson = "[\"application/pdf\"]", MaximumFileSizeBytes = 5 * 1024 * 1024,
            OwnerCanUpload = resume, OwnerCanReplace = resume, OwnerCanDelete = false
        }, user, quickPreset: true);
        return (field ?? throw new InvalidOperationException(fieldError ?? "The recruitment attachment field could not be prepared.")).Id;
    }
}
