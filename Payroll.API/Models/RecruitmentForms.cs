using System.Text.Json.Serialization;

namespace Payroll.API.Models;

public class DynamicFormDefinition
{
    public long Id { get; set; }
    public int ClientId { get; set; }
    public string ClientName { get; set; } = "";
    public string ModuleCode { get; set; } = "RECRUITMENT";
    public string FormCode { get; set; } = "";
    public string FormName { get; set; } = "";
    public string PurposeCode { get; set; } = "CANDIDATE_APPLICATION";
    public string EntityType { get; set; } = "CANDIDATE";
    public string Status { get; set; } = "Active";
    public bool RequiresEmailVerification { get; set; } = true;
    public long? CurrentPublishedVersionId { get; set; }
    public int CreatedByUserId { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public DateTime UpdatedAtUtc { get; set; }
    public List<DynamicFormVersion> Versions { get; set; } = [];
}

public class SaveDynamicFormDefinition
{
    public long Id { get; set; }
    public int ClientId { get; set; }
    public string ModuleCode { get; set; } = "RECRUITMENT";
    public string FormCode { get; set; } = "";
    public string FormName { get; set; } = "";
    public string PurposeCode { get; set; } = "CANDIDATE_APPLICATION";
    public string EntityType { get; set; } = "CANDIDATE";
    public string Status { get; set; } = "Active";
    public bool RequiresEmailVerification { get; set; } = true;
}

public class DynamicFormVersion
{
    public long Id { get; set; }
    public long FormDefinitionId { get; set; }
    public int VersionNumber { get; set; }
    public string Status { get; set; } = "Draft";
    public int CreatedByUserId { get; set; }
    public int? PublishedByUserId { get; set; }
    public DateTime? PublishedAtUtc { get; set; }
    public DateTime CreatedAtUtc { get; set; }
    public List<DynamicFormSection> Sections { get; set; } = [];
}

public class SaveDynamicFormVersion
{
    public long Id { get; set; }
    public long FormDefinitionId { get; set; }
    public List<DynamicFormSection> Sections { get; set; } = [];
}

public class DynamicFormSection
{
    public long Id { get; set; }
    public long FormVersionId { get; set; }
    public string SectionCode { get; set; } = "GENERAL";
    public string SectionLabel { get; set; } = "General";
    public string Description { get; set; } = "";
    public int DisplayOrder { get; set; } = 100;
    public List<DynamicFormField> Fields { get; set; } = [];
}

public class DynamicFormField
{
    public long Id { get; set; }
    public long FormVersionId { get; set; }
    public long SectionId { get; set; }
    public string FieldTypeCode { get; set; } = "TEXT";
    public string StableFieldCode { get; set; } = "";
    public string Label { get; set; } = "";
    public string Placeholder { get; set; } = "";
    public string HelpText { get; set; } = "";
    public bool IsRequired { get; set; }
    public int DisplayOrder { get; set; } = 100;
    public int WidthColumns { get; set; } = 12;
    public int? MinimumLength { get; set; }
    public int? MaximumLength { get; set; }
    public decimal? MinimumNumber { get; set; }
    public decimal? MaximumNumber { get; set; }
    public DateTime? MinimumDate { get; set; }
    public DateTime? MaximumDate { get; set; }
    public long? AttachmentFieldConfigurationId { get; set; }
    public PublicAttachmentConstraints? AttachmentConstraints { get; set; }
    public string LookupSourceCode { get; set; } = "";
    public bool IsActive { get; set; } = true;
    public List<DynamicFormFieldOption> Options { get; set; } = [];
    public List<string> SemanticCodes { get; set; } = [];
    public List<DynamicFormValidationRule> ValidationRules { get; set; } = [];
    [JsonIgnore]
    public string AllowedExtensionsJson { get; set; } = "[]";
    [JsonIgnore]
    public string AllowedMimeTypesJson { get; set; } = "[]";
    [JsonIgnore]
    public bool AllowMultipleFiles { get; set; }
    [JsonIgnore]
    public int MinimumFileCount { get; set; }
    [JsonIgnore]
    public int MaximumFileCount { get; set; } = 1;
    [JsonIgnore]
    public long MaximumFileSizeBytes { get; set; }
    [JsonIgnore]
    public long? MaximumTotalSizeBytes { get; set; }
    [JsonIgnore]
    public bool RequiresDocumentNumber { get; set; }
    [JsonIgnore]
    public int DocumentClientId { get; set; }
    [JsonIgnore]
    public long DocumentAttributeId { get; set; }
    [JsonIgnore]
    public bool RequiresIssueDate { get; set; }
    [JsonIgnore]
    public bool RequiresExpiryDate { get; set; }
}

public class PublicAttachmentConstraints
{
    public bool AllowMultiple { get; set; }
    public int MinimumFileCount { get; set; }
    public int MaximumFileCount { get; set; } = 1;
    public long MaximumFileSizeBytes { get; set; }
    public long? MaximumTotalSizeBytes { get; set; }
    public List<string> AllowedExtensions { get; set; } = [];
    public List<string> AllowedMimeTypes { get; set; } = [];
    public bool CollectsDocumentNumber { get; set; }
    public string DocumentInputType { get; set; } = "Text";
    public bool RequiresDocumentNumber { get; set; }
    public bool RequiresIssueDate { get; set; }
    public bool RequiresExpiryDate { get; set; }
}

public class DynamicFormFieldOption
{
    public long Id { get; set; }
    public long FieldId { get; set; }
    public string OptionCode { get; set; } = "";
    public string OptionLabel { get; set; } = "";
    public int DisplayOrder { get; set; } = 100;
    public bool IsActive { get; set; } = true;
}

public class DynamicFormValidationRule
{
    public long Id { get; set; }
    public long FieldId { get; set; }
    public string RuleType { get; set; } = "";
    public string ComparisonOperator { get; set; } = "";
    public long? CompareFieldId { get; set; }
    public string CompareFieldCode { get; set; } = "";
    public string? TextValue { get; set; }
    public long? IntegerValue { get; set; }
    public decimal? DecimalValue { get; set; }
    public DateTime? DateValue { get; set; }
    public bool? BooleanValue { get; set; }
    public string ErrorMessage { get; set; } = "";
    public int DisplayOrder { get; set; } = 100;
}

public class DynamicFormLookupSource
{
    public long Id { get; set; }
    public string SourceCode { get; set; } = "";
    public string SourceName { get; set; } = "";
    public string ResolverCode { get; set; } = "";
    public bool IsClientScoped { get; set; } = true;
    public int MinimumSearchLength { get; set; } = 0;
    public int MaximumResults { get; set; } = 50;
    public bool IsActive { get; set; } = true;
}

public class DynamicLookupOption
{
    public string Value { get; set; } = "";
    public string Label { get; set; } = "";
}

public class PublicRecruitmentJob
{
    public long PostingId { get; set; }
    public string PublicSlug { get; set; } = "";
    public string PublicTitle { get; set; } = "";
    public string PositionCode { get; set; } = "";
    public string PositionTitle { get; set; } = "";
    public string ClientName { get; set; } = "";
    public string Department { get; set; } = "";
    public string JobLocation { get; set; } = "";
    public string EmploymentType { get; set; } = "";
    public string WorkMode { get; set; } = "";
    public string Summary { get; set; } = "";
    public string RolePurpose { get; set; } = "";
    public DateTime? OpensAtUtc { get; set; }
    public DateTime? ClosesAtUtc { get; set; }
    public bool IsAcceptingApplications { get; set; }
    public string AvailabilityStatus { get; set; } = "Unavailable";
    public bool RequiresEmailVerification { get; set; } = true;
    public DynamicFormVersion? ApplicationForm { get; set; }
    public List<RecruitmentJdResponsibility> Responsibilities { get; set; } = [];
    public List<RecruitmentJdSkillRequirement> Skills { get; set; } = [];
    public List<RecruitmentJdQualificationRequirement> Qualifications { get; set; } = [];
    public List<PublicRecruitmentJobCertification> Certifications { get; set; } = [];
    public List<RecruitmentJdLanguageRequirement> Languages { get; set; } = [];
    public List<RecruitmentJdBenefit> Benefits { get; set; } = [];
}

public class PublicRecruitmentJobCertification
{
    public long Id { get; set; }
    public string CertificationName { get; set; } = "";
    public bool IsMandatory { get; set; }
    public bool CandidateProofRequested { get; set; }
    public int DisplayOrder { get; set; } = 100;
}

public class StartPublicApplicationRequest
{
    public string Email { get; set; } = "";
    public string Phone { get; set; } = "";
    public string VerificationToken { get; set; } = "";
    public string VerificationCode { get; set; } = "";
    public string IdempotencyKey { get; set; } = "";
    public bool ConsentAccepted { get; set; }
}

public class RequestPublicApplicationVerification
{
    public string Email { get; set; } = "";
    public string Phone { get; set; } = "";
    public bool ConsentAccepted { get; set; }
}

public class PublicApplicationVerification
{
    public string VerificationToken { get; set; } = "";
    public string MaskedEmail { get; set; } = "";
    public DateTime ExpiresAtUtc { get; set; }
    public int ResendAfterSeconds { get; set; } = 45;
}

public class PublicApplicationSession
{
    public string SessionToken { get; set; } = "";
    public long SubmissionId { get; set; }
    public DateTime ExpiresAtUtc { get; set; }
    public string Status { get; set; } = "Draft";
    public List<PublicFormValue> InitialValues { get; set; } = [];
    public bool ExistingCandidate { get; set; }
    public string ExistingApplicationCode { get; set; } = "";
    public string Message { get; set; } = "";
}

public class SavePublicFormValuesRequest
{
    public List<PublicFormValue> Values { get; set; } = [];
}

public class PublicFormValue
{
    public long FieldId { get; set; }
    public string? TextValue { get; set; }
    public long? IntegerValue { get; set; }
    public decimal? DecimalValue { get; set; }
    public DateTime? DateValue { get; set; }
    public DateTime? DateTimeValue { get; set; }
    public bool? BooleanValue { get; set; }
    public List<long> SelectedOptionIds { get; set; } = [];
    public List<string> SelectedOptionValues { get; set; } = [];
}

public class PublicUploadAuthorization
{
    public long SubmissionId { get; set; }
    public long ExternalSubjectId { get; set; }
    public int ClientId { get; set; }
    public long FieldId { get; set; }
    public long AttachmentFieldConfigurationId { get; set; }
    public bool AllowMultiple { get; set; }
    public int MaximumFileCount { get; set; } = 1;
    public long MaximumFileSizeBytes { get; set; }
    public long? MaximumTotalSizeBytes { get; set; }
}

public class PublicResumeParsingContext
{
    public long SubmissionId { get; set; }
    public int ClientId { get; set; }
    public long PositionId { get; set; }
    public bool EnableResumeParsing { get; set; } = true;
    public bool EnableAiParsing { get; set; } = true;
}

public class PublicFormAttachmentUploadRequest
{
    public string DocumentNumber { get; set; } = "";
    public DateTime? IssueDate { get; set; }
    public DateTime? ExpiryDate { get; set; }
    public IFormFile? File { get; set; }
}

public class PublicApplicationResult
{
    public long SubmissionId { get; set; }
    public long CandidateId { get; set; }
    public long ApplicationId { get; set; }
    public string ApplicationCode { get; set; } = "";
    public string Status { get; set; } = "Submitted";
    public string Message { get; set; } = "Application submitted successfully.";
}

public class PublicApplicationProcessingStatus
{
    public string ApplicationCode { get; set; } = "";
    public string Status { get; set; } = "Processing";
    public string ResumeStatus { get; set; } = "Pending";
    public string AtsStatus { get; set; } = "Waiting";
    public string Message { get; set; } = "Your application is saved. Resume processing is continuing.";
}

public class PublicApplicationTrackingLoginRequest
{
    public string ApplicationCode { get; set; } = "";
    public string Pin { get; set; } = "";
}

public class PublicApplicationTrackingSession
{
    public string TrackingToken { get; set; } = "";
    public DateTime ExpiresAtUtc { get; set; }
}

public class PublicCandidateApplicationTracker
{
    [System.Text.Json.Serialization.JsonIgnore]
    public long CandidateId { get; set; }
    public string CandidateName { get; set; } = "";
    public List<PublicTrackedApplication> Applications { get; set; } = [];
}

public class PublicTrackedApplication
{
    public long ApplicationId { get; set; }
    public string ApplicationCode { get; set; } = "";
    public string PositionTitle { get; set; } = "";
    public string CurrentStage { get; set; } = "";
    public string CurrentStatus { get; set; } = "";
    public DateTime AppliedAt { get; set; }
    public string ProcessingStatus { get; set; } = "Processing";
    public string ProcessingMessage { get; set; } = "";
    public List<PublicTrackedStage> Timeline { get; set; } = [];
    public List<PublicTrackedInterview> Interviews { get; set; } = [];
    public PublicTrackedOffer? Offer { get; set; }
}

public class PublicTrackedStage
{
    public string Stage { get; set; } = "";
    public DateTime ChangedAt { get; set; }
}

public class PublicTrackedInterview
{
    public string Round { get; set; } = "";
    public DateTime ScheduledStart { get; set; }
    public DateTime ScheduledEnd { get; set; }
    public string Mode { get; set; } = "";
    public string LocationOrLink { get; set; } = "";
    public string Status { get; set; } = "";
    public string Result { get; set; } = "";
}

public class PublicTrackedOffer
{
    public string OfferNumber { get; set; } = "";
    public string Status { get; set; } = "";
    public DateTime ProposedJoiningDate { get; set; }
    public DateTime? ExpiryDate { get; set; }
}
