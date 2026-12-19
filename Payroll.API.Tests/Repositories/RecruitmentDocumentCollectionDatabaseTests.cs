using System.Text;
using System.Text.Json;
using Dapper;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Logging.Abstractions;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentDocumentCollectionDatabaseTests
{
    private sealed class IsolatedFactAttribute : FactAttribute
    {
        public IsolatedFactAttribute()
        {
            if (Environment.GetEnvironmentVariable("FREVO_DOCUMENT_COLLECTION_TEST_DB") is null) Skip = "Explicit isolated localhost document collection database required.";
        }
    }

    [IsolatedFact]
    public async Task Requests_reuse_global_catalog_rotate_recipient_and_complete_atomically_once_even_concurrently()
    {
        await using var f = await Fixture.CreateAsync();
        var fields = await f.Repository.GetCatalogAsync(55, f.User);
        Assert.Equal(17, fields.Count);
        Assert.Equal(12, fields.Count(field => field.DefaultSelected));
        var selected = new[] { new RecruitmentRequestedDocument { FieldConfigurationId = fields[0].FieldConfigurationId, Required = true }, new RecruitmentRequestedDocument { FieldConfigurationId = fields[1].FieldConfigurationId, Required = false } };
        var first = await f.LinkAsync(selected);
        Assert.Equal(first, await f.LinkAsync(selected));
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => f.LinkAsync([
            new() { FieldConfigurationId = selected[0].FieldConfigurationId, Required = false }, selected[1]]));
        Assert.True((await f.Repository.GetPublicAsync(first))!.Documents[0].Required);
        var raw = await f.Db.QuerySingleAsync<(string TokenHash, string TokenCipherText, string RecipientHash)>("SELECT TokenHash,TokenCipherText,RecipientHash FROM recruitment_document_collection_requests");
        Assert.DoesNotContain(first, raw.TokenHash + raw.TokenCipherText + raw.RecipientHash);
        Assert.DoesNotContain("recipient@example.com", raw.RecipientHash);
        var second = await f.LinkAsync(selected, "corrected@example.com");
        Assert.NotEqual(first, second);
        Assert.Null(await f.Repository.GetPublicAsync(first));
        var open = await f.Repository.GetPublicAsync(second);
        Assert.Equal("Open", open!.Status); Assert.Equal(3, open.Documents.Count); Assert.Equal(0, open.Documents[1].MinimumFileCount);
        var publicJson = JsonSerializer.Serialize(open);
        Assert.DoesNotContain("ICMR", publicJson, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("recipient", publicJson, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("CandidateId", publicJson);
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => f.Repository.SubmitAsync(second, "other@example.com", new(), f.Files(selected[0].FieldConfigurationId), "", "", default));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments"));
        var submissions = await Task.WhenAll(
            f.Repository.SubmitAsync(second, "CORRECTED@example.com", new(), f.Files(selected[0].FieldConfigurationId), "", "", default),
            f.Repository.SubmitAsync(second, "corrected@example.com", new(), f.Files(selected[0].FieldConfigurationId), "", "", default));
        Assert.Single(submissions, r => r!.AlreadySubmitted);
        Assert.Single(submissions, r => !r!.AlreadySubmitted);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments WHERE entity_type='CANDIDATE' AND entity_id=1 AND is_current=TRUE"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_files"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM person_activity_events WHERE EventType='OFFER_DOCUMENTS_SUBMITTED'"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_audit_logs WHERE action='EXTERNAL_DOCUMENT_UPLOAD'"));
        await f.Db.ExecuteAsync("UPDATE recruitment_document_collection_requests SET ExpiresAtUtc=DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 DAY)");
        var completed = await f.Repository.GetPublicAsync(second);
        Assert.Equal("Completed", completed!.Status); Assert.Empty(completed.Documents);
        Assert.Equal(second, await f.LinkAsync(selected, "another@example.com"));
        Assert.True((await f.Repository.SubmitAsync(second, "", new(), new FormFileCollection(), "", "", default))!.AlreadySubmitted);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_requests"));
        var aadhaarFields = await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(f.Db, null, 55);
        Assert.Equal(900, Assert.Single(aadhaarFields, field => AttachmentRepository.JoiningDocumentKind(field) == "AADHAAR").AttachmentAttributeId);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_field_configurations WHERE form_code='DOCUMENT_REQUEST'"));
        await f.Repository.InitializeAsync();
        Assert.Equal(17, (await f.Repository.GetCatalogAsync(55, f.User)).Count);
        await f.Db.ExecuteAsync("UPDATE attachment_attributes SET is_active=FALSE WHERE attribute_code='PAN_CARD' AND client_id=0");
        await f.Repository.InitializeAsync();
        Assert.Equal(16, (await f.Repository.GetCatalogAsync(55, f.User)).Count);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT is_active FROM attachment_attributes WHERE attribute_code='PAN_CARD' AND client_id=0"));
    }

    [IsolatedFact]
    public async Task Existing_published_joining_fields_are_shared_with_their_ids_limits_bindings_and_files_preserved()
    {
        await using var f = await Fixture.CreateAsync(seedLegacyJoiningDocuments: true);
        var sourceFields = new long[] { 8701, 8702, 8703 };
        foreach (var client in new[] { 20, 55, 70 })
        {
            var user = new AuthUser { Id = 1, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [client], Permissions = ["recruitment.offer.manage"] };
            var catalog = await f.Repository.GetCatalogAsync(client, user);
            Assert.All(sourceFields, id => Assert.Single(catalog, field => field.FieldConfigurationId == id));
            var configured = await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(f.Db, null, client);
            Assert.Equal(2097152, Assert.Single(configured, field => field.Id == 8701).MaximumFileSizeBytes);
            Assert.Equal(3, Assert.Single(configured, field => field.Id == 8702).MaximumFileCount);
            Assert.Equal("EMPLOYEE_CREATE_EDIT", Assert.Single(configured, field => field.AttachmentAttributeId == 900).FormCode);
        }
        Assert.Equal(sourceFields, (await f.Db.QueryAsync<long>("SELECT AttachmentFieldConfigurationId FROM form_fields ORDER BY Id")).ToArray());
        Assert.Equal(3, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_field_configurations WHERE id IN @Ids AND client_id=0", new { Ids = sourceFields }));
        Assert.Equal(3, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_attributes WHERE id IN(901,902,903) AND client_id=0"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_field_configurations WHERE form_code='DOCUMENT_REQUEST'"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_attributes WHERE attribute_code IN('UIDAI_JOIN_PAN','PAN_CARD')"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_attributes WHERE attribute_code IN('UIDAI_JOIN_ACADEMIC','EDUCATIONAL_CERTIFICATES')"));
        var stored = await f.Db.QuerySingleAsync<(int ClientId, long AttributeId, long ConfigurationId, string StorageKey)>("SELECT client_id ClientId,attachment_attribute_id AttributeId,field_configuration_id ConfigurationId,storage_key StorageKey FROM entity_attachments");
        Assert.Equal((20, 901L, 8701L, "unchanged/private-proof.pdf"), stored);
        var count = await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_field_configurations");
        await f.Repository.InitializeAsync();
        Assert.Equal(count, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_field_configurations"));
        await f.Db.ExecuteAsync("UPDATE attachment_field_configurations SET is_active=FALSE WHERE id=8701");
        await f.Repository.InitializeAsync();
        Assert.DoesNotContain(await f.Repository.GetCatalogAsync(55, f.User), field => field.FieldConfigurationId == 8701);
        Assert.DoesNotContain(await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(f.Db, null, 55), field => AttachmentRepository.JoiningDocumentKind(field) == "PAN");
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT is_active FROM attachment_field_configurations WHERE id=8701"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_field_configurations WHERE attachment_attribute_id=901"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_attributes WHERE attribute_code IN('UIDAI_JOIN_PAN','PAN_CARD')"));
    }

    [IsolatedFact]
    public async Task External_collection_uses_existing_employee_attachment_configuration_and_keeps_ordinary_candidate_files_visible_once()
    {
        await using var f = await Fixture.CreateAsync(seedLegacyJoiningDocuments: true);
        await f.Db.ExecuteAsync(@"
INSERT INTO recruitment_open_positions (Id,ClientId,BranchId) VALUES(20,55,9);
INSERT INTO recruitment_candidate_applications (Id,CandidateId,ClientId,PositionId) VALUES(10,1,55,20);
INSERT INTO worklocations VALUES(9,55,'Posting one',TRUE);
UPDATE attachment_attributes SET requires_document_number=TRUE WHERE id=900;
INSERT INTO entity_attachments(public_id,client_id,attachment_attribute_id,field_configuration_id,storage_server_id,entity_type,entity_id,original_file_name,stored_file_name,storage_key,file_extension,detected_mime_type,file_size_bytes,sha256_hash,uploaded_by_user_id)
SELECT '00000000-0000-0000-0000-000000000002',55,901,8701,id,'CANDIDATE',1,'legacy-pan.pdf','legacy-pan.pdf','unchanged/legacy-pan.pdf','pdf','application/pdf',10,REPEAT('b',64),1 FROM attachment_storage_servers WHERE server_code='API_LOCAL';");
        var viewer = new AuthUser { Id = 20, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [55], Permissions = ["attachment.recruitment.view"] };
        var legacy = Assert.Single(await f.Attachments.GetAttachmentsAsync("CANDIDATE", 1, viewer));
        Assert.Equal(8701, legacy.FieldConfigurationId);
        var token = await f.LinkAsync([new() { FieldConfigurationId = 8700, Required = true, DocumentNumberMode = "Optional" }], applicationId: 10);
        var optional = Assert.Single((await f.Repository.GetPublicAsync(token))!.Documents, document => document.Id == "8700");
        Assert.True(optional.CollectsDocumentNumber);
        Assert.False(optional.RequiresDocumentNumber);
        await f.Repository.SubmitAsync(token, "recipient@example.com", new(), f.Files(8700), "", "", default);
        var files = (await f.Attachments.GetAttachmentsAsync("CANDIDATE", 1, viewer)).ToList();
        Assert.Equal(2, files.Count);
        Assert.Equal(2, files.Select(file => file.PublicId).Distinct().Count());
        Assert.Single(files, file => file.PublicId == legacy.PublicId);
        var collected = Assert.Single(files, file => file.FieldConfigurationId == 8700);
        Assert.Equal(900, collected.AttachmentAttributeId);
        Assert.Equal(55, collected.ClientId);
        Assert.NotNull((await f.Attachments.GetForContentAsync(legacy.PublicId, viewer, "PREVIEW", "", "")).Attachment);
        Assert.NotNull((await f.Attachments.GetForContentAsync(collected.PublicId, viewer, "PREVIEW", "", "")).Attachment);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_field_configurations WHERE form_code='DOCUMENT_REQUEST'"));
    }

    [IsolatedFact]
    public async Task Existing_custom_joining_configuration_also_works_through_the_normal_private_attachment_upload()
    {
        await using var f = await Fixture.CreateAsync(seedLegacyJoiningDocuments: true);
        var editor = new AuthUser { Id = 30, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [55], Permissions = ["attachment.recruitment.upload"] };
        var upload = await f.Attachments.UploadAsync(new AttachmentUploadMetadata { EntityType = "CANDIDATE", EntityId = 1, FieldConfigurationId = 8701 }, f.File(8701), editor, "", "", default);
        Assert.Null(upload.Error);
        Assert.NotNull(upload.Attachment);
        Assert.Equal(8701, upload.Attachment!.FieldConfigurationId);
        Assert.Equal(901, upload.Attachment.AttachmentAttributeId);
        Assert.Equal(55, upload.Attachment.ClientId);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_field_configurations WHERE id=8701 AND form_code='UIDAI_JOINING_DOCUMENTS'"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_field_configurations WHERE form_code='DOCUMENT_REQUEST'"));
    }

    [IsolatedFact]
    public async Task Resending_an_open_request_keeps_its_exact_existing_configuration_after_a_new_client_override_becomes_preferred()
    {
        await using var f = await Fixture.CreateAsync(seedLegacyJoiningDocuments: true);
        var token = await f.LinkAsync([new() { FieldConfigurationId = 8701, Required = true }]);
        await f.Db.ExecuteAsync(@"
INSERT INTO attachment_field_configurations(id,client_id,attachment_attribute_id,module_code,form_code,field_key,field_label,allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes)
VALUES(8801,55,901,'RECRUITMENT','UIDAI_JOINING_DOCUMENTS','UIDAI_JOIN_PAN','PAN Card','[""pdf""]','[""application/pdf""]',2097152);
INSERT INTO form_definitions VALUES(11,55,'RECRUITMENT','LOCAL_JOINING_DOCUMENTS','Local placement','DOCUMENT_REQUEST','Active',14);
INSERT INTO form_versions VALUES(14,11,'Published');
INSERT INTO form_fields VALUES(99,14,1,8801,TRUE,'PAN');");
        Assert.Contains(await f.Repository.GetCatalogAsync(55, f.User), field => field.FieldConfigurationId == 8801);
        Assert.DoesNotContain(await f.Repository.GetCatalogAsync(55, f.User), field => field.FieldConfigurationId == 8701);
        string resent;
        await using (var tx = await f.Db.BeginTransactionAsync())
        {
            resent = await f.Repository.EnsureLinkAsync(f.Db, tx, 55, 1, "recipient@example.com", 1);
            await tx.CommitAsync();
        }
        Assert.Equal(token, resent);
        var resentDocuments = (await f.Repository.GetPublicAsync(token))!.Documents;
        Assert.Contains(resentDocuments, document => document.Id == "8701");
        Assert.Equal(2, resentDocuments.Count);
        var metadata = new PublicRecruitmentDocumentMetadata { Documents = [new() { Id = "8701", DocumentNumber = "PAN-FIXTURE" }] };
        await f.Repository.SubmitAsync(token, "recipient@example.com", metadata, f.Files(8701), "", "", default);
        Assert.Equal(8701, await f.Db.ExecuteScalarAsync<long>("SELECT field_configuration_id FROM entity_attachments WHERE entity_type='CANDIDATE' AND entity_id=1"));
    }

    [IsolatedFact]
    public async Task Storage_failure_rolls_back_all_attachment_rows_and_deletes_already_staged_bytes()
    {
        await using var f = await Fixture.CreateAsync();
        var catalog = await f.Repository.GetCatalogAsync(55, f.User);
        var selected = catalog.Take(2).Select(d => new RecruitmentRequestedDocument { FieldConfigurationId = d.FieldConfigurationId, Required = true }).ToArray();
        var token = await f.LinkAsync(selected);
        var files = f.Files(selected[0].FieldConfigurationId);
        files.Add(new FailingWriteFile("files-" + selected[1].FieldConfigurationId));
        var masterAuditCount = await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_audit_logs");
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => f.Repository.SubmitAsync(token, "recipient@example.com", new(), files, "", "", default));
        Assert.Equal("Open", (await f.Repository.GetPublicAsync(token))!.Status);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments"));
        Assert.Equal(masterAuditCount, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_audit_logs"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_audit_logs WHERE action='EXTERNAL_DOCUMENT_UPLOAD'"));
        Assert.Empty(Directory.GetFiles(f.UploadRoot, "*", SearchOption.AllDirectories));
        // A corrected retry succeeds after the failed submission; no partial state consumed the link.
        var retry = f.Files(selected[0].FieldConfigurationId); retry.Add(f.File(selected[1].FieldConfigurationId));
        Assert.False((await f.Repository.SubmitAsync(token, "recipient@example.com", new(), retry, "", "", default))!.AlreadySubmitted);
        Assert.Equal(2, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments"));
    }

    [IsolatedFact]
    public async Task Cross_client_candidate_documents_are_visible_only_in_the_collecting_client_and_location()
    {
        await using var f = await Fixture.CreateAsync();
        await f.Db.ExecuteAsync(@"
UPDATE recruitment_candidates SET ClientId=0,EmployeeId=222 WHERE Id=1;
INSERT INTO clients VALUES(70,'Second client','SECOND');
INSERT INTO recruitment_open_positions (Id,ClientId,BranchId) VALUES(20,55,9),(21,70,10);
INSERT INTO recruitment_candidate_applications (Id,CandidateId,ClientId,PositionId) VALUES(10,1,55,20),(11,1,70,21);
INSERT INTO worklocations VALUES(9,55,'Posting one',TRUE),(10,70,'Posting two',TRUE);");
        var field = await f.ResumeFieldAsync();
        var selected = new[] { new RecruitmentRequestedDocument { FieldConfigurationId = field, Required = true } };
        var first = await f.LinkAsync(selected, applicationId: 10);
        await f.Repository.SubmitAsync(first, "recipient@example.com", new(), f.Files(field), "", "", default);
        string second;
        await using (var tx = await f.Db.BeginTransactionAsync())
        {
            second = await f.Repository.EnsureLinkAsync(f.Db, tx, 70, 1, "second@example.com", 1, applicationId: 11, documentRequests: selected);
            await tx.CommitAsync();
        }
        await f.Repository.SubmitAsync(second, "second@example.com", new(), f.Files(field), "", "", default);
        static AuthUser Viewer(int client, string scope = "Client", params int[] locations) => new()
        { Id = 20, IsActive = true, EmployeeId = 222, ClientAccessMode = "Selected", AssignedClientIds = [client], RecruitmentScopeMode = scope,
            RecruitmentLocationIds = [.. locations], Permissions = ["attachment.recruitment.view"] };
        var firstDocs = await f.Attachments.GetAttachmentsAsync("CANDIDATE", 1, Viewer(55));
        var firstDoc = Assert.Single(firstDocs); Assert.Equal(55, firstDoc.ClientId);
        var secondDoc = Assert.Single(await f.Attachments.GetAttachmentsAsync("CANDIDATE", 1, Viewer(70))); Assert.Equal(70, secondDoc.ClientId);
        Assert.NotNull((await f.Attachments.GetForContentAsync(firstDoc.PublicId, Viewer(55), "PREVIEW", "", "")).Attachment);
        Assert.Null((await f.Attachments.GetForContentAsync(firstDoc.PublicId, Viewer(70), "PREVIEW", "", "")).Attachment);
        Assert.Null((await f.Attachments.GetForContentAsync(secondDoc.PublicId, Viewer(55), "PREVIEW", "", "")).Attachment);
        Assert.Empty(await f.Attachments.GetAttachmentsAsync("CANDIDATE", 1, Viewer(55, "SelectedLocations", 99)));
        Assert.Null((await f.Attachments.GetForContentAsync(firstDoc.PublicId, Viewer(55, "SelectedLocations", 99), "PREVIEW", "", "")).Attachment);
        Assert.Single(await f.Attachments.GetAttachmentsAsync("CANDIDATE", 1, Viewer(55, "SelectedLocations", 9)));
        Assert.Null((await f.Attachments.GetForContentAsync(firstDoc.PublicId, new AuthUser { Id = 0, IsActive = true }, "PREVIEW", "", "")).Attachment);
        Assert.Equal(2, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_resumes WHERE CandidateId=1"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_resumes WHERE CandidateId=1 AND IsPrimary=TRUE"));
    }

    [IsolatedFact]
    public async Task New_offer_document_links_require_resume_by_default()
    {
        await using var f = await Fixture.CreateAsync();
        var resumeId = await f.ResumeFieldAsync();
        var catalog = await f.Repository.GetCatalogAsync(55, f.User);
        Assert.True(Assert.Single(catalog, field => field.FieldConfigurationId == resumeId).DefaultRequired);
        var token = await f.LinkAsync();
        var open = (await f.Repository.GetPublicAsync(token))!;
        Assert.True(Assert.Single(open.Documents, document => document.Id == resumeId.ToString()).Required);
    }

    [IsolatedFact]
    public async Task Quick_preview_uses_the_issued_form_upload_rules_without_creating_a_request()
    {
        await using var f = await Fixture.CreateAsync();
        var catalog = await f.Repository.GetCatalogAsync(55, f.User);
        var uan = Assert.Single(catalog, field => field.Label == "UAN proof");
        Assert.False(uan.DefaultSelected);
        RecruitmentRequestedDocument[] selected = [new() { FieldConfigurationId = uan.FieldConfigurationId, Required = true }];

        var preview = await RecruitmentDocumentCollectionRepository.PreviewQuickRequestAsync(f.Db, 55, 1,
            "Synthetic Recipient", "recipient@example.com", "Data Entry Operator", selected);

        Assert.Equal("recipient@example.com", preview.CandidateEmail);
        Assert.True(preview.CollectDateOfBirth);
        var uanField = Assert.Single(preview.Documents, document => document.Id == uan.FieldConfigurationId.ToString());
        Assert.True(uanField.CollectsDocumentNumber);
        Assert.False(uanField.RequiresDocumentNumber);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_requests"));
        var token = await f.LinkAsync(selected);
        var issued = await f.Repository.GetPublicAsync(token);
        Assert.Equal(JsonSerializer.Serialize(issued!.Documents), JsonSerializer.Serialize(preview.Documents));
    }

    [IsolatedFact]
    public async Task Combined_offer_acceptance_rolls_back_with_invalid_files_and_saves_once_with_valid_documents()
    {
        await using var f = await Fixture.CreateAsync();
        var actionToken = new string('a', 43);
        await f.SeedOfferActionAsync(actionToken);
        var field = (await f.Repository.GetCatalogAsync(55, f.User))[0].FieldConfigurationId;
        string documentToken;
        await using (var tx = await f.Db.BeginTransactionAsync())
        {
            documentToken = await f.Repository.EnsureLinkAsync(f.Db, tx, 55, 1, "recipient@example.com", 1, offerId: 31, applicationId: 10,
                documentRequests: [new() { FieldConfigurationId = field }]);
            await tx.CommitAsync();
        }
        var link = f.Repository.CombineOfferLink(documentToken, actionToken, 31);
        var invalid = f.Repository.CombineOfferLink(documentToken, actionToken, 32);
        Assert.Equal("Unavailable", (await f.Repository.GetPublicAsync(invalid, f.CandidateActions))!.Status);
        var context = (await f.Repository.GetPublicAsync(link, f.CandidateActions))!;
        Assert.Equal("Pending Candidate", context.OfferReview?.Offer?.Status);
        Assert.Null((await f.Repository.GetPublicAsync(documentToken))!.OfferReview);
        var accept = new PublicRecruitmentDocumentMetadata { AcceptOffer = true };
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => f.Repository.SubmitAsync(link, "recipient@example.com",
            accept, new FormFileCollection(), "", "", default, f.CandidateActions));
        Assert.Equal("Pending Candidate", await f.Db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_offers WHERE Id=31"));
        Assert.Equal("Open", await f.Db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_candidate_action_sessions"));
        var result = await f.Repository.SubmitAsync(link, "recipient@example.com", accept, f.Files(field), "", "", default, f.CandidateActions);
        Assert.True(result!.OfferAccepted);
        Assert.Equal("Accepted", await f.Db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_offers WHERE Id=31"));
        Assert.Equal("Completed", await f.Db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_document_collection_requests"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_action_decisions"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments"));
        var card = new RecruitmentJoiningCandidate
        {
            SourceType = "Offer", ClientId = 55, CandidateId = 1, OfferId = 31, ApplicationId = 10, AcceptanceRecorded = true
        };
        await f.Documents.ApplyJoiningProgressAsync(55, [card]);
        Assert.NotNull(card.DocumentsSubmittedAtUtc);
        Assert.NotNull(result.AcceptedAtUtc);
        Assert.Equal(result.AcceptedAtUtc, card.AcceptedAtUtc);
    }

    [IsolatedFact]
    public async Task Superadmin_upload_uses_the_sent_offer_and_audits_the_actor_without_answering_for_the_candidate()
    {
        await using var f = await Fixture.CreateAsync();
        await f.SeedOfferActionAsync(new string('a', 43));
        var field = (await f.Repository.GetCatalogAsync(55, f.User))[0].FieldConfigurationId;
        const string email = "recipient@example.com";
        await using (var tx = await f.Db.BeginTransactionAsync())
        {
            await f.Repository.EnsureLinkAsync(f.Db, tx, 55, 1, email, 1, offerId: 31, applicationId: 10,
                documentRequests: [new() { FieldConfigurationId = field }], requiresLegacyToken: false);
            await tx.CommitAsync();
        }

        // A sent receipt with a legacy URL whose original key is unavailable. No mail is sent.
        var hash = await f.Db.ExecuteScalarAsync<string>("""
            ALTER TABLE recruitment_candidates ADD ProfileStatus VARCHAR(30) DEFAULT 'Active';
            ALTER TABLE recruitment_candidate_applications ADD SourceReferenceId BIGINT;
            CREATE TABLE recruitment_application_stage_history(Id BIGINT PRIMARY KEY,ApplicationId BIGINT,Reason VARCHAR(100),MetadataJson JSON);
            CREATE TABLE recruitment_document_roster(ClientId INT,CandidateId BIGINT,EmployeeId INT);
            CREATE TABLE workflowhistory(Id BIGINT PRIMARY KEY,InstanceId BIGINT,Action VARCHAR(80),Comment TEXT);
            CREATE TABLE notification_queue(Id BIGINT PRIMARY KEY,ClientId INT,ResourceType VARCHAR(80),ResourceId VARCHAR(80),
                EventCode VARCHAR(80),Status VARCHAR(40),SentAt DATETIME,ToJson JSON,BodyHtml TEXT);
            CREATE TABLE notification_queue_attachments(QueueId BIGINT,EntityAttachmentId BIGINT);
            UPDATE recruitment_offers SET OfferLetterAttachmentPublicId='00000000-0000-0000-0000-000000000031' WHERE Id=31;
            INSERT INTO entity_attachments(public_id,client_id,attachment_attribute_id,field_configuration_id,storage_server_id,
                entity_type,entity_id,original_file_name,stored_file_name,storage_key,file_extension,detected_mime_type,
                file_size_bytes,sha256_hash,uploaded_by_user_id)
            SELECT o.OfferLetterAttachmentPublicId,55,a.id,f.id,s.id,'CANDIDATE',1,'offer.pdf','offer.pdf','fixture/offer.pdf',
                'pdf','application/pdf',10,REPEAT('a',64),1
            FROM attachment_attributes a JOIN attachment_field_configurations f ON f.attachment_attribute_id=a.id
            JOIN attachment_storage_servers s ON s.server_code='API_LOCAL' JOIN recruitment_offers o ON o.Id=31
            WHERE a.attribute_code='OFFER_LETTER' LIMIT 1;
            INSERT INTO notification_queue VALUES(81,55,'RecruitmentOffer','31','RECRUITMENT_OFFER_MILESTONE','Sent',UTC_TIMESTAMP(),
                JSON_ARRAY(@Email),CONCAT('<a href="https://example.invalid/candidate-documents/',@Link,'">Review</a>'));
            INSERT INTO notification_queue_attachments SELECT 81,id FROM entity_attachments;
            SELECT SHA2(@Link,256);
            """, new { Email = email, Link = "offer-" + new string('x', 64) });

        var actor = new AuthUser { Id = 76, IsActive = true, Roles = ["super_admin"] };
        Assert.NotNull(hash);
        Assert.Null(await f.Repository.ResolveAdminJoiningAsync(f.User, hash, "", null, true, default));
        var result = await f.Repository.ResolveAdminJoiningAsync(actor, hash, "", null, true, default);
        Assert.NotNull(result?.Request);
        Assert.Equal(email, result.Request.CandidateEmail);
        Assert.Equal("OFFER-FIXTURE", result.Request.OfferReview?.Offer?.OfferNumber);
        var scope = result.Scope;
        Assert.NotNull(scope);
        Task<RecruitmentDocumentCollectionResult?> Submit(PublicRecruitmentDocumentMetadata metadata) =>
            f.Repository.SubmitByHashAsync(scope.DocumentHash, scope.OfferId, scope.ActionHash, scope.Email, metadata,
                f.Files(field), "", "", default, candidateActions: null, admin: scope);
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Submit(new() { AcceptOffer = true }));
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Submit(new() { OfferValues = [new() { FieldId = 1 }] }));
        await f.Db.ExecuteAsync("UPDATE recruitment_application_pipeline_instances SET CurrentStageInstanceId=42 WHERE ApplicationId=10");
        Assert.Null(await Submit(new()));
        await f.Db.ExecuteAsync("UPDATE recruitment_application_pipeline_instances SET CurrentStageInstanceId=40 WHERE ApplicationId=10");

        var saved = await Submit(new() { DateOfBirth = "1990-01-01" });
        Assert.NotNull(saved);
        Assert.Equal("Completed", saved.Status);
        Assert.False(saved.OfferAccepted);
        Assert.Equal(actor.Id, await f.Db.ExecuteScalarAsync<int>("SELECT uploaded_by_user_id FROM entity_attachments WHERE entity_id=1 AND field_configuration_id=@Field", new { Field = field }));
        Assert.Equal(actor.Id, await f.Db.ExecuteScalarAsync<int>("SELECT actor_user_id FROM attachment_audit_logs WHERE action='ADMIN_DOCUMENT_UPLOAD'"));
        Assert.Equal(actor.Id, await f.Db.ExecuteScalarAsync<int>("SELECT ActorUserId FROM person_activity_events WHERE EventType='OFFER_DOCUMENTS_SUBMITTED'"));
        Assert.Equal(actor.Id, await f.Db.ExecuteScalarAsync<int>("SELECT ChangedByUserId FROM recruitment_audit WHERE EntityId=@RequestId AND Action='Superadmin submitted documents'", new { scope.RequestId }));
        Assert.Equal("1990-01-01", (await RecruitmentDocumentCollectionRepository.ReadQuickDocumentReviewsAsync(f.Db, 55, [1]))[1].DateOfBirth);
        var reopened = await f.Repository.ResolveAdminJoiningAsync(actor, "", RecruitmentDocumentCollectionRepository.EmailHash(email), 31, true, default);
        Assert.Equal("Completed", reopened?.Request?.Status);
        Assert.Equal(scope.RequestId, reopened?.Scope?.RequestId);
        await f.Repository.SaveNumberSettingsAsync(55, [new() { FieldConfigurationId = field, DocumentNumberMode = "Required", DocumentInputType = "Date" }], f.User);
        Task<RecruitmentDocumentCollectionResult?> FillDate(string value, string? previous = null) =>
            f.Repository.SubmitByHashAsync(scope.DocumentHash, scope.OfferId, scope.ActionHash, scope.Email,
                new() { Documents = [new() { Id = field.ToString(), DocumentNumber = value, PreviousDocumentNumber = previous }] }, new FormFileCollection(), "", "", default, null, admin: scope);
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => FillDate(""));
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => FillDate("2025-02-29"));
        Assert.False((await FillDate("2024-02-29"))!.OfferAccepted);
        Assert.Equal(actor.Id, await f.Db.ExecuteScalarAsync<int>("SELECT ChangedByUserId FROM recruitment_audit WHERE EntityId=@RequestId AND Action='Superadmin completed document details'", new { scope.RequestId }));
        Assert.Equal("1990-01-01", (await RecruitmentDocumentCollectionRepository.ReadQuickDocumentReviewsAsync(f.Db, 55, [1]))[1].DateOfBirth);
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => FillDate("2025-02-28"));
        // Simulate a reference entered as Text on the same previously uploaded file.
        await f.Db.ExecuteAsync("UPDATE entity_attachments SET document_number='LEGACY-REF' WHERE entity_id=1 AND field_configuration_id=@Field", new { Field = field });
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => FillDate("2025-02-29", "LEGACY-REF"));
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => FillDate("2024-03-01", "stale"));
        Assert.False((await FillDate("2024-03-01", "LEGACY-REF"))!.OfferAccepted);
        Assert.Equal("2024-03-01", await f.Db.ExecuteScalarAsync<string>("SELECT document_number FROM entity_attachments WHERE entity_id=1 AND field_configuration_id=@Field", new { Field = field }));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_files"));
        Assert.Equal("Pending Candidate", await f.Db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_offers WHERE Id=31"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_action_sessions WHERE Status='Open' AND UseCount=0 AND LastUsedAtUtc IS NULL"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_action_decisions"));
        var unverified = await f.Repository.GetPublicByHashAsync(scope.DocumentHash, scope.OfferId, scope.ActionHash, f.CandidateActions, "");
        Assert.Equal("SignInRequired", unverified?.Status);
        Assert.Empty(unverified!.Documents);
        var verified = await f.Repository.GetPublicByHashAsync(scope.DocumentHash, scope.OfferId, scope.ActionHash, f.CandidateActions, "", verifiedJoining: true);
        Assert.Equal("Open", verified?.OfferReview?.Status);
        Assert.Single(Assert.Single(verified!.Documents).SubmittedFiles);
        var response = await f.Repository.SubmitByHashAsync(scope.DocumentHash, scope.OfferId, scope.ActionHash, email,
            new() { AcceptOffer = true }, new FormFileCollection(), "", "", default, f.CandidateActions);
        Assert.True(response?.OfferAccepted);
        Assert.NotNull(response!.AcceptedAtUtc);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_files"));
    }

    [IsolatedFact]
    public async Task Client_number_rule_applies_to_new_and_open_forms_without_changing_another_client_or_upload_rules()
    {
        await using var f = await Fixture.CreateAsync();
        var pan = Assert.Single(await f.Repository.GetCatalogAsync(55, f.User), d => d.DocumentNumberLabel == "PAN number");
        var id = pan.FieldConfigurationId;
        RecruitmentRequestedDocument[] Mode(string mode) => [new() { FieldConfigurationId = id, DocumentNumberMode = mode }];
        var link = await f.LinkAsync(Mode("Optional"));
        async Task<PublicRecruitmentRequestedDocument> Read() =>
            Assert.Single((await f.Repository.GetPublicAsync(link))!.Documents, doc => doc.Id == id.ToString());
        Assert.False((await Read()).RequiresDocumentNumber);
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => f.Repository.SaveNumberSettingsAsync(70, Mode("Required"), f.User));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => f.Repository.SaveNumberSettingsAsync(55, Mode("Required"),
            new AuthUser { Id = 8, IsActive = true, ClientId = 55, Permissions = ["recruitment.candidate.manage"] }));
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => f.Repository.SaveNumberSettingsAsync(55, Mode("Unknown"), f.User));
        await f.Repository.SaveNumberSettingsAsync(55, Mode("Required"), f.User);
        Assert.True((await Read()).RequiresDocumentNumber);
        var current = Assert.Single(await f.Repository.GetCatalogAsync(55, f.User), d => d.FieldConfigurationId == id);
        Assert.Equal("Required", current.DefaultDocumentNumberMode);
        Assert.True(current.ClientNumberRule);
        Assert.Equal(pan.DefaultRequired, current.DefaultRequired);
        var preview = await RecruitmentDocumentCollectionRepository.PreviewQuickRequestAsync(f.Db, 55, 99, "Test", "test@example.invalid", "Role", Mode("Optional"));
        Assert.True(Assert.Single(preview.Documents, doc => doc.Id == id.ToString()).RequiresDocumentNumber);
        Assert.True(Assert.Single(await f.Attachments.GetConfigurationsAsync(55), field => field.Id == id).RequiresDocumentNumber);
        Assert.False(Assert.Single(await f.Attachments.GetConfigurationsAsync(70), field => field.Id == id).RequiresDocumentNumber);
        await f.Db.ExecuteAsync("CREATE TABLE employees(Id INT PRIMARY KEY, ClientId INT); INSERT INTO employees VALUES(98,55)");
        var profile = await f.Attachments.GetEmployeeProfileDocumentsAsync(new AuthUser
            { Id = 8, IsActive = true, EmployeeId = 98, ClientId = 55, Permissions = ["ess.self"] });
        Assert.True(Assert.Single(profile!.Configurations, c => c.Id == id).RequiresDocumentNumber);
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => f.Repository.SubmitAsync(link, "recipient@example.com",
            new() { Documents = [new() { Id = id.ToString() }] }, f.Files(id), "", "", default));
        Assert.Equal("Open", await f.Db.ExecuteScalarAsync<string>("SELECT Status FROM recruitment_document_collection_requests"));
        await f.Repository.SaveNumberSettingsAsync(55, Mode("Hidden"), f.User);
        Assert.False((await Read()).CollectsDocumentNumber);
        await f.Repository.SaveNumberSettingsAsync(55, Mode("Optional"), f.User);
        Assert.True((await Read()).CollectsDocumentNumber);
        Assert.False((await Read()).RequiresDocumentNumber);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM modulesettings"));
        Assert.Equal(3, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_audit WHERE Action='Updated document number settings'"));
    }

    [IsolatedFact]
    public async Task Upload_choices_and_typed_values_are_client_scoped_and_checked_on_existing_links()
    {
        await using var f = await Fixture.CreateAsync();
        var catalog = await f.Repository.GetCatalogAsync(55, f.User);
        var pan = catalog.Single(d => d.DocumentNumberLabel == "PAN number").FieldConfigurationId;
        var id = catalog.Single(d => d.DocumentNumberLabel == "Aadhaar number").FieldConfigurationId;
        var link = await f.LinkAsync([new() { FieldConfigurationId = pan }]);
        await f.Db.ExecuteAsync(@"INSERT INTO modulesettings(client_id,ModuleCode,IsEnabled,SettingsJson)
            VALUES(55,'recruitment.document-numbers:client:55',1,JSON_OBJECT('ClientId',55,'Modes',JSON_OBJECT()))");
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => f.Repository.SaveNumberSettingsAsync(55,
            [new() { FieldConfigurationId = id, DocumentInputType = "Unknown" }], f.User));
        await f.Repository.SaveNumberSettingsAsync(55, [
            new() { FieldConfigurationId = pan, FileMode = "Optional" },
            new() { FieldConfigurationId = id, FileMode = "Required", DocumentInputType = "Number", DocumentNumberMode = "Optional" }
        ], f.User);
        var docs = (await f.Repository.GetPublicAsync(link))!.Documents;
        Assert.False(docs.Single(d => d.Id == pan.ToString()).Required);
        var proof = docs.Single(d => d.Id == id.ToString());
        Assert.Equal("Number", proof.DocumentInputType);
        Assert.True(proof.Required);
        Assert.False(proof.RequiresDocumentNumber);
        var other = (await f.Attachments.GetConfigurationsAsync(70)).Single(d => d.Id == id);
        Assert.Equal("Text", other.DocumentInputType);
        Assert.Null(other.ClientFileMode);
        var birth = catalog.Single(d => d.Label == "Date of birth proof").FieldConfigurationId;
        await f.Repository.SaveNumberSettingsAsync(55, [new() { FieldConfigurationId = birth, DocumentInputType = "Date" }], f.User);
        var employeeField = (await f.Attachments.GetConfigurationsAsync(55)).Single(d => d.Id == birth);
        Assert.Equal("Date", employeeField.DocumentInputType);
        Assert.Equal("Optional", employeeField.ClientDocumentNumberMode);
        Assert.False(employeeField.RequiresDocumentNumber);
        await f.Repository.SaveNumberSettingsAsync(55, [new() { FieldConfigurationId = pan, FileMode = "Hidden" }], f.User);
        Assert.DoesNotContain((await f.Repository.GetPublicAsync(link))!.Documents, d => d.Id == pan.ToString());
        Task<RecruitmentDocumentCollectionResult?> Upload(string value) => f.Repository.SubmitAsync(link, "recipient@example.com",
            new() { Documents = [new() { Id = id.ToString(), DocumentNumber = value }] }, f.Files(id), "", "", default);
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Upload("1e6"));
        Assert.Equal("Completed", (await Upload("001234"))!.Status);
        Assert.Equal("001234", await f.Db.ExecuteScalarAsync<string>("SELECT document_number FROM entity_attachments"));
    }

    [IsolatedFact]
    public Task Plain_roster_link_reuses_saved_documents_and_records_acceptance_once() => CheckRosterAcceptanceAsync(false);

    [IsolatedFact]
    public Task Plain_roster_link_accepts_documents_and_the_offer_atomically() => CheckRosterAcceptanceAsync(true);

    [IsolatedFact]
    public Task Submitted_roster_adds_only_the_newly_required_upload_and_checks_the_date() => CheckRosterAcceptanceAsync(false, true);

    [IsolatedFact]
    public Task Superadmin_can_add_missing_roster_files_and_dates_without_accepting_or_replacing_documents() =>
        CheckRosterAcceptanceAsync(false, true, staffSupplement: true);

    private static async Task CheckRosterAcceptanceAsync(bool firstVisit, bool additional = false, bool staffSupplement = false)
    {
        await using var f = await Fixture.CreateAsync();
        // The same candidate also has an unrelated pipeline offer. It must never be used for this link.
        await f.SeedOfferActionAsync(new string('a', 43));
        const string email = "recipient@example.com";
        const long rosterId = 51, releaseId = 103;
        var field = Assert.Single(await f.Repository.GetCatalogAsync(55, f.User), x => x.DocumentNumberLabel == "PAN number");
        var pdf = Encoding.ASCII.GetBytes("%PDF-1.4\nsynthetic roster offer\n%%EOF");
        await f.Db.ExecuteAsync("""
            ALTER TABLE recruitment_candidates ADD ProfileStatus VARCHAR(30) DEFAULT 'Active';
            CREATE TABLE recruitment_document_roster(Id BIGINT PRIMARY KEY,ClientId INT,CandidateId BIGINT,
                EmployeeId INT,WorkLocationId INT,OfferNumber VARCHAR(160),ValuesJson JSON);
            CREATE TABLE recruitment_document_roster_releases(Id BIGINT PRIMARY KEY,RosterId BIGINT,ClientId INT,
                OfferNumber VARCHAR(160),PdfHash CHAR(64),PdfBytes LONGBLOB,ReleasedAt DATETIME(6),RevisionKey CHAR(64));
            CREATE TABLE recruitment_document_roster_audit(Id BIGINT PRIMARY KEY AUTO_INCREMENT,ClientId INT,RosterId BIGINT,
                Action VARCHAR(40),NewValuesJson JSON,ActorUserId INT,CreatedAt DATETIME(6));
            CREATE TABLE recruitment_document_offer_render_inputs(ReleaseId BIGINT PRIMARY KEY,ClientId INT,ValuesJson JSON);
            CREATE TABLE recruitment_document_mail_deliveries(Id BIGINT PRIMARY KEY,ClientId INT,RosterId BIGINT,
                ReleaseId BIGINT,QueueId BIGINT,Recipient VARCHAR(254),PdfHash CHAR(64));
            CREATE TABLE notification_queue(Id BIGINT PRIMARY KEY,ClientId INT,ResourceType VARCHAR(80),ResourceId VARCHAR(80),
                EventCode VARCHAR(80),Status VARCHAR(40),SentAt DATETIME,ToJson JSON,BodyHtml TEXT);
            CREATE TABLE notification_queue_attachments(QueueId BIGINT,EntityAttachmentId BIGINT);
            INSERT INTO worklocations VALUES(9,55,'Test posting',TRUE);
            INSERT INTO recruitment_document_roster VALUES(@RosterId,55,1,NULL,9,'ROSTER-103',
                JSON_OBJECT('positionTitle','Roster role','annualCtc','400000','joiningDate','2026-10-27'));
            INSERT INTO recruitment_document_roster_releases VALUES(@ReleaseId,@RosterId,55,'ROSTER-103',SHA2(@Pdf,256),@Pdf,UTC_TIMESTAMP(6),REPEAT('a',64));
            INSERT INTO recruitment_document_offer_render_inputs SELECT @ReleaseId,55,ValuesJson FROM recruitment_document_roster WHERE Id=@RosterId;
            INSERT INTO recruitment_document_mail_deliveries VALUES(63,55,@RosterId,@ReleaseId,81,@Email,SHA2(@Pdf,256));
            """, new { RosterId = rosterId, ReleaseId = releaseId, Email = email, Pdf = pdf });
        string token;
        await using (var tx = await f.Db.BeginTransactionAsync())
        {
            token = await f.Repository.EnsureLinkAsync(f.Db, tx, 55, 1, email, 1, rosterId: rosterId,
                documentRequests: [new() { FieldConfigurationId = field.FieldConfigurationId }]);
            await tx.CommitAsync();
        }
        Assert.Equal(43, token.Length);
        var hash = await f.Db.QuerySingleAsync<string>("""
            UPDATE recruitment_document_collection_requests SET RequirementsJson=JSON_REMOVE(RequirementsJson,
                '$[0].documentNumberMode','$[0].documentNumberLabel') WHERE RosterId=@RosterId;
            INSERT INTO notification_queue VALUES(81,55,'RecruitmentRosterOffer','63',@EventCode,'Sent',UTC_TIMESTAMP(),
                JSON_ARRAY(@Email),CONCAT('<a href="https://example.invalid/candidate-documents/',@Token,'">Upload</a>'));
            SELECT SHA2(@Token,256);
            """, new { RosterId = rosterId, EventCode = NotificationRepository.RosterOfferEvent, Email = email, Token = token });

        var delivered = Assert.Single(await RecruitmentDocumentCollectionRepository.FindDeliveredOffersAsync(f.Db, email, hash));
        Assert.Equal(releaseId, delivered.OfferId);
        Assert.Equal(rosterId, delivered.RosterId);
        var anonymous = await f.Repository.GetPublicAsync(token);
        Assert.Equal("SignInRequired", anonymous?.Status);
        Assert.Null(anonymous?.OfferReview);
        Assert.Null(await f.Repository.SubmitAsync(token, email, new(), f.Files(field.FieldConfigurationId), "", "", default));
        var authorized = await f.Repository.ReadDeliveredJoiningOfferAsync(new(email, hash), releaseId, default);
        Assert.NotNull(authorized);
        if (firstVisit)
        {
            Task<RecruitmentDocumentCollectionResult?> Confirm(IFormFileCollection files) =>
                f.Repository.SubmitByHashAsync(hash, releaseId, "", email, new() { AcceptOffer = true },
                    files, "", "", default, f.CandidateActions, roster: authorized);
            await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Confirm(new FormFileCollection()));
            Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_roster_audit"));
            await f.Db.ExecuteAsync("INSERT INTO recruitment_document_roster_releases SELECT 104,RosterId,ClientId,OfferNumber,PdfHash,PdfBytes,UTC_TIMESTAMP(6)+INTERVAL 1 DAY,RevisionKey FROM recruitment_document_roster_releases WHERE Id=103");
            await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Confirm(f.Files(field.FieldConfigurationId)));
            await f.Db.ExecuteAsync("DELETE FROM recruitment_document_roster_releases WHERE Id=104");
            var combined = await Confirm(f.Files(field.FieldConfigurationId));
            Assert.True(combined?.OfferAccepted);
            Assert.NotNull(combined?.AcceptedAtUtc);
            Assert.Null(combined?.OfferResponse);
            var audit = await f.Db.QuerySingleAsync<string>("SELECT NewValuesJson FROM recruitment_document_roster_audit");
            Assert.True(RecruitmentDocumentRepository.IsRosterAcceptanceForRelease(audit, releaseId, delivered.PdfHash, delivered.RevisionKey));
            Assert.False(RecruitmentDocumentRepository.IsRosterAcceptanceForRelease(audit, releaseId + 1, delivered.PdfHash, delivered.RevisionKey));
            Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_files"));
            return;
        }
        var candidate = await f.Repository.ReadRosterFormAsync(authorized);
        Assert.Equal("Open", candidate?.OfferReview?.Status);
        Assert.Equal("/api/public/recruitment/joining/roster-pdf", candidate?.OfferReview?.Offer?.DocumentUrl);
        Assert.Equal(400000m, candidate?.OfferReview?.Offer?.OfferedCtc);
        Assert.Equal(new DateTime(2026,10,27), candidate?.OfferReview?.Offer?.ProposedJoiningDate);
        var download = await f.Letters.ReadDeliveredRosterAsync(55, rosterId, releaseId, delivered.PdfHash, new DefaultHttpContext());
        Assert.Equal(pdf, Assert.IsType<Microsoft.AspNetCore.Http.HttpResults.FileContentHttpResult>(download).FileContents.ToArray());
        Assert.Empty(await RecruitmentDocumentCollectionRepository.FindDeliveredOffersAsync(f.Db, "other@example.com", hash));
        Assert.Empty(await RecruitmentDocumentCollectionRepository.FindDeliveredOffersAsync(f.Db, email, new string('0', 64)));
        Assert.Empty(await RecruitmentDocumentCollectionRepository.FindDeliveredOffersAsync(f.Db, email, hash, 31));
        var actor = new AuthUser { Id = 76, IsActive = true, Roles = ["super_admin"] };
        Assert.Null(await f.Repository.ResolveAdminJoiningAsync(f.User, hash, "", null, true, default));
        var opened = await f.Repository.ResolveAdminJoiningAsync(actor, hash, "", null, true, default);
        Assert.NotNull(opened?.Request);
        Assert.Equal("ROSTER-103", opened.Request.OfferReview?.Offer?.OfferNumber);
        Assert.NotEqual("Open", opened.Request.OfferReview?.Status);
        var pan = Assert.Single(opened.Request.Documents, d => d.Id == field.FieldConfigurationId.ToString());
        Assert.True(pan.CollectsDocumentNumber);
        Assert.Equal("PAN number", pan.DocumentNumberLabel);
        var scope = opened.Scope;
        Assert.NotNull(scope);
        Task<RecruitmentDocumentCollectionResult?> Submit(bool accept = false) =>
            f.Repository.SubmitByHashAsync(scope.DocumentHash, scope.OfferId, scope.ActionHash, scope.Email,
                new() { AcceptOffer = accept, Documents = [new() { Id = pan.Id }] },
                f.Files(field.FieldConfigurationId), "", "", default, candidateActions: null, admin: scope);
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Submit(true));
        await f.Db.ExecuteAsync("UPDATE recruitment_document_mail_deliveries SET PdfHash=REPEAT('0',64) WHERE Id=63");
        Assert.Empty(await RecruitmentDocumentCollectionRepository.FindDeliveredOffersAsync(f.Db, email, hash));
        Assert.Null(await Submit());
        await f.Db.ExecuteAsync("UPDATE recruitment_document_mail_deliveries SET PdfHash=SHA2(@Pdf,256) WHERE Id=63", new { Pdf = pdf });
        await f.Db.ExecuteAsync("UPDATE recruitment_document_collection_requests SET RosterId=52");
        Assert.Empty(await RecruitmentDocumentCollectionRepository.FindDeliveredOffersAsync(f.Db, email, hash));
        Assert.Null(await Submit());
        await f.Db.ExecuteAsync("UPDATE recruitment_document_collection_requests SET RosterId=@RosterId", new { RosterId = rosterId });
        var saved = await Submit();
        Assert.NotNull(saved);
        Assert.Equal("Completed", saved.Status);
        Assert.False(saved.OfferAccepted);
        Assert.Empty(await f.Db.QuerySingleAsync<string>("SELECT document_number FROM entity_attachments WHERE entity_id=1"));
        Assert.Equal("SignInRequired", (await f.Repository.GetPublicAsync(token))?.Status);
        var reopened = await f.Repository.ReadDeliveredJoiningOfferAsync(new(email, hash), releaseId, default);
        Assert.NotNull(reopened);
        var receipt = await f.Repository.ReadRosterFormAsync(reopened);
        Assert.Equal("Completed", receipt?.Status);
        Assert.Equal("/api/public/recruitment/joining/roster-pdf", receipt?.OfferReview?.Offer?.DocumentUrl);
        Assert.Equal("Open", receipt?.OfferReview?.Status);
        var uploaded = Assert.Single(Assert.Single(receipt!.Documents).SubmittedFiles);
        Assert.IsType<AttachmentContentResult>(await f.Attachments.ReadSubmittedFileAsync(uploaded.PublicId,
            delivered.RequestId, 55, 1, hash, new DefaultHttpContext()));
        Assert.IsNotType<AttachmentContentResult>(await f.Attachments.ReadSubmittedFileAsync(uploaded.PublicId,
            delivered.RequestId + 1, 55, 1, hash, new DefaultHttpContext()));
        var card = new RecruitmentJoiningCandidate { ClientId=55, CandidateId=1, SourceType="Roster", RosterRowId=rosterId };
        var otherCard = new RecruitmentJoiningCandidate { ClientId=55, CandidateId=1, SourceType="Roster", RosterRowId=rosterId+1 };
        await f.Documents.ApplyJoiningProgressAsync(55, [card, otherCard]);
        Assert.NotNull(card.DocumentsSubmittedAtUtc);
        Assert.Null(otherCard.DocumentsSubmittedAtUtc);
        Assert.Null(receipt.AcceptedAtUtc);
        if (additional)
        {
            var birth = (await f.Repository.GetCatalogAsync(55, f.User)).Single(d => d.Label == "Date of birth proof");
            await f.Repository.SaveNumberSettingsAsync(55, [new() { FieldConfigurationId = birth.FieldConfigurationId,
                FileMode = "Required", DocumentInputType = "Date", DocumentNumberMode = "Required" }], f.User);
            var updated = (await f.Repository.ReadRosterFormAsync(reopened))!.Documents;
            Assert.Equal(uploaded.PublicId, updated.Single(d => d.Id == pan.Id).SubmittedFiles.Single().PublicId);
            var pending = updated.Single(d => d.Id == birth.FieldConfigurationId.ToString());
            Assert.Empty(pending.SubmittedFiles);
            Assert.Equal("Date", pending.DocumentInputType);
            if (staffSupplement)
            {
                Task<RecruitmentDocumentCollectionResult?> AddMissing(string date, FormFileCollection files) =>
                    f.Repository.SubmitByHashAsync(scope.DocumentHash, scope.OfferId, scope.ActionHash, scope.Email,
                        new() { Documents = [new() { Id = pan.Id, DocumentNumber = "ABCDE1234F" }, new() { Id = pending.Id, DocumentNumber = date }] },
                        files, "", "", default, null, admin: scope);
                await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => AddMissing("2000-02-29", []));
                await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => AddMissing("2000-02-29", f.Files(field.FieldConfigurationId)));
                await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => AddMissing("", f.Files(birth.FieldConfigurationId)));
                await f.Db.ExecuteAsync("""
                    UPDATE attachment_field_configurations SET allow_multiple=TRUE, minimum_file_count=2, maximum_file_count=2 WHERE id=@Id
                    """, new { Id = field.FieldConfigurationId });
                var oneOfTwo = (await f.Repository.ReadRosterFormAsync(reopened))!.Documents.Single(d => d.Id == pan.Id);
                Assert.Equal(2, oneOfTwo.MinimumFileCount);
                Assert.Single(oneOfTwo.SubmittedFiles);
                await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => AddMissing("2000-02-29", f.Files(birth.FieldConfigurationId)));
                await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() =>
                    f.Repository.SubmitByHashAsync(reopened.DocumentHash, reopened.OfferId, reopened.ActionHash, email,
                        new() { AcceptOffer = true, Documents = [new() { Id = pan.Id, DocumentNumber = "ABCDE1234F" },
                            new() { Id = pending.Id, DocumentNumber = "2000-02-29" }] }, f.Files(birth.FieldConfigurationId), "", "", default, f.CandidateActions, roster: reopened));
                var supplement = f.Files(birth.FieldConfigurationId);
                supplement.Add(f.File(field.FieldConfigurationId));
                Assert.Empty(await f.Db.QuerySingleAsync<string>("SELECT document_number FROM entity_attachments WHERE entity_id=1"));
                Assert.False((await AddMissing("2000-02-29", supplement))!.OfferAccepted);
                var candidateView = await f.Repository.ReadRosterFormAsync(reopened);
                Assert.Equal("Open", candidateView!.OfferReview!.Status);
                Assert.Equal("2000-02-29", candidateView.Documents.Single(d => d.Id == pending.Id).DocumentNumber);
                Assert.Equal("ABCDE1234F", candidateView.Documents.Single(d => d.Id == pan.Id).DocumentNumber);
                var files = candidateView.Documents.Single(d => d.Id == pan.Id).SubmittedFiles;
                Assert.Equal(2, files.Count);
                Assert.Contains(files, file => file.PublicId == uploaded.PublicId);
                await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => AddMissing("2000-02-29", f.Files(field.FieldConfigurationId)));
                Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_roster_audit"));
                var decision = await f.Repository.SubmitByHashAsync(reopened.DocumentHash, reopened.OfferId, reopened.ActionHash, email,
                    new() { AcceptOffer = true }, new FormFileCollection(), "", "", default, f.CandidateActions, roster: reopened);
                Assert.True(decision!.OfferAccepted);
                await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => AddMissing("2000-02-29", []));
                return;
            }
            Task<RecruitmentDocumentCollectionResult?> Finish(string value, FormFileCollection files) =>
                f.Repository.SubmitByHashAsync(reopened.DocumentHash, reopened.OfferId, reopened.ActionHash, email,
                    new() { AcceptOffer = true, Documents = [new() { Id = pending.Id, DocumentNumber = value }] },
                    files, "", "", default, f.CandidateActions, roster: reopened);
            await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Finish("2000-02-29", []));
            await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Finish("2001-02-29", f.Files(birth.FieldConfigurationId)));
            await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Finish("2000-02-29", f.Files(field.FieldConfigurationId)));
            Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_roster_audit"));
            Assert.True((await Finish("2000-02-29", f.Files(birth.FieldConfigurationId)))!.OfferAccepted);
            Assert.Equal(2, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_files"));
            Assert.Equal("2000-02-29", await f.Db.ExecuteScalarAsync<string>("SELECT document_number FROM entity_attachments WHERE field_configuration_id=@Id", new { Id = birth.FieldConfigurationId }));
            return;
        }
        Task<RecruitmentDocumentCollectionResult?> Accept(string number) =>
            f.Repository.SubmitByHashAsync(reopened.DocumentHash, reopened.OfferId, reopened.ActionHash, email,
                new() { AcceptOffer = true, Documents = [new() { Id = pan.Id, DocumentNumber = number }] },
                new FormFileCollection(), "", "", default, f.CandidateActions, roster: reopened);
        var original = await f.Db.ExecuteScalarAsync<string>("SELECT CAST(RequirementsJson AS CHAR) FROM recruitment_document_collection_requests");
        await f.Repository.SaveNumberSettingsAsync(55, [new() { FieldConfigurationId = field.FieldConfigurationId, DocumentNumberMode = "Required" }], f.User);
        Assert.Equal(original, await f.Db.ExecuteScalarAsync<string>("SELECT CAST(RequirementsJson AS CHAR) FROM recruitment_document_collection_requests"));
        Assert.True(Assert.Single((await f.Repository.ReadRosterFormAsync(reopened))!.Documents, d => d.Id == pan.Id).RequiresDocumentNumber);
        Assert.True(Assert.Single((await f.Repository.ResolveAdminJoiningAsync(actor, hash, "", null, true, default))!.Request!.Documents, d => d.Id == pan.Id).RequiresDocumentNumber);
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Accept(""));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_roster_audit"));
        var results = await Task.WhenAll(Accept("ABCDE1234F"), Accept("ABCDE1234F"));
        Assert.All(results, result => Assert.True(result?.OfferAccepted));
        var acceptedAt = results[0]!.AcceptedAtUtc;
        Assert.NotNull(acceptedAt);
        Assert.Equal(acceptedAt, results[1]!.AcceptedAtUtc);
        var after = await f.Repository.ReadRosterFormAsync(reopened);
        Assert.Equal("Accepted", after!.OfferReview!.Offer!.Status);
        Assert.Equal(acceptedAt, after.AcceptedAtUtc);
        Assert.Equal("ABCDE1234F", await f.Db.QuerySingleAsync<string>("SELECT document_number FROM entity_attachments WHERE entity_id=1"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_files"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_roster_audit"));
        await f.Db.ExecuteAsync("UPDATE recruitment_document_collection_requests SET ExpiresAtUtc=UTC_TIMESTAMP(6)-INTERVAL 1 DAY");
        Assert.Null(await f.Repository.ReadDeliveredJoiningOfferAsync(new(email, hash), releaseId, default));
        Assert.Equal("Expired", (await f.Repository.GetPublicAsync(token))?.Status);
        Assert.Equal(actor.Id, await f.Db.QuerySingleAsync<int>("SELECT ChangedByUserId FROM recruitment_audit WHERE EntityId=@RequestId AND Action='Superadmin submitted documents'", new { scope.RequestId }));
        Assert.Equal("Pending Candidate", await f.Db.QuerySingleAsync<string>("SELECT Status FROM recruitment_offers WHERE Id=31"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_action_decisions"));
    }

    [IsolatedFact]
    public async Task Custom_field_is_reusable_and_issued_required_mode_overrides_the_optional_master_default()
    {
        await using var f = await Fixture.CreateAsync();
        var request = new CreateRecruitmentDocumentRequestField("Registration certificate", "Registration reference", Required: false);
        var first = await f.Repository.AddCatalogFieldAsync(55, request, f.User);
        var second = await f.Repository.AddCatalogFieldAsync(55, request, f.User);
        Assert.Equal(first.FieldConfigurationId, second.FieldConfigurationId);
        Assert.True(first.DefaultSelected);
        Assert.Equal("Optional", first.DefaultDocumentNumberMode);
        var selected = new[] { new RecruitmentRequestedDocument { FieldConfigurationId = first.FieldConfigurationId, DocumentNumberMode = "Required" } };
        var token = await f.LinkAsync(selected);
        var form = (await f.Repository.GetPublicAsync(token))!;
        var field = Assert.Single(form.Documents, value => value.Id == first.FieldConfigurationId.ToString());
        Assert.True(field.RequiresDocumentNumber);
        Assert.Equal("Registration reference", field.DocumentNumberLabel);
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => f.Repository.SubmitAsync(token, "recipient@example.com",
            new(), f.Files(first.FieldConfigurationId), "", "", default));
        var metadata = new PublicRecruitmentDocumentMetadata { Documents = [new() { Id = field.Id, DocumentNumber = "REG-100" }] };
        Assert.Equal("Completed", (await f.Repository.SubmitAsync(token, "recipient@example.com", metadata, f.Files(first.FieldConfigurationId), "", "", default))!.Status);
        Assert.Equal("REG-100", await f.Db.ExecuteScalarAsync<string>("SELECT document_number FROM entity_attachments"));
    }

    [IsolatedFact]
    public async Task Existing_open_links_offer_one_optional_resume_without_changing_saved_mandatory_documents()
    {
        await using var f = await Fixture.CreateAsync();
        var requiredField = (await f.Repository.GetCatalogAsync(55, f.User))[0].FieldConfigurationId;
        var token = await f.LinkAsync([new() { FieldConfigurationId = requiredField, Required = true }]);
        var savedRequirements = await f.Db.ExecuteScalarAsync<string>("SELECT CAST(RequirementsJson AS CHAR) FROM recruitment_document_collection_requests");
        var resumeId = await f.ResumeFieldAsync();
        Assert.Equal(token, await f.LinkAsync([
            new() { FieldConfigurationId = requiredField, Required = true },
            new() { FieldConfigurationId = resumeId, Required = true }
        ]));
        var open = (await f.Repository.GetPublicAsync(token))!;

        Assert.Equal("Open", open.Status);
        Assert.Equal(2, open.Documents.Count);
        Assert.True(Assert.Single(open.Documents, document => document.Id == requiredField.ToString()).Required);
        var resume = Assert.Single(open.Documents, document => document.Id == resumeId.ToString());
        Assert.False(resume.Required);
        Assert.Equal(0, resume.MinimumFileCount);
        Assert.Equal(1, resume.MaximumFileCount);
        Assert.Contains("pdf", resume.AllowedExtensions);
        Assert.Contains("doc", resume.AllowedExtensions);
        Assert.Contains("docx", resume.AllowedExtensions);
        Assert.Equal(savedRequirements, await f.Db.ExecuteScalarAsync<string>("SELECT CAST(RequirementsJson AS CHAR) FROM recruitment_document_collection_requests"));

        // Existing recipients can still complete their originally requested documents without a resume.
        Assert.False((await f.Repository.SubmitAsync(token, "recipient@example.com", new(), f.Files(requiredField), "", "", default))!.AlreadySubmitted);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_resumes"));
    }

    [IsolatedFact]
    public async Task Optional_resume_registers_the_same_candidate_attachment_without_an_application_or_profile_changes()
    {
        await using var f = await Fixture.CreateAsync();
        var requiredField = (await f.Repository.GetCatalogAsync(55, f.User))[0].FieldConfigurationId;
        var token = await f.LinkAsync([new() { FieldConfigurationId = requiredField, Required = true }]);
        var resumeField = await f.ResumeFieldAsync();
        var files = f.Files(requiredField); files.Add(f.File(resumeField));
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() =>
            f.Repository.SubmitAsync(token, "another@example.com", new(), files, "", "", default));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_resumes"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments"));

        Assert.False((await f.Repository.SubmitAsync(token, "recipient@example.com", new(), files, "", "", default))!.AlreadySubmitted);
        var registered = await f.Db.QuerySingleAsync<(long CandidateId, string PublicId, bool IsPrimary, string ParsingStatus, long AttachmentId)>(@"
SELECT resume.CandidateId,CAST(resume.AttachmentPublicId AS CHAR) PublicId,resume.IsPrimary,resume.ParsingStatus,attachment.id AttachmentId
FROM recruitment_candidate_resumes resume JOIN entity_attachments attachment ON attachment.public_id=resume.AttachmentPublicId
WHERE attachment.field_configuration_id=@FieldId", new { FieldId = resumeField });
        Assert.Equal(1, registered.CandidateId);
        Assert.True(registered.IsPrimary);
        Assert.Equal("NeedsReview", registered.ParsingStatus);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_files WHERE AttachmentId=@Id", new { Id = registered.AttachmentId }));
        Assert.Equal(2, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments"));
        Assert.Equal(2, Directory.GetFiles(f.UploadRoot, "*", SearchOption.AllDirectories).Length);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_applications"));
        var profile = await f.Db.QuerySingleAsync<(string FirstName, string LastName, string Email, string Phone)>("SELECT FirstName,LastName,Email,Phone FROM recruitment_candidates WHERE Id=1");
        Assert.Equal(("Synthetic", "Recipient", "recipient@example.com", "9000000000"), profile);
    }

    [IsolatedFact]
    public async Task Offer_resume_upload_keeps_the_old_application_evidence_and_atomically_switches_the_current_file()
    {
        await using var f = await Fixture.CreateAsync();
        var fieldId = await f.ResumeFieldAsync();
        var user = new AuthUser { Id = 1, ClientId = 55, IsActive = true, Permissions = ["attachment.recruitment.upload", "attachment.recruitment.view"] };
        var metadata = new AttachmentUploadMetadata { EntityType = "CANDIDATE", EntityId = 1, FieldConfigurationId = fieldId };
        var (first, firstError) = await f.Attachments.UploadAsync(metadata, f.File(fieldId), user, "", "", default,
            restoreMissingContent: true, registerCandidateResume: true);
        Assert.Null(firstError); Assert.NotNull(first);
        await f.Db.ExecuteAsync("ALTER TABLE recruitment_candidate_applications ADD COLUMN ResumeId BIGINT NULL");
        await f.Db.ExecuteAsync(@"INSERT INTO recruitment_candidate_applications (Id,CandidateId,ClientId,ResumeId)
SELECT 1,1,55,Id FROM recruitment_candidate_resumes WHERE CandidateId=1 AND IsPrimary=TRUE");

        var bytes = Encoding.ASCII.GetBytes("%PDF-1.4\nreplacement offer CV\n%%EOF");
        IFormFile Replacement() => new FormFile(new MemoryStream(bytes), 0, bytes.Length, "file", "replacement.pdf")
        { Headers = new HeaderDictionary(), ContentType = "application/pdf" };
        await f.Db.ExecuteAsync("CREATE TRIGGER reject_cv BEFORE INSERT ON recruitment_candidate_resumes FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic registry write failure'");
        var failure = await Assert.ThrowsAsync<MySqlException>(() => f.Attachments.UploadAsync(metadata, Replacement(), user, "", "", default,
            restoreMissingContent: true, registerCandidateResume: true));
        Assert.Contains("Synthetic registry write failure", failure.Message);
        var currentOfferCv = $"SELECT {RecruitmentTalentRepository.CurrentCandidateResumeSql} FROM recruitment_candidates c WHERE c.Id=1";
        Assert.Equal(first.PublicId, await f.Db.QuerySingleAsync<Guid?>(currentOfferCv));
        Assert.Single(f.StoredFiles);

        await f.Db.ExecuteAsync("DROP TRIGGER reject_cv");
        var (second, secondError) = await f.Attachments.UploadAsync(metadata, Replacement(), user, "", "", default,
            restoreMissingContent: true, registerCandidateResume: true);
        Assert.Null(secondError); Assert.NotNull(second);
        Assert.Equal(second.PublicId, await f.Db.QuerySingleAsync<Guid?>(currentOfferCv));
        Assert.Equal(first.PublicId, await f.Db.QuerySingleAsync<Guid?>(@"SELECT r.AttachmentPublicId
FROM recruitment_candidate_applications a JOIN recruitment_candidate_resumes r ON r.Id=a.ResumeId WHERE a.Id=1"));
        var (retry, retryError) = await f.Attachments.UploadAsync(metadata, Replacement(), user, "", "", default,
            restoreMissingContent: true, registerCandidateResume: true);
        Assert.Null(retryError); Assert.Equal(second.PublicId, retry?.PublicId);
        Assert.Equal(2, f.StoredFiles.Length);
    }

    [IsolatedFact]
    public async Task Concurrent_resume_submission_and_completed_retries_keep_one_file_and_one_resume_record()
    {
        await using var f = await Fixture.CreateAsync();
        var resumeField = await f.ResumeFieldAsync();
        var token = await f.LinkAsync([new() { FieldConfigurationId = resumeField, Required = false }]);
        Assert.Single((await f.Repository.GetPublicAsync(token))!.Documents);
        var submissions = await Task.WhenAll(
            f.Repository.SubmitAsync(token, "recipient@example.com", new(), f.Files(resumeField), "", "", default),
            f.Repository.SubmitAsync(token, "recipient@example.com", new(), f.Files(resumeField), "", "", default));
        Assert.Single(submissions, result => result!.AlreadySubmitted);
        Assert.Single(submissions, result => !result!.AlreadySubmitted);
        Assert.True((await f.Repository.SubmitAsync(token, "", new(), new FormFileCollection(), "", "", default))!.AlreadySubmitted);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_resumes"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_files"));
        Assert.Single(Directory.GetFiles(f.UploadRoot, "*", SearchOption.AllDirectories));
    }

    [IsolatedFact]
    public async Task Resume_registration_failure_rolls_back_documents_link_completion_and_staged_bytes_then_allows_retry()
    {
        await using var f = await Fixture.CreateAsync();
        var requiredField = (await f.Repository.GetCatalogAsync(55, f.User))[0].FieldConfigurationId;
        var resumeField = await f.ResumeFieldAsync();
        var token = await f.LinkAsync([new() { FieldConfigurationId = requiredField, Required = true }]);
        await f.Db.ExecuteAsync(@"CREATE TRIGGER reject_resume_fixture BEFORE INSERT ON recruitment_candidate_resumes
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic resume registration failure'");
        var files = f.Files(requiredField); files.Add(f.File(resumeField));
        await Assert.ThrowsAnyAsync<Exception>(() => f.Repository.SubmitAsync(token, "recipient@example.com", new(), files, "", "", default));
        Assert.Equal("Open", (await f.Repository.GetPublicAsync(token))!.Status);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_resumes"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_document_collection_files"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM person_activity_events WHERE EventType='OFFER_DOCUMENTS_SUBMITTED'"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM attachment_audit_logs WHERE action='EXTERNAL_DOCUMENT_UPLOAD'"));
        Assert.Empty(Directory.GetFiles(f.UploadRoot, "*", SearchOption.AllDirectories));

        await f.Db.ExecuteAsync("DROP TRIGGER reject_resume_fixture");
        var retryFiles = f.Files(requiredField); retryFiles.Add(f.File(resumeField));
        Assert.False((await f.Repository.SubmitAsync(token, "recipient@example.com", new(), retryFiles, "", "", default))!.AlreadySubmitted);
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_resumes"));
        Assert.Equal(2, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments"));
    }

    [IsolatedFact]
    public async Task Resume_collection_respects_revoked_consent_and_expired_retention_without_consuming_the_link()
    {
        await using var f = await Fixture.CreateAsync();
        var resumeField = await f.ResumeFieldAsync();
        var token = await f.LinkAsync([new() { FieldConfigurationId = resumeField, Required = false }]);
        foreach (var revoked in new[] { true, false })
        {
            await f.Db.ExecuteAsync("UPDATE recruitment_candidates SET ConsentStatus=@Consent,RetentionUntil=@Retention WHERE Id=1",
                new { Consent = revoked ? "Revoked" : "Granted", Retention = revoked ? (DateTime?)null : DateTime.UtcNow.AddDays(-1) });
            await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() =>
                f.Repository.SubmitAsync(token, "recipient@example.com", new(), f.Files(resumeField), "", "", default));
            Assert.Equal("Open", (await f.Repository.GetPublicAsync(token))!.Status);
            Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_candidate_resumes"));
            Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM entity_attachments"));
            Assert.Empty(f.StoredFiles);
        }
        await f.Db.ExecuteAsync("UPDATE recruitment_candidates SET ConsentStatus='Granted',RetentionUntil=NULL WHERE Id=1");
        Assert.False((await f.Repository.SubmitAsync(token, "recipient@example.com", new(), f.Files(resumeField), "", "", default))!.AlreadySubmitted);
    }

    private sealed class Fixture(MySqlConnection owner, MySqlConnection db, string name, string folder, RecruitmentDocumentCollectionRepository repository,
        AttachmentRepository attachments, RecruitmentCandidateActionRepository candidateActions, CurrentOfferLetterService letters,
        RecruitmentDocumentRepository documents) : IAsyncDisposable
    {
        public MySqlConnection Db => db;
        public RecruitmentDocumentCollectionRepository Repository => repository;
        public AttachmentRepository Attachments => attachments;
        public RecruitmentCandidateActionRepository CandidateActions => candidateActions;
        public CurrentOfferLetterService Letters => letters;
        public RecruitmentDocumentRepository Documents => documents;
        public string UploadRoot => Path.Combine(folder, "uploads");
        public string[] StoredFiles => Directory.Exists(UploadRoot) ? Directory.GetFiles(UploadRoot, "*", SearchOption.AllDirectories) : [];
        public AuthUser User { get; } = new() { Id = 1, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [55], Permissions = ["recruitment.offer.manage"] };
        internal static async Task<Fixture> CreateAsync(bool seedLegacyJoiningDocuments = false)
        {
            var parsed = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("FREVO_DOCUMENT_COLLECTION_TEST_DB")!);
            // An isolated, ephemeral Docker binding can be pinned separately from the connection string.
            var testPort = uint.Parse(Environment.GetEnvironmentVariable("FREVO_DOCUMENT_COLLECTION_TEST_PORT") ?? "33332");
            Assert.Equal("127.0.0.1", parsed.Server); Assert.Equal(testPort, parsed.Port); Assert.Equal("collection_fixture", parsed.Database);
            parsed.Database = ""; var owner = new MySqlConnection(parsed.ConnectionString); await owner.OpenAsync();
            var name = "collection_test_" + Guid.NewGuid().ToString("N");
            await owner.ExecuteAsync($"CREATE DATABASE `{name}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
            parsed.Database = name; var db = new MySqlConnection(parsed.ConnectionString); await db.OpenAsync();
            var folder = Path.Combine(Path.GetTempPath(), "frevo-document-collection-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(folder);
            var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            { ["ConnectionStrings:Default"] = parsed.ConnectionString, ["UPLOAD_DIR"] = Path.Combine(folder, "uploads") }).Build();
            var host = new Host { ContentRootPath = folder };
            var protector = new EphemeralDataProtectionProvider();
            var credentials = new PortableIntegrationCredentialProtector(config, protector, NullLogger<PortableIntegrationCredentialProtector>.Instance);
            var drive = new GoogleDriveOAuthService(null!, config, host, protector, NullLogger<GoogleDriveOAuthService>.Instance);
            var storage = new AttachmentStorageService(null!, host, config, drive);
            var attachments = new AttachmentRepository(config, host, credentials, storage, drive, NullLogger<AttachmentRepository>.Instance);
            await attachments.InitializeAsync();
            await db.ExecuteAsync(@"
CREATE TABLE clients(Id INT PRIMARY KEY,Name VARCHAR(180),Code VARCHAR(80)); INSERT INTO clients VALUES(55,'ICMR','ICMR');
CREATE TABLE modulesettings(client_id INT,ModuleCode VARCHAR(80) UNIQUE,IsEnabled BOOLEAN,SettingsJson JSON);
CREATE TABLE recruitment_candidates(Id BIGINT PRIMARY KEY,ClientId INT NOT NULL,EmployeeId INT NULL,
FirstName VARCHAR(120) NOT NULL DEFAULT '',LastName VARCHAR(120) NOT NULL DEFAULT '',Email VARCHAR(180) NOT NULL DEFAULT '',Phone VARCHAR(40) NOT NULL DEFAULT '',
ConsentStatus VARCHAR(30) NOT NULL DEFAULT 'Granted',RetentionUntil DATETIME NULL);
INSERT INTO recruitment_candidates(Id,ClientId,EmployeeId,FirstName,LastName,Email,Phone) VALUES(1,55,NULL,'Synthetic','Recipient','recipient@example.com','9000000000');
CREATE TABLE recruitment_candidate_applications(Id BIGINT PRIMARY KEY,CandidateId BIGINT,ClientId INT,PositionId BIGINT,SourceType VARCHAR(80));
CREATE TABLE recruitment_candidate_resumes(
Id BIGINT PRIMARY KEY AUTO_INCREMENT,CandidateId BIGINT NOT NULL,AttachmentPublicId CHAR(36) NOT NULL,VersionNumber INT NOT NULL DEFAULT 1,
IsPrimary BOOLEAN NOT NULL DEFAULT TRUE,ParsingStatus VARCHAR(40) NOT NULL DEFAULT 'Pending',ParsedText LONGTEXT NULL,ParsedJson JSON NOT NULL,
ParserName VARCHAR(100) NOT NULL DEFAULT '',ParserVersion VARCHAR(50) NOT NULL DEFAULT '',ParsedAt DATETIME NULL,ParsingError VARCHAR(1000) NOT NULL DEFAULT '',
CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,UNIQUE KEY UX_recruitment_candidate_resume_attachment(AttachmentPublicId),INDEX IX_recruitment_candidate_resume(CandidateId,IsPrimary,CreatedAt));
CREATE TABLE recruitment_open_positions(Id BIGINT PRIMARY KEY,ClientId INT,BranchId INT,RequisitionId BIGINT,PositionTitle VARCHAR(180));
CREATE TABLE recruitment_requisitions(Id BIGINT PRIMARY KEY,ClientId INT,SourceType VARCHAR(80));
CREATE TABLE recruitment_offers(Id BIGINT PRIMARY KEY,ApplicationId BIGINT,OfferLetterAttachmentPublicId CHAR(36));
CREATE TABLE worklocations(Id INT PRIMARY KEY,ClientId INT,Name VARCHAR(80),IsActive BOOLEAN);
CREATE TABLE authusers(Id INT PRIMARY KEY,DisplayName VARCHAR(80),Email VARCHAR(100));
CREATE TABLE recruitment_employee_referrals(CandidateId BIGINT,ReferrerEmployeeId INT);
CREATE TABLE person_activity_events(Id BIGINT AUTO_INCREMENT PRIMARY KEY,ClientId INT,CandidateId BIGINT,EmployeeId INT,ModuleCode VARCHAR(80),EventType VARCHAR(100),EventTitle VARCHAR(200),EventSummary VARCHAR(1000),ResourceType VARCHAR(80),ResourceId VARCHAR(100),ActorUserId INT NULL,Visibility VARCHAR(40),IsSensitive BOOLEAN,MetadataJson JSON,OccurredAt DATETIME);
CREATE TABLE recruitment_audit(Id BIGINT AUTO_INCREMENT PRIMARY KEY,EntityType VARCHAR(100),EntityId BIGINT,Action VARCHAR(100),NewValueJson JSON,ChangedByUserId INT);
INSERT INTO attachment_attributes(id,client_id,attribute_code,attribute_name,data_classification) VALUES(900,0,'ADHAAR_DOC','Adhaar Card','Confidential');");
            if (seedLegacyJoiningDocuments)
                await db.ExecuteAsync(@"
INSERT INTO clients VALUES(20,'Synthetic UIDAI','UIDAI'),(70,'Second client','SECOND');
CREATE TABLE form_definitions(Id BIGINT PRIMARY KEY,ClientId INT,ModuleCode VARCHAR(80),FormCode VARCHAR(120),FormName VARCHAR(180),PurposeCode VARCHAR(100),Status VARCHAR(30),CurrentPublishedVersionId BIGINT);
CREATE TABLE form_versions(Id BIGINT PRIMARY KEY,FormDefinitionId BIGINT,Status VARCHAR(30));
CREATE TABLE form_field_types(Id INT PRIMARY KEY,TypeCode VARCHAR(40));
CREATE TABLE form_fields(Id BIGINT PRIMARY KEY,FormVersionId BIGINT,FieldTypeId INT,AttachmentFieldConfigurationId BIGINT,IsActive BOOLEAN,StableFieldCode VARCHAR(120));
INSERT INTO form_definitions VALUES(10,20,'RECRUITMENT','UIDAI_JOINING_DOCUMENTS','Synthetic joining documents','DOCUMENT_REQUEST','Active',13);
INSERT INTO form_versions VALUES(13,10,'Published');
INSERT INTO form_field_types VALUES(1,'UPLOAD');
INSERT INTO attachment_attributes(id,client_id,attribute_code,attribute_name,data_classification) VALUES
(901,20,'UIDAI_JOIN_PAN','PAN Card','Confidential'),
(902,20,'UIDAI_JOIN_ACADEMIC','Academic certificates (Class 10 onwards)','Confidential'),
(903,20,'UIDAI_JOIN_ADDRESS','Address / ID Proof (Passport / Voter ID / Driving License)','Confidential');
INSERT INTO attachment_field_configurations(id,client_id,attachment_attribute_id,module_code,form_code,field_key,field_label,allowed_extensions_json,allowed_mime_types_json,maximum_file_size_bytes,allow_multiple,maximum_file_count) VALUES
(8700,0,900,'EMPLOYEE','EMPLOYEE_CREATE_EDIT','ADHAAR_DOC','Adhaar Card','[""pdf""]','[""application/pdf""]',1048576,FALSE,1),
(8701,20,901,'RECRUITMENT','UIDAI_JOINING_DOCUMENTS','UIDAI_JOIN_PAN','PAN Card','[""pdf""]','[""application/pdf""]',2097152,FALSE,1),
(8702,20,902,'RECRUITMENT','UIDAI_JOINING_DOCUMENTS','UIDAI_JOIN_ACADEMIC','Academic certificates (Class 10 onwards)','[""pdf""]','[""application/pdf""]',3145728,TRUE,3),
(8703,20,903,'RECRUITMENT','UIDAI_JOINING_DOCUMENTS','UIDAI_JOIN_ADDRESS','Address / ID Proof (Passport / Voter ID / Driving License)','[""pdf""]','[""application/pdf""]',4194304,FALSE,1);
INSERT INTO form_fields VALUES(96,13,1,8701,TRUE,'UIDAI_JOIN_PAN'),(97,13,1,8702,TRUE,'UIDAI_JOIN_ACADEMIC'),(98,13,1,8703,TRUE,'UIDAI_JOIN_ADDRESS');
INSERT INTO entity_attachments(public_id,client_id,attachment_attribute_id,field_configuration_id,storage_server_id,entity_type,entity_id,original_file_name,stored_file_name,storage_key,file_extension,detected_mime_type,file_size_bytes,sha256_hash,uploaded_by_user_id)
SELECT '00000000-0000-0000-0000-000000000001',20,901,8701,id,'EMPLOYEE',42,'proof.pdf','proof.pdf','unchanged/private-proof.pdf','pdf','application/pdf',10,REPEAT('a',64),1 FROM attachment_storage_servers WHERE server_code='API_LOCAL';");
            var repository = new RecruitmentDocumentCollectionRepository(config, attachments, protector); await repository.InitializeAsync();
            return new(owner, db, name, folder, repository, attachments, new RecruitmentCandidateActionRepository(config, null!, protector),
                new CurrentOfferLetterService(config, attachments, storage), new RecruitmentDocumentRepository(config, null!, new LayoutDocumentPdfService()));
        }
        public async Task<string> LinkAsync(IReadOnlyList<RecruitmentRequestedDocument>? selected = null, string recipient = "recipient@example.com", long? applicationId = null)
        {
            await using var tx = await db.BeginTransactionAsync();
            var token = await repository.EnsureLinkAsync(db, tx, 55, 1, recipient, 1, applicationId: applicationId, documentRequests: selected);
            await tx.CommitAsync(); return token;
        }
        public FormFileCollection Files(long id) => [File(id)];
        public async Task<long> ResumeFieldAsync() => Assert.Single(
            await AttachmentRepository.LoadJoiningDocumentConfigurationsAsync(db, null, 55),
            field => AttachmentRepository.JoiningDocumentKind(field) == "RESUME").Id;

        public async Task SeedOfferActionAsync(string actionToken)
        {
            await db.ExecuteAsync("""
                ALTER TABLE recruitment_candidate_applications ADD CurrentStage VARCHAR(60), ADD CurrentStatus VARCHAR(60),
                    ADD JoinedEmployeeId INT, ADD UpdatedAt DATETIME, ADD TermsVersion INT DEFAULT 0;
                ALTER TABLE recruitment_requisitions ADD BudgetApprovalStatus VARCHAR(60), ADD BudgetAvailable BOOLEAN, ADD BudgetApproverUserId INT;
                ALTER TABLE recruitment_open_positions ADD BudgetAvailable BOOLEAN, ADD BudgetAmount DECIMAL(18,2), ADD ApprovedPositions INT,
                    ADD SalaryMax DECIMAL(18,2), ADD Currency VARCHAR(12), ADD HiringType VARCHAR(30);
                ALTER TABLE recruitment_offers ADD ClientId INT, ADD Status VARCHAR(40), ADD ExpiryDate DATE, ADD OfferNumber VARCHAR(80),
                    ADD OfferedCtc DECIMAL(18,2), ADD ProposedJoiningDate DATE, ADD Currency VARCHAR(12), ADD WorkflowInstanceId BIGINT,
                    ADD StageOfferConfigurationId BIGINT, ADD ApprovalPolicy VARCHAR(60), ADD Remarks VARCHAR(1000), ADD UpdatedAt DATETIME;
                CREATE TABLE form_versions (Id BIGINT PRIMARY KEY);
                CREATE TABLE form_submissions (Id BIGINT PRIMARY KEY);
                CREATE TABLE employees (Id INT PRIMARY KEY,ClientId INT);
                CREATE TABLE recruitment_application_pipeline_instances (ApplicationId BIGINT PRIMARY KEY,CurrentStageInstanceId BIGINT);
                CREATE TABLE recruitment_application_stage_instances (Id BIGINT PRIMARY KEY,PipelineStageId BIGINT);
                CREATE TABLE recruitment_stage_external_form_configurations (PipelineStageId BIGINT,AllowSaveDraft BOOLEAN);
                CREATE TABLE recruitment_position_pipeline_instances (Id BIGINT PRIMARY KEY,PositionId BIGINT,Status VARCHAR(50),PipelineVersionId BIGINT,CurrentStageInstanceId BIGINT);
                CREATE TABLE recruitment_position_stage_instances (Id BIGINT PRIMARY KEY,PipelineStageId BIGINT);
                CREATE TABLE recruitment_pipeline_stages (Id BIGINT PRIMARY KEY,PipelineVersionId BIGINT,DisplayOrder INT,StageCode VARCHAR(80),StageType VARCHAR(80),StageName VARCHAR(80));
                CREATE TABLE recruitment_stage_process_document_requirements (PipelineStageId BIGINT,DocumentType VARCHAR(80),IsRequired BOOLEAN);
                CREATE TABLE recruitment_stage_offer_configurations (Id BIGINT PRIMARY KEY,BudgetBasis VARCHAR(40),MaximumVariancePercent DECIMAL(8,2),RequireApprovalWhenVarianceExceeded BOOLEAN);
                CREATE TABLE workflowinstances (Id BIGINT PRIMARY KEY,Status VARCHAR(40),ResourceType VARCHAR(80),ResourceId VARCHAR(80),PayloadJson JSON);
                CREATE TABLE recruitment_document_checklist (Id BIGINT PRIMARY KEY,DocumentName VARCHAR(80),Stage VARCHAR(40),Mandatory BOOLEAN,
                    AttachmentAttributeId BIGINT,RequiresVerification BOOLEAN,DueOffsetDays INT,DisplayOrder INT,IsActive BOOLEAN,ClientId INT,HiringType VARCHAR(30));
                CREATE TABLE recruitment_position_timeline (PositionId BIGINT,EventType VARCHAR(40),EventTitle VARCHAR(120),EventDetails VARCHAR(1000),ActorUserId INT);
                INSERT INTO recruitment_open_positions (Id,ClientId,PositionTitle,Currency,HiringType) VALUES (20,55,'Synthetic role','INR','Permanent');
                INSERT INTO recruitment_candidate_applications (Id,CandidateId,ClientId,PositionId,CurrentStage,CurrentStatus,SourceType)
                    VALUES (10,1,55,20,'Offer','Pending Candidate','Q bulk candidate');
                INSERT INTO recruitment_offers (Id,ClientId,ApplicationId,Status,OfferNumber,OfferedCtc,ProposedJoiningDate,Currency)
                    VALUES (31,55,10,'Pending Candidate','OFFER-FIXTURE',400000,UTC_DATE(),'INR');
                INSERT INTO recruitment_application_stage_instances VALUES (40,41);
                INSERT INTO recruitment_application_pipeline_instances VALUES (10,40);
                """);
            await candidateActions.InitializeAsync();
            await db.ExecuteAsync(@"INSERT INTO recruitment_candidate_action_sessions
(ClientId,ApplicationId,CandidateId,PipelineStageInstanceId,OfferId,PurposeCode,TokenHash,TokenCipherText,ExpiresAtUtc,CreatedByUserId)
VALUES (55,10,1,40,31,'OFFER_RESPONSE',SHA2(@Token,256),'fixture',DATE_ADD(UTC_TIMESTAMP(),INTERVAL 1 DAY),1)", new { Token = actionToken });
        }

        public IFormFile File(long id)
        {
            var bytes = Encoding.ASCII.GetBytes("%PDF-1.4\nsynthetic joining document\n%%EOF");
            return new FormFile(new MemoryStream(bytes), 0, bytes.Length, "files-" + id, "joining-document.pdf") { Headers = new HeaderDictionary(), ContentType = "application/pdf" };
        }
        public async ValueTask DisposeAsync()
        {
            await db.DisposeAsync(); await owner.ExecuteAsync($"DROP DATABASE `{name}`"); await owner.DisposeAsync();
            if (Directory.Exists(folder)) Directory.Delete(folder, true);
        }
    }

    private sealed class FailingWriteFile(string field) : IFormFile
    {
        private int opens;
        private readonly byte[] bytes = Encoding.ASCII.GetBytes("%PDF-1.4\nfailure fixture\n%%EOF");
        public string ContentType => "application/pdf";
        public string ContentDisposition => "";
        public IHeaderDictionary Headers { get; } = new HeaderDictionary();
        public long Length => bytes.Length;
        public string Name => field;
        public string FileName => "failure.pdf";
        public Stream OpenReadStream() => ++opens > 2 ? throw new IOException("Synthetic storage read failure") : new MemoryStream(bytes);
        public void CopyTo(Stream target) { using var source = OpenReadStream(); source.CopyTo(target); }
        public async Task CopyToAsync(Stream target, CancellationToken cancellationToken = default) { await using var source = OpenReadStream(); await source.CopyToAsync(target, cancellationToken); }
    }

    private sealed class Host : IWebHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Development";
        public string ApplicationName { get; set; } = "DocumentCollectionTests";
        public string ContentRootPath { get; set; } = "";
        public IFileProvider ContentRootFileProvider { get; set; } = new NullFileProvider();
        public string WebRootPath { get; set; } = "";
        public IFileProvider WebRootFileProvider { get; set; } = new NullFileProvider();
    }
}
