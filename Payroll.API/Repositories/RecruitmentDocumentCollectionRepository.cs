using System.Globalization;
using System.Net.Mail;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using Microsoft.AspNetCore.DataProtection;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentCollectionRepository(
    IConfiguration configuration, AttachmentRepository attachments, IDataProtectionProvider dataProtectionProvider)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly IDataProtector tokenProtector = dataProtectionProvider.CreateProtector("Payroll.API.RecruitmentDocumentCollectionToken.v1");
    internal const long MaximumSubmissionBytes = 100L * 1024 * 1024;
    private MySqlConnection Db() => new(configuration.GetConnectionString("Default"));

    // Keep DDL outside the mail transaction: MySQL DDL implicitly commits transactions.
    public static Task EnsureSchemaAsync(MySqlConnection db) => db.ExecuteAsync(@"
CREATE TABLE IF NOT EXISTS recruitment_document_collection_requests (
 Id BIGINT PRIMARY KEY AUTO_INCREMENT,ClientId INT NOT NULL,CandidateId BIGINT NOT NULL,
 RosterId BIGINT NULL,OfferId BIGINT NULL,ApplicationId BIGINT NULL,
 RecipientHash CHAR(64) NOT NULL,TokenHash CHAR(64) NOT NULL,TokenCipherText TEXT NOT NULL,
 Status VARCHAR(30) NOT NULL DEFAULT 'Open',RequirementsJson JSON NOT NULL,
 ExpiresAtUtc DATETIME(6) NOT NULL,CreatedByUserId INT NOT NULL,CreatedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
 UpdatedAtUtc DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),CompletedAtUtc DATETIME(6) NULL,
 UNIQUE KEY UX_document_collection_candidate(ClientId,CandidateId),UNIQUE KEY UX_document_collection_token(TokenHash)
);
CREATE TABLE IF NOT EXISTS recruitment_document_collection_files (
 RequestId BIGINT NOT NULL,AttachmentId BIGINT NOT NULL,FieldConfigurationId BIGINT NOT NULL,
 PRIMARY KEY(RequestId,AttachmentId),UNIQUE KEY UX_document_collection_attachment(AttachmentId)
);");

    public async Task<string> EnsureLinkAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, long candidateId, string recipientEmail, int actorUserId,
        long? rosterId = null, long? offerId = null, long? applicationId = null,
        IReadOnlyList<RecruitmentRequestedDocument>? documentRequests = null, bool requiresLegacyToken = true)
    {
        if (clientId <= 0 || candidateId <= 0 || actorUserId <= 0 || !IsEmail(recipientEmail))
            throw new RecruitmentDocumentCollectionValidationException("A valid offer recipient is required for document collection.");
        // Candidate lock serializes first-request creation as well as repeat mail attempts.
        var found = await db.ExecuteScalarAsync<long?>(@"SELECT c.Id FROM recruitment_candidates c
WHERE c.Id=@CandidateId AND (c.ClientId=@ClientId OR EXISTS(SELECT 1 FROM recruitment_candidate_applications a
WHERE a.CandidateId=c.Id AND a.ClientId=@ClientId)) FOR UPDATE", new { CandidateId = candidateId, ClientId = clientId }, tx);
        if (found is null) throw new UnauthorizedAccessException("The offer recipient does not belong to this client.");
        if (rosterId.HasValue && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_roster WHERE Id=@Id AND ClientId=@ClientId AND CandidateId=@CandidateId", new { Id = rosterId.Value, ClientId = clientId, CandidateId = candidateId }, tx) != 1)
            throw new UnauthorizedAccessException("The employee list record does not match the offer recipient.");
        if (offerId.HasValue && await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId
WHERE o.Id=@Id AND o.ClientId=@ClientId AND a.ClientId=@ClientId AND a.CandidateId=@CandidateId", new { Id = offerId.Value, ClientId = clientId, CandidateId = candidateId }, tx) != 1)
            throw new UnauthorizedAccessException("The offer does not match the recipient.");
        if (applicationId.HasValue && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_applications WHERE Id=@Id AND ClientId=@ClientId AND CandidateId=@CandidateId", new { Id = applicationId.Value, ClientId = clientId, CandidateId = candidateId }, tx) != 1)
            throw new UnauthorizedAccessException("The hiring application does not match the recipient.");
        var existing = await db.QuerySingleOrDefaultAsync<RequestRow>(@"SELECT * FROM recruitment_document_collection_requests
WHERE ClientId=@ClientId AND CandidateId=@CandidateId FOR UPDATE", new { ClientId = clientId, CandidateId = candidateId }, tx);
        if (existing?.Status == "Completed") return requiresLegacyToken ? tokenProtector.Unprotect(existing.TokenCipherText) : "";

        var available = await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(db, tx, clientId, includeAll: existing is not null);
        var previousRequirements = existing is null ? null : ReadRequirements(existing.RequirementsJson);
        var selections = documentRequests ?? previousRequirements?.Select(r => new RecruitmentRequestedDocument
            { FieldConfigurationId = r.FieldConfigurationId, Required = r.Required, DocumentNumberMode = r.DocumentNumberMode }).ToArray()
            ?? available.Where(IsSelectedByDefault).Select(f => new RecruitmentRequestedDocument { FieldConfigurationId = f.Id }).ToArray();
        ValidateSelections(selections, available.Select(f => f.Id));
        if (previousRequirements is not null && !PreservesRequestedDocuments(previousRequirements, selections, available))
            throw new RecruitmentDocumentCollectionValidationException("This recipient already has an open document request. Keep the originally requested documents and mandatory settings when resending the offer.");
        var snapshots = SnapshotRequirements(selections, available);
        var recipientHash = EmailHash(recipientEmail);
        var reuse = existing is not null && existing.RecipientHash == recipientHash && existing.ExpiresAtUtc > DateTime.UtcNow
            && (!offerId.HasValue || !existing.OfferId.HasValue || existing.OfferId == offerId);
        var token = reuse ? (requiresLegacyToken ? tokenProtector.Unprotect(existing!.TokenCipherText) : "") : NewToken();
        var expiry = DateTime.UtcNow.AddDays(Math.Clamp(configuration.GetValue("PublicPortal:DocumentRequestValidityDays", 30), 1, 365));
        await db.ExecuteAsync(@"INSERT INTO recruitment_document_collection_requests
(ClientId,CandidateId,RosterId,OfferId,ApplicationId,RecipientHash,TokenHash,TokenCipherText,RequirementsJson,ExpiresAtUtc,CreatedByUserId)
VALUES(@ClientId,@CandidateId,@RosterId,@OfferId,@ApplicationId,@RecipientHash,@TokenHash,@Cipher,@Requirements,@Expiry,@Actor)
ON DUPLICATE KEY UPDATE RosterId=COALESCE(VALUES(RosterId),RosterId),OfferId=COALESCE(VALUES(OfferId),OfferId),
ApplicationId=COALESCE(VALUES(ApplicationId),ApplicationId),RecipientHash=VALUES(RecipientHash),TokenHash=VALUES(TokenHash),
TokenCipherText=VALUES(TokenCipherText),RequirementsJson=VALUES(RequirementsJson),ExpiresAtUtc=VALUES(ExpiresAtUtc),UpdatedAtUtc=UTC_TIMESTAMP(6)",
            new { ClientId = clientId, CandidateId = candidateId, RosterId = rosterId, OfferId = offerId, ApplicationId = applicationId,
                RecipientHash = recipientHash, TokenHash = reuse ? existing!.TokenHash : Hash(token),
                Cipher = reuse ? existing!.TokenCipherText : tokenProtector.Protect(token),
                Requirements = existing?.RequirementsJson ?? JsonSerializer.Serialize(snapshots, Json), Expiry = expiry, Actor = actorUserId }, tx);
        return token;
    }

    public async Task<PublicRecruitmentDocumentRequest?> GetPublicAsync(string token, RecruitmentCandidateActionRepository? candidateActions = null)
    {
        var access = ReadCombinedOfferLink(token);
        var documentToken = access?.DocumentToken ?? token;
        if (!IsToken(documentToken)) return null;
        return await GetPublicByHashAsync(Hash(documentToken), access?.OfferId,
            access is null ? null : Hash(access.ActionToken), candidateActions,
            $"/api/public/recruitment/actions/{Uri.EscapeDataString(token)}/offer-document");
    }

    internal async Task<PublicRecruitmentDocumentRequest?> GetPublicByHashAsync(string documentHash, long? offerId,
        string? actionHash, RecruitmentCandidateActionRepository? candidateActions, string documentUrl, bool verifiedJoining = false)
    {
        await using var db = Db(); await db.OpenAsync();
        var row = await db.QuerySingleOrDefaultAsync<RequestRow>("SELECT * FROM recruitment_document_collection_requests WHERE TokenHash=@Hash", new { Hash = documentHash });
        if (row is null) return null;
        var status = PublicStatus(row.Status, row.ExpiresAtUtc, DateTime.UtcNow);
        if (row.IsRosterOnly)
            return State(status == "Unavailable" ? status : row.ExpiresAtUtc <= DateTime.UtcNow ? "Expired" : "SignInRequired");
        if (status != "Open" && (offerId is null || status != "Completed")) return State(status);
        if (!await CandidateInRequestScopeAsync(db, null, row)) return State("Unavailable");
        PublicRecruitmentCandidateActionContext? offerReview = null;
        if (offerId.HasValue)
        {
            if (candidateActions is null || actionHash is null || OfferBinding(row, offerId.Value) is not { } binding
                || !await candidateActions.MatchesOfferByHashAsync(db, actionHash, binding)) return State("Unavailable");
            offerReview = await candidateActions.GetPublicByHashAsync(actionHash, documentUrl);
            if (offerReview?.Offer is null) return State("Unavailable");
            if (offerReview.Offer.Status is "Pending Candidate" or "Released"
                && offerReview.Offer.ExpiryDate?.Date < DateTime.UtcNow.Date) return State("Expired");
        }
        var identity = await ReadQuickIdentityAsync(db, row);
        if (status == "Completed")
        {
            var reviewUploads = offerReview?.Status == "Open" && row.OfferId == offerId;
            // Never expose saved numbers or documents on the original, unverified bearer.
            if (reviewUploads && row.ExpiresAtUtc <= DateTime.UtcNow) return State("Expired");
            if (reviewUploads && !verifiedJoining) return State("SignInRequired");
            var completed = reviewUploads ? await SubmittedFormAsync(db, row, identity) : State(status);
            completed.OfferReview = offerReview;
            completed.CandidateEmail = identity?.Email;
            if (offerReview?.Offer?.Status == "Accepted")
                completed.AcceptedAtUtc = await PipelineAcceptedAtAsync(db, offerId);
            return completed;
        }
        var requirements = ReadRequirements(row.RequirementsJson);
        var fields = await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(db, null, row.ClientId, includeAll: true);
        if (requirements.Count == 0 || requirements.Any(r => !fields.Any(f => f.Id == r.FieldConfigurationId))) return State("Unavailable");
        var response = BuildPublicRequest(row.ClientId, requirements, fields, identity, row.ExpiresAtUtc);
        response.OfferReview = offerReview;
        return response;
    }

    internal static async Task<PublicRecruitmentDocumentRequest> PreviewQuickRequestAsync(MySqlConnection db, int clientId, long candidateId,
        string candidateName, string candidateEmail, string positionTitle, IReadOnlyList<RecruitmentRequestedDocument> selections,
        long? applicationId = null, long? generatedOfferId = null)
    {
        var existing = await db.QuerySingleOrDefaultAsync<RequestRow>(@"SELECT Status,RequirementsJson FROM recruitment_document_collection_requests
WHERE ClientId=@ClientId AND CandidateId=@CandidateId", new { ClientId = clientId, CandidateId = candidateId });
        if (existing?.Status == "Completed") return State("Completed");
        var fields = await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(db, null, clientId, includeAll: existing is not null);
        ValidateSelections(selections, fields.Select(field => field.Id));
        var requirements = existing is null ? SnapshotRequirements(selections, fields) : ReadRequirements(existing.RequirementsJson);
        if (existing is not null && !PreservesRequestedDocuments(requirements, selections, fields))
            throw new RecruitmentDocumentCollectionValidationException("This candidate already has a document request. Keep their original document choices when resending.");
        if (requirements.Any(requirement => !fields.Any(field => field.Id == requirement.FieldConfigurationId))) return State("Unavailable");
        var identity = generatedOfferId.HasValue ? await ReadQuickIdentityAsync(db, new RequestRow
        {
            ClientId = clientId, CandidateId = candidateId, ApplicationId = applicationId, OfferId = generatedOfferId,
            RecipientHash = EmailHash(candidateEmail)
        }) : new QuickDocumentIdentity(candidateName, candidateEmail, positionTitle);
        return BuildPublicRequest(clientId, requirements, fields, identity);
    }

    private static List<RequirementSnapshot> SnapshotRequirements(IReadOnlyList<RecruitmentRequestedDocument> selections,
        IReadOnlyList<AttachmentFieldConfiguration> fields) => selections.Select(selection =>
        {
            var field = fields.Single(field => field.Id == selection.FieldConfigurationId);
            return new RequirementSnapshot
            {
                FieldConfigurationId = field.Id, Required = selection.Required, Label = AttachmentRepository.JoiningDocumentDisplayLabel(field),
                DocumentNumberMode = field.ClientDocumentNumberMode ?? selection.DocumentNumberMode ?? DefaultNumberMode(field), DocumentNumberLabel = NumberFieldLabel(field)
            };
        }).ToList();

    // Keep the IDs bound to old uploads. Add a newly requested attribute only once, even if bound to several forms.
    private static List<RequirementSnapshot> EffectiveDocuments(int clientId, List<RequirementSnapshot> original,
        IReadOnlyList<AttachmentFieldConfiguration> fields, IReadOnlySet<long>? saved = null)
    {
        var items = WithOptionalResume(original, fields, clientId);
        var byId = fields.ToDictionary(f => f.Id);
        var seen = new HashSet<long>();
        var result = new List<RequirementSnapshot>();
        foreach (var item in items)
        {
            if (!byId.TryGetValue(item.FieldConfigurationId, out var field)) { result.Add(item); continue; }
            seen.Add(field.AttachmentAttributeId);
            if (field.ClientFileMode == "Hidden" && saved?.Contains(field.Id) != true) continue;
            if (field.ClientFileMode is not null) item.Required = field.ClientFileMode == "Required";
            result.Add(item);
        }
        foreach (var field in fields.Where(f => f.ClientFileMode is "Optional" or "Required").OrderByDescending(f => f.ClientId == clientId))
        {
            if (!seen.Add(field.AttachmentAttributeId)) continue;
            result.Add(new RequirementSnapshot { FieldConfigurationId = field.Id, Required = field.ClientFileMode == "Required",
                Label = AttachmentRepository.JoiningDocumentDisplayLabel(field), DocumentNumberMode = DefaultNumberMode(field),
                DocumentNumberLabel = NumberFieldLabel(field) });
        }
        return result;
    }

    private static PublicRecruitmentDocumentRequest BuildPublicRequest(int clientId, List<RequirementSnapshot> requirements,
        IReadOnlyList<AttachmentFieldConfiguration> fields, QuickDocumentIdentity? identity, DateTime? expiry = null)
    {
        requirements = EffectiveDocuments(clientId, requirements, fields);
        return new PublicRecruitmentDocumentRequest { ExpiresAtUtc = expiry,
            CandidateName = identity?.Name, CandidateEmail = identity?.Email, PositionTitle = identity?.PositionTitle,
            CollectDateOfBirth = identity is not null,
            Documents = requirements.Select(r => PublicDocument(r, fields.Single(f => f.Id == r.FieldConfigurationId), identity is not null)).ToArray() };
    }

    public async Task<RecruitmentDocumentCollectionResult?> SubmitAsync(string token, string email,
        PublicRecruitmentDocumentMetadata metadata, IFormFileCollection files, string ipAddress, string userAgent, CancellationToken cancellationToken,
        RecruitmentCandidateActionRepository? candidateActions = null)
    {
        var access = ReadCombinedOfferLink(token);
        var documentToken = access?.DocumentToken ?? token;
        if (!IsToken(documentToken)) return null;
        return await SubmitByHashAsync(Hash(documentToken), access?.OfferId, access is null ? null : Hash(access.ActionToken),
            email, metadata, files, ipAddress, userAgent, cancellationToken, candidateActions);
    }

    internal async Task<RecruitmentDocumentCollectionResult?> SubmitByHashAsync(string documentHash, long? offerId, string? actionHash,
        string email, PublicRecruitmentDocumentMetadata metadata, IFormFileCollection files, string ipAddress,
        string userAgent, CancellationToken cancellationToken, RecruitmentCandidateActionRepository? candidateActions,
        AdminJoiningScope? admin = null, DeliveredJoiningOffer? roster = null)
    {
        if (admin is not null)
        {
            if (!RecruitmentAdminJoiningEndpoints.Allowed(admin.Actor) || documentHash != admin.DocumentHash
                || offerId != admin.OfferId || actionHash != admin.ActionHash
                || !IsEmail(admin.Email) || !string.Equals(email, admin.Email, StringComparison.OrdinalIgnoreCase)) return null;
            if (metadata.AcceptOffer || metadata.OfferValues is { Count: > 0 })
                throw new RecruitmentDocumentCollectionValidationException("Only the candidate can respond to the offer.");
        }
        var rosterId = admin?.RosterId ?? roster?.RosterId;
        var acceptRoster = roster is { RosterId: not null } && admin is null && metadata.AcceptOffer;
        if (rosterId.HasValue && metadata.OfferValues is { Count: > 0 })
            throw new RecruitmentDocumentCollectionValidationException("This offer has no extra response fields.");
        if (metadata.AcceptOffer && !acceptRoster && (!offerId.HasValue || actionHash is null || candidateActions is null))
            throw new RecruitmentDocumentCollectionValidationException("Use the offer review link to accept this offer.");
        await using var db = Db(); await db.OpenAsync(cancellationToken);
        await using var tx = await db.BeginTransactionAsync(cancellationToken);
        AttachmentRepository.DocumentCollectionBatch? batch = null;
        var committed = false;
        try
        {
            var initial = await db.QuerySingleOrDefaultAsync<RequestRow>("SELECT * FROM recruitment_document_collection_requests WHERE TokenHash=@Hash", new { Hash = documentHash }, tx);
            if (initial is null) return null;
            PublicCandidateActionResult? accepted = null;
            DateTime? acceptedAt = null;
            if (rosterId.HasValue)
            {
                if (initial.RosterId != rosterId || !initial.IsRosterOnly) return null;
                // Serialize with release, HR acceptance and other candidate clicks on this exact roster row.
                await db.ExecuteScalarAsync<long?>("SELECT Id FROM recruitment_document_roster WHERE Id=@RosterId AND ClientId=@ClientId FOR UPDATE",
                    new { initial.RosterId, initial.ClientId }, tx);
            }
            if (admin is { RosterId: null })
            {
                // Match offer response lock order before locking the candidate and request.
                await db.ExecuteScalarAsync<long?>("SELECT CurrentStageInstanceId FROM recruitment_application_pipeline_instances WHERE ApplicationId=@ApplicationId FOR UPDATE",
                    new { admin.ApplicationId }, tx);
            }
            if (admin is null && metadata.AcceptOffer && !acceptRoster)
            {
                if (OfferBinding(initial, offerId!.Value) is not { } binding || !await CandidateInRequestScopeAsync(db, tx, initial))
                    throw new RecruitmentDocumentCollectionValidationException("The offer link is unavailable. Please contact HR.");
                VerifyRecipient(initial, email);
                // Lock the pipeline before the candidate row, matching the ordinary offer response path.
                var (result, error) = await candidateActions!.AcceptWithDocumentsByHashAsync(db, tx, actionHash!, binding,
                    metadata.OfferValues ?? [], ipAddress, userAgent);
                accepted = result ?? throw new RecruitmentDocumentCollectionValidationException(error);
                acceptedAt = await PipelineAcceptedAtAsync(db, offerId, tx);
            }
            // Match the candidate -> request lock order used by outgoing mail.
            var candidate = await db.ExecuteScalarAsync<long?>("SELECT Id FROM recruitment_candidates WHERE Id=@Id FOR UPDATE", new { Id = initial.CandidateId }, tx);
            var row = await db.QuerySingleOrDefaultAsync<RequestRow>("SELECT * FROM recruitment_document_collection_requests WHERE Id=@Id AND TokenHash=@Hash FOR UPDATE", new { initial.Id, Hash = documentHash }, tx);
            if (row is null) return null;
            var state = PublicStatus(row.Status, row.ExpiresAtUtc, DateTime.UtcNow);
            // A candidate-wide document request can be reassigned when HR sends a later offer.
            if (row.IsRosterOnly || rosterId.HasValue)
            {
                if (!row.IsRosterOnly || row.RosterId != rosterId || state is not ("Open" or "Completed") || offerId is null) return null;
                var delivery = await RosterDeliveryAsync(db, documentHash, offerId, tx, cancellationToken, lockRows: true);
                if (delivery is null || delivery.RequestId != row.Id || delivery.CandidateId != candidate
                    || delivery.RosterId != rosterId || delivery.ClientId != row.ClientId
                    || delivery.PdfHash != (admin?.PdfHash ?? roster?.PdfHash)
                    || roster is not null && (roster.DocumentHash != row.TokenHash || roster.OfferId != offerId
                        || roster.RequestId != row.Id || roster.RevisionKey != delivery.RevisionKey)
                    || !string.Equals(delivery.Recipient, email.Trim(), StringComparison.OrdinalIgnoreCase)
                    || admin is not null && (admin.RequestId != row.Id || admin.ClientId != row.ClientId
                        || admin.CandidateId != candidate || admin.LinkHash != documentHash)) return null;
                if (acceptRoster || admin is not null)
                {
                    if (!await CurrentReleaseAsync(db, delivery, tx))
                        throw new RecruitmentDocumentCollectionValidationException("This letter was replaced. Please ask HR for the current offer.");
                    var previous = await RosterAcceptedAtAsync(db, delivery, tx);
                    if (previous.HasValue && admin is not null)
                        throw new RecruitmentDocumentCollectionValidationException("This offer has already been accepted. Reopen the link to view it.");
                    if (previous.HasValue) return Completed(true) with { OfferAccepted = true, AcceptedAtUtc = previous };
                    if (acceptRoster) acceptedAt = await AcceptRosterAsync(db, tx, delivery);
                }
            }
            else if (admin is not null && (state is not ("Open" or "Completed") || row.Id != admin.RequestId || row.ClientId != admin.ClientId
                || candidate != admin.CandidateId || row.CandidateId != admin.CandidateId
                || row.ApplicationId != admin.ApplicationId || row.OfferId != admin.OfferId
                || row.TokenHash != admin.DocumentHash || row.RecipientHash != EmailHash(admin.Email)
                || !await AdminScopeStillOpenAsync(db, tx, admin, cancellationToken))) return null;
            if (accepted is not null)
            {
                VerifyRecipient(row, email);
                if (OfferBinding(row, offerId!.Value) is null)
                    throw new RecruitmentDocumentCollectionValidationException("The offer link has changed. Please reopen it and try again.");
            }
            var finishing = state == "Completed";
            if (finishing && accepted is null && !acceptRoster && admin is null) return Completed(true);
            if (finishing && !row.IsRosterOnly && row.OfferId != offerId)
            {
                if (files.Count > 0) throw new RecruitmentDocumentCollectionValidationException("Reopen the current offer to upload documents.");
                await tx.CommitAsync(cancellationToken);
                committed = true;
                return Completed(true) with { OfferAccepted = true, OfferResponse = accepted, AcceptedAtUtc = acceptedAt };
            }
            if (!finishing && state != "Open") throw new RecruitmentDocumentCollectionValidationException("This link has expired or is unavailable. Please contact HR.");
            if (candidate is null || !await CandidateInRequestScopeAsync(db, tx, row))
                throw new RecruitmentDocumentCollectionValidationException("Document collection is unavailable. Please contact HR.");
            VerifyRecipient(row, email);
            var quickIdentity = await ReadQuickIdentityAsync(db, row, tx);
            string? dateOfBirth = null;
            if (!finishing && !string.IsNullOrWhiteSpace(metadata.DateOfBirth) && quickIdentity is not null)
            {
                if (!DateOnly.TryParseExact(metadata.DateOfBirth, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var dob)
                    || dob >= DateOnly.FromDateTime(DateTime.UtcNow))
                    throw new RecruitmentDocumentCollectionValidationException("Enter a valid date of birth.");
                dateOfBirth = dob.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            }
            var requirements = ReadRequirements(row.RequirementsJson);
            var fields = await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(db, tx, row.ClientId, includeAll: true);
            if (requirements.Count == 0 || requirements.Any(r => !fields.Any(f => f.Id == r.FieldConfigurationId)))
                throw new RecruitmentDocumentCollectionValidationException("Document collection is unavailable. Please contact HR.");
            var form = finishing ? await SubmittedFormAsync(db, row, quickIdentity, tx) : null;
            if (form is not null && form.Status != "Completed")
                throw new RecruitmentDocumentCollectionValidationException("Some saved documents are unavailable. Please contact HR.");
            var saved = form?.Documents.Where(d => d.SubmittedFiles.Count > 0)
                .ToDictionary(d => long.Parse(d.Id, CultureInfo.InvariantCulture)) ?? [];
            var effective = EffectiveDocuments(row.ClientId, requirements, fields, saved.Keys.ToHashSet());
            var documents = form?.Documents ?? effective.Select(r => PublicDocument(r,
                fields.Single(f => f.Id == r.FieldConfigurationId), quickIdentity is not null)).ToArray();
            ValidateSubmission(documents.Select(doc =>
            {
                var count = doc.SubmittedFiles.Count;
                var missing = Math.Max(0, doc.MinimumFileCount - count);
                var available = count > 0 && missing == 0 ? 0 : Math.Max(0, doc.MaximumFileCount - count);
                return (doc.Id, doc.Required, missing, available);
            }).ToArray(), metadata, files,
                allowEmpty: finishing || accepted is not null || acceptRoster);
            if (form is not null) await CompleteNumbersAsync(db, tx, row, metadata, form, admin?.Actor.Id);
            if (fields.Any(f => f.ClientFileMode is not null))
                await db.ExecuteAsync("UPDATE recruitment_document_collection_requests SET RequirementsJson=@items WHERE Id=@Id",
                    new { row.Id, items = JsonSerializer.Serialize(effective, Json) }, tx);
            if (finishing && files.Count == 0)
            {
                await tx.CommitAsync(cancellationToken);
                committed = true;
                return Completed(true) with { OfferAccepted = accepted is not null || acceptRoster, OfferResponse = accepted, AcceptedAtUtc = acceptedAt };
            }
            var bankIfsc = new Dictionary<string, string>();
            var uploads = files.Select(file =>
            {
                var id = file.Name[6..];
                var field = fields.Single(f => f.Id.ToString(CultureInfo.InvariantCulture) == id);
                var item = metadata.Documents.SingleOrDefault(d => d.Id == id);
                var requirement = effective.Single(r => r.FieldConfigurationId == field.Id);
                var numberMode = StoredNumberMode(requirement, field);
                var savedDoc = saved.GetValueOrDefault(field.Id);
                var number = numberMode == "Hidden" ? "" : savedDoc?.DocumentNumber ?? item?.DocumentNumber?.Trim() ?? "";
                var ifsc = savedDoc?.BankIfsc ?? item?.BankIfsc?.Trim().ToUpperInvariant() ?? "";
                if (CollectsBankIfsc(field, quickIdentity is not null, numberMode) && (numberMode == "Required" || number.Length > 0 || ifsc.Length > 0))
                {
                    if (!Regex.IsMatch(ifsc, @"^[A-Z]{4}0[A-Z0-9]{6}$", RegexOptions.CultureInvariant))
                        throw new RecruitmentDocumentCollectionValidationException("Enter a valid IFSC code for the bank document.");
                    bankIfsc[id] = ifsc;
                }
                return new AttachmentRepository.DocumentCollectionUpload(field, new AttachmentUploadMetadata
                { FieldConfigurationId = field.Id, EntityType = "CANDIDATE", EntityId = row.CandidateId,
                    DocumentNumber = number, IssueDate = item?.IssueDate, ExpiryDate = item?.ExpiryDate }, file, numberMode == "Required");
            }).ToArray();
            var resumeFieldIds = uploads.Where(upload => AttachmentRepository.JoiningDocumentKind(upload.Field) == "RESUME")
                .Select(upload => upload.Field.Id).ToHashSet();
            if (resumeFieldIds.Count > 0) await ValidateCollectedResumeCandidateAsync(db, tx, row.CandidateId);
            batch = await attachments.StoreDocumentCollectionAsync(db, tx, row.ClientId, row.CandidateId, uploads, ipAddress, userAgent,
                cancellationToken, admin?.Actor.Id);
            var resumeIds = new List<long>();
            foreach (var stored in batch.Attachments)
            {
                await db.ExecuteAsync("INSERT INTO recruitment_document_collection_files(RequestId,AttachmentId,FieldConfigurationId) VALUES(@RequestId,@AttachmentId,@FieldId)",
                    new { RequestId = row.Id, AttachmentId = stored.AttachmentId, FieldId = stored.FieldConfigurationId }, tx);
                if (resumeFieldIds.Contains(stored.FieldConfigurationId))
                    resumeIds.Add(await RecruitmentTalentRepository.RegisterResumeAttachmentAsync(db, tx, row.CandidateId, stored.PublicId, stored.VersionNumber));
            }
            await db.ExecuteAsync("UPDATE recruitment_document_collection_requests SET Status='Completed',CompletedAtUtc=UTC_TIMESTAMP(6),UpdatedAtUtc=UTC_TIMESTAMP(6) WHERE Id=@Id AND Status='Open'", new { row.Id }, tx);
            var activityMetadata = JsonSerializer.Serialize(new { requestId = row.Id, attachmentCount = batch.Attachments.Count, resumeIds }, Json);
            var verifiedDetails = finishing
                ? await db.ExecuteScalarAsync<string>("SELECT JSON_MERGE_PATCH(@previous,@patch)",
                    new { previous = await SubmissionDetailsAsync(db, row.Id, tx) ?? "{}",
                        patch = JsonSerializer.Serialize(new { additionalFiles = batch.Attachments.Count, bankIfsc }, Json) }, tx)
                : JsonSerializer.Serialize(new { requestId = row.Id, attachmentCount = batch.Attachments.Count, resumeIds, dateOfBirth, bankIfsc }, Json);
            await db.ExecuteAsync(@"INSERT INTO person_activity_events
(ClientId,CandidateId,EmployeeId,ModuleCode,EventType,EventTitle,EventSummary,ResourceType,ResourceId,ActorUserId,Visibility,IsSensitive,MetadataJson,OccurredAt)
SELECT @ClientId,c.Id,c.EmployeeId,'RECRUITMENT','OFFER_DOCUMENTS_SUBMITTED',@EventTitle,
@EventSummary,'RecruitmentDocumentCollection',@ResourceId,@ActorId,'HR',TRUE,@Metadata,UTC_TIMESTAMP()
FROM recruitment_candidates c WHERE c.Id=@CandidateId;
INSERT INTO recruitment_audit(EntityType,EntityId,Action,NewValueJson,ChangedByUserId)
VALUES('RecruitmentDocumentCollection',@RequestId,@AuditAction,@VerifiedDetails,COALESCE(@ActorId,0))",
                new { row.ClientId, row.CandidateId, RequestId = row.Id, ResourceId = row.Id.ToString(CultureInfo.InvariantCulture),
                    ActorId = admin?.Actor.Id,
                    EventTitle = admin is null ? "Candidate submitted joining documents" : "Superadmin submitted joining documents",
                    EventSummary = admin is null ? "External document request completed" : $"Documents uploaded for offer #{admin.OfferId} on behalf of the candidate",
                    AuditAction = admin is null ? "Candidate submitted documents" : "Superadmin submitted documents",
                    Metadata = activityMetadata, VerifiedDetails = verifiedDetails }, tx);
            await tx.CommitAsync(cancellationToken);
            committed = true;
            return Completed(false) with { OfferAccepted = accepted is not null || acceptRoster, OfferResponse = accepted, AcceptedAtUtc = acceptedAt };
        }
        finally
        {
            if (!committed)
            {
                await tx.RollbackAsync(CancellationToken.None);
                if (batch is not null) await attachments.DeleteDocumentCollectionBlobsAsync(batch);
            }
        }
    }

    private static async Task<DateTime?> PipelineAcceptedAtAsync(MySqlConnection db, long? offerId, MySqlTransaction? tx = null)
    {
        var time = await db.ExecuteScalarAsync<DateTime?>("SELECT MAX(DecidedAtUtc) FROM recruitment_candidate_action_decisions WHERE OfferId=@OfferId AND DecisionCode='ACCEPTED'",
            new { OfferId = offerId }, tx);
        return time.HasValue ? DateTime.SpecifyKind(time.Value, DateTimeKind.Utc) : null;
    }

    internal static void ValidateSelections(IReadOnlyList<RecruitmentRequestedDocument> selections, IEnumerable<long> available)
    {
        var allowed = available.ToHashSet();
        if (selections.Count == 0) throw new RecruitmentDocumentCollectionValidationException("Select at least one requested document.");
        if (selections.Count > 64 || selections.Any(s => s is null) || selections.Select(s => s.FieldConfigurationId).Distinct().Count() != selections.Count || selections.Any(s => !allowed.Contains(s.FieldConfigurationId)))
            throw new RecruitmentDocumentCollectionValidationException("One or more requested documents are unavailable. Refresh the document list.");
        if (selections.Any(s => s.DocumentNumberMode is not (null or "Hidden" or "Optional" or "Required")))
            throw new RecruitmentDocumentCollectionValidationException("Select Hidden, Optional or Required for the document number.");
    }

    internal static void ValidateSubmission(IReadOnlyList<(string Id, bool Required, int Minimum, int Maximum)> requirements,
        PublicRecruitmentDocumentMetadata metadata, IFormFileCollection files, bool allowEmpty = false)
    {
        var ids = requirements.Select(r => r.Id).ToHashSet(StringComparer.Ordinal);
        if (files.Count > 64 || files.Sum(f => f.Length) > MaximumSubmissionBytes)
            throw new RecruitmentDocumentCollectionValidationException("The submitted documents exceed the total upload limit of 100 MB.");
        if (metadata.Documents is null || metadata.Documents.Count > 64 || metadata.Documents.Any(d => d is null || !ids.Contains(d.Id) || (d.DocumentNumber?.Length ?? 0) > 180)
            || metadata.Documents.Select(d => d.Id).Distinct(StringComparer.Ordinal).Count() != metadata.Documents.Count
            || files.Any(f => !f.Name.StartsWith("files-", StringComparison.Ordinal) || !ids.Contains(f.Name[6..])))
            throw new RecruitmentDocumentCollectionValidationException("The submitted document fields do not match this request.");
        foreach (var requirement in requirements)
        {
            var count = files.Count(f => f.Name == "files-" + requirement.Id);
            if (count < (requirement.Required ? requirement.Minimum : 0) || count > requirement.Maximum)
                throw new RecruitmentDocumentCollectionValidationException("Upload all mandatory documents within the allowed file counts.");
        }
        if (files.Count == 0 && !allowEmpty) throw new RecruitmentDocumentCollectionValidationException("Select at least one document to submit.");
    }

    internal static string PublicStatus(string status, DateTime expires, DateTime now) => status == "Completed" ? "Completed" : status != "Open" ? "Unavailable" : expires <= now ? "Expired" : "Open";
    internal static string EmailHash(string email) => Hash(email.Trim().ToLowerInvariant());
    internal static string PublicLabel(string value, string clientName)
    {
        var label = value ?? "";
        if (!string.IsNullOrWhiteSpace(clientName)) label = Regex.Replace(label, Regex.Escape(clientName), "", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        // Legacy fields sometimes use a client acronym rather than the full client name.
        foreach (var word in (clientName ?? "").Split([' ', '-', '/', ','], StringSplitOptions.RemoveEmptyEntries).Where(w => w.Length >= 3))
            label = Regex.Replace(label, @"\b" + Regex.Escape(word) + @"\b", "", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        label = Regex.Replace(label, @"\s+", " ").Trim(' ', '-', '/', ':');
        return string.IsNullOrEmpty(label) ? "Document" : label;
    }

    private static string Hash(string value) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value))).ToLowerInvariant();
    private sealed record QuickDocumentIdentity(string Name, string Email, string PositionTitle);

    private static async Task<QuickDocumentIdentity?> ReadQuickIdentityAsync(MySqlConnection db, RequestRow row, MySqlTransaction? tx = null)
    {
        if (row.ApplicationId is null) return null;
        var identity = await db.QuerySingleOrDefaultAsync<QuickDocumentIdentity>(@"
SELECT TRIM(CONCAT_WS(' ', candidate.FirstName, NULLIF(candidate.LastName,''))) Name,candidate.Email,position.PositionTitle
FROM recruitment_candidate_applications application
JOIN recruitment_candidates candidate ON candidate.Id=application.CandidateId
JOIN recruitment_open_positions position ON position.Id=application.PositionId
LEFT JOIN recruitment_requisitions request ON request.Id=position.RequisitionId AND request.ClientId=application.ClientId
LEFT JOIN recruitment_offers offer ON offer.Id=@OfferId AND offer.ApplicationId=application.Id
WHERE application.Id=@ApplicationId AND application.ClientId=@ClientId AND candidate.Id=@CandidateId
AND (application.SourceType='Q bulk candidate' OR request.SourceType='Quick Recruitment' OR EXISTS(
 SELECT 1 FROM entity_attachments letter WHERE letter.public_id=offer.OfferLetterAttachmentPublicId
 AND letter.storage_key LIKE 'generated-final-offer/v1/%'))", row, tx);
        return identity is not null && IsEmail(identity.Email) && EmailHash(identity.Email) == row.RecipientHash ? identity : null;
    }
    private static async Task<bool> CandidateInRequestScopeAsync(MySqlConnection db, MySqlTransaction? tx, RequestRow row) =>
        await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM recruitment_candidates c WHERE c.Id=@CandidateId
AND (c.ClientId=@ClientId OR EXISTS(SELECT 1 FROM recruitment_candidate_applications a WHERE a.CandidateId=c.Id AND a.ClientId=@ClientId))",
            new { row.CandidateId, row.ClientId }, tx) == 1;
    private static string NewToken() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    private static bool IsToken(string value) => !string.IsNullOrEmpty(value) && Regex.IsMatch(value, "^[A-Za-z0-9_-]{43}$", RegexOptions.CultureInvariant);
    private static bool IsEmail(string value) => !string.IsNullOrWhiteSpace(value) && value.Length <= 254 && MailAddress.TryCreate(value.Trim(), out var parsed) && string.Equals(parsed.Address, value.Trim(), StringComparison.OrdinalIgnoreCase);
    private static RecruitmentDocumentCollectionResult Completed(bool already) => new("Completed", already, already ? "Already submitted." : "Your documents were submitted successfully.");
    private static PublicRecruitmentDocumentRequest State(string status) => new() { Status = status, Message = status == "Completed" ? "Already submitted." : status == "Expired" ? "This link has expired. Please contact HR." : "Document collection is unavailable. Please contact HR." };
    private static List<RequirementSnapshot> ReadRequirements(string json) => JsonSerializer.Deserialize<List<RequirementSnapshot>>(json, Json) ?? [];
    private static string StoredNumberMode(RequirementSnapshot requirement, AttachmentFieldConfiguration field) =>
        field.ClientDocumentNumberMode ?? requirement.DocumentNumberMode ?? LegacyNumberMode(field);

    // A newer offer default must not add a mandatory step to an already issued request.
    internal static string LegacyNumberMode(AttachmentFieldConfiguration field) =>
        field.RequiresDocumentNumber ? "Required" : DefaultNumberMode(field) == "Hidden" ? "Hidden" : "Optional";

    private static bool CollectsBankIfsc(AttachmentFieldConfiguration field, bool quick, string numberMode) =>
        quick && numberMode != "Hidden" && AttachmentRepository.JoiningDocumentKind(field) == "BANK";

    private static PublicRecruitmentRequestedDocument PublicDocument(RequirementSnapshot r, AttachmentFieldConfiguration f, bool quick)
    {
        var numberMode = f.ClientFileMode == "Hidden" ? "Hidden" : StoredNumberMode(r, f);
        var collectsBankIfsc = CollectsBankIfsc(f, quick, numberMode);
        return new()
        {
            Id = f.Id.ToString(CultureInfo.InvariantCulture), Label = r.Label, Required = r.Required,
            MinimumFileCount = r.Required ? Math.Max(1, f.MinimumFileCount) : 0, MaximumFileCount = DocumentMaximum(f),
            MaximumFileSizeBytes = f.MaximumFileSizeBytes, AllowedExtensions = JsonSerializer.Deserialize<string[]>(f.AllowedExtensionsJson) ?? [],
            CollectsDocumentNumber = numberMode != "Hidden", RequiresDocumentNumber = numberMode == "Required",
            DocumentInputType = f.DocumentInputType,
            DocumentNumberLabel = f.DocumentInputType == "Date" && (r.DocumentNumberLabel ?? NumberFieldLabel(f)) == "Document number"
                ? AttachmentRepository.JoiningDocumentKind(f) == "DOB" ? "Date of birth" : "Date"
                : r.DocumentNumberLabel ?? NumberFieldLabel(f),
            RequiresIssueDate = f.RequiresIssueDate, RequiresExpiryDate = f.RequiresExpiryDate,
            CollectsBankIfsc = collectsBankIfsc, RequiresBankIfsc = collectsBankIfsc && numberMode == "Required"
        };
    }
    private sealed class RequirementSnapshot
    {
        public long FieldConfigurationId { get; set; }
        public bool Required { get; set; }
        public string Label { get; set; } = "Document";
        public string? DocumentNumberMode { get; set; }
        public string? DocumentNumberLabel { get; set; }
    }
    private sealed class RequestRow
    {
        public long Id { get; set; }
        public int ClientId { get; set; }
        public long CandidateId { get; set; }
        public long? RosterId { get; set; }
        public bool IsRosterOnly => RosterId.HasValue && !OfferId.HasValue && !ApplicationId.HasValue;
        public long? OfferId { get; set; }
        public long? ApplicationId { get; set; }
        public string RecipientHash { get; set; } = "";
        public string TokenHash { get; set; } = "";
        public string TokenCipherText { get; set; } = "";
        public string Status { get; set; } = "";
        public string RequirementsJson { get; set; } = "[]";
        public DateTime ExpiresAtUtc { get; set; }
    }
}
