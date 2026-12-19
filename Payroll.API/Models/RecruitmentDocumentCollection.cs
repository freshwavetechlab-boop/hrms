using System.Text.Json.Serialization;

namespace Payroll.API.Models;

public sealed class RecruitmentRequestedDocument
{
    public long FieldConfigurationId { get; set; }
    public bool Required { get; set; } = true;
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? DocumentNumberMode { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? FileMode { get; set; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? DocumentInputType { get; set; }
}

public sealed record CreateRecruitmentDocumentRequestField(string AttachmentName, string FieldName, bool Required = true);

public sealed class RecruitmentDocumentRequestField
{
    public long FieldConfigurationId { get; set; }
    public string Label { get; set; } = "";
    public bool IsRequired { get; set; }
    public bool DefaultRequired { get; set; } = true;
    public bool DefaultSelected { get; set; } = true;
    public string DocumentNumberLabel { get; set; } = "Document number";
    public string DefaultDocumentNumberMode { get; set; } = "Hidden";
    public bool ClientNumberRule { get; set; }
    public string? ClientFileMode { get; set; }
    public string DocumentInputType { get; set; } = "Text";
}

public sealed class PublicRecruitmentDocumentRequest
{
    public string Status { get; set; } = "Open";
    public string Message { get; set; } = "Upload your requested documents and submit once.";
    public DateTime? ExpiresAtUtc { get; set; }
    public string? CandidateName { get; set; }
    public string? CandidateEmail { get; set; }
    public string? PositionTitle { get; set; }
    public bool CollectDateOfBirth { get; set; }
    public DateTime? AcceptedAtUtc { get; set; }
    public PublicRecruitmentCandidateActionContext? OfferReview { get; set; }
    public IReadOnlyList<PublicRecruitmentRequestedDocument> Documents { get; set; } = [];
}

public sealed class PublicRecruitmentRequestedDocument
{
    public IReadOnlyList<SubmittedJoiningFile> SubmittedFiles { get; set; } = [];
    public string? DocumentNumber { get; set; }
    public string? BankIfsc { get; set; }
    public string Id { get; set; } = "";
    public string Label { get; set; } = "";
    public bool Required { get; set; }
    public int MinimumFileCount { get; set; }
    public int MaximumFileCount { get; set; }
    public long MaximumFileSizeBytes { get; set; }
    public string[] AllowedExtensions { get; set; } = [];
    public bool RequiresDocumentNumber { get; set; }
    public bool CollectsDocumentNumber { get; set; }
    public string DocumentInputType { get; set; } = "Text";
    public string? DocumentNumberLabel { get; set; }
    public bool RequiresBankIfsc { get; set; }
    public bool CollectsBankIfsc { get; set; }
    public bool RequiresIssueDate { get; set; }
    public bool RequiresExpiryDate { get; set; }
}

public sealed record SubmittedJoiningFile(Guid PublicId, string FileName, long Size);

public sealed class PublicRecruitmentDocumentMetadata
{
    public List<PublicRecruitmentDocumentMetadataItem> Documents { get; set; } = [];
    public string? DateOfBirth { get; set; }
    public bool AcceptOffer { get; set; }
    public List<PublicFormValue> OfferValues { get; set; } = [];
}

public sealed class PublicRecruitmentDocumentMetadataItem
{
    public string Id { get; set; } = "";
    public string DocumentNumber { get; set; } = "";
    public string? PreviousDocumentNumber { get; set; }
    public string? BankIfsc { get; set; }
    public DateTime? IssueDate { get; set; }
    public DateTime? ExpiryDate { get; set; }
}

public sealed record RecruitmentDocumentCollectionResult(string Status, bool AlreadySubmitted, string Message)
{
    public bool OfferAccepted { get; init; }
    public DateTime? AcceptedAtUtc { get; init; }
    [JsonIgnore] public PublicCandidateActionResult? OfferResponse { get; init; }
}

public sealed class RecruitmentDocumentCollectionValidationException(string message) : Exception(message);
