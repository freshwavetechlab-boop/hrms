using Dapper;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public sealed class TalentAcquisitionCleanupTests
{
    private static AuthUser Admin() => new() { Id = 1, IsActive = true, Roles = ["super_admin"], Permissions = ["security.manage"] };

    [Fact]
    public void Only_unrestricted_active_superadmins_can_review_or_apply()
    {
        var actor = Admin();
        Assert.True(TalentAcquisitionCleanup.Authorized(actor));
        actor.ClientId = 20;
        Assert.False(TalentAcquisitionCleanup.Authorized(actor));
        actor.ClientId = null;
        actor.ClientAccessMode = "Selected";
        Assert.False(TalentAcquisitionCleanup.Authorized(actor));
        actor = Admin();
        actor.Roles.Clear();
        Assert.False(TalentAcquisitionCleanup.Authorized(actor));
        actor = Admin();
        actor.MustChangePassword = true;
        Assert.False(TalentAcquisitionCleanup.Authorized(actor));
    }

    [Fact]
    public void Confirmation_is_bound_to_the_reviewed_client_code_version_and_blockers()
    {
        var preview = new TalentDeletionPreview(20, "ALPHA", "Client A", "v1", [new("Jobs", 3)], [], 0, 2);
        var request = new TalentDeletionRequest(20, "ALPHA", "v1");
        TalentAcquisitionCleanup.Validate(preview, request);
        foreach (var stale in new[] { request with { ClientId=21 }, request with { ClientCode="OTHER" }, request with {Version="v0"} })
            Assert.Throws<InvalidOperationException>(() => TalentAcquisitionCleanup.Validate(preview, stale));
        Assert.Throws<InvalidOperationException>(() => TalentAcquisitionCleanup.Validate(preview with { Blockers=["In use"] }, request));
        Assert.Throws<InvalidOperationException>(() => TalentAcquisitionCleanup.Validate(preview with { Groups=[] }, request));
    }

    [Theory]
    [InlineData("LocalFileSystem","client-20/path/doc.pdf",true)]
    [InlineData("LocalFileSystem","client-20/../client-2/doc.pdf",false)]
    [InlineData("LocalFileSystem","client-200/path/doc.pdf",false)]
    [InlineData("MountedFileSystem","client-20/a.pdf",true)]
    [InlineData("GoogleDrive","test_id-123",true)]
    [InlineData("HttpFileServer","client-21/doc.pdf",false)]
    [InlineData("LocalFileSystem","generated-final-offer/v1/21/x/y",false)]
    public void Only_known_client_storage_can_be_purged(string storage, string key, bool safe) =>
        Assert.Equal(safe, TalentAcquisitionCleanup.SafeStorageKey(new() { StorageType=storage, StorageKey=key }, 20));

    [Fact]
    public void Reset_excludes_configuration_and_employee_masters_and_preserves_approval_order()
    {
        var tables = TalentAcquisitionCleanup.Steps.Select(s => s.Table).ToList();
        Assert.Equal(tables.Count, tables.Distinct().Count());
        foreach(var name in new[] { "employees","clients","recruitment_templates","recruitment_pipeline_definitions",
            "recruitment_pipeline_versions","recruitment_pipeline_stages","recruitment_stage_offer_configurations","form_definitions","auditlogs" })
            Assert.DoesNotContain(name,tables);
        Assert.True(tables.IndexOf("workflowtasks") < tables.IndexOf("workflowinstances"));
        Assert.True(tables.IndexOf("form_public_sessions") < tables.IndexOf("recruitment_job_postings"));
        Assert.True(tables.IndexOf("recruitment_offers") < tables.IndexOf("recruitment_candidate_applications"));
    }

    // Set FREVO_TA_DELETE_TEST_DB only for a new, empty, disposable local MySQL database.
    private sealed class IsolatedAttribute : FactAttribute
    {
        public IsolatedAttribute()
        {
            if (string.IsNullOrEmpty(Environment.GetEnvironmentVariable("FREVO_TA_DELETE_TEST_DB")))
                Skip = "Requires a dedicated localhost TA cleanup fixture.";
        }
    }

    [Isolated]
    public async Task Preview_and_reset_are_scoped_atomic_and_retry_missing_storage()
    {
        var settings = new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("FREVO_TA_DELETE_TEST_DB")!);
        Assert.Equal("127.0.0.1",settings.Server);
        Assert.Equal("ta_cleanup_test",settings.Database);
        await using var db = new MySqlConnection(settings.ConnectionString);
        await db.OpenAsync();
        Assert.Equal(0,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()"));
        await db.ExecuteAsync(await File.ReadAllTextAsync(Path.Combine(AppContext.BaseDirectory, "Fixtures", "TalentAcquisitionCleanup.sql")));
        var root = Directory.CreateTempSubdirectory("ta-test-");
        var folder = root.CreateSubdirectory("client-20");
        var file = Path.Combine(folder.FullName,"test.pdf");
        await File.WriteAllTextAsync(file,"Local test only");
        try
        {
            var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string,string?>
                { ["ConnectionStrings:Default"]=settings.ConnectionString, ["UPLOAD_DIR"]=root.FullName }).Build();
            var storage = new AttachmentStorageService(null!,null!,config,null!);
            var attachments = new AttachmentRepository(config,null!,null!,storage,null!,NullLogger<AttachmentRepository>.Instance);
            var cleanup = new TalentAcquisitionCleanup(config,attachments,storage,NullLogger<TalentAcquisitionCleanup>.Instance);
            var admin = Admin();
            await db.ExecuteAsync("""
                INSERT INTO clients(Id,Code,Name) VALUES (20,'ALPHA','Test A'),(21,'BETA','Test B');
                INSERT INTO recruitment_pipeline_definitions(Id,ClientId) VALUES(1,20);
                INSERT INTO recruitment_pipeline_versions(Id,PipelineDefinitionId,Status) VALUES (1,1,'Published');
                INSERT INTO recruitment_templates(Id,ClientId) VALUES(1,20);
                INSERT INTO employees(Id,ClientId) VALUES(1,20);
                INSERT INTO recruitment_open_positions(Id,ClientId) VALUES(30,20);
                INSERT INTO recruitment_job_postings(Id,ClientId,PositionId) VALUES(1,20,30);
                INSERT INTO recruitment_position_pipeline_assignments(Id,PositionId,JobPostingId,PipelineVersionId) VALUES(1,30,1,1);
                INSERT INTO recruitment_candidates(Id,ClientId) VALUES(40,20),(41,21);
                INSERT INTO recruitment_candidate_applications(Id,ClientId,PositionId,CandidateId) VALUES (31,20,30,40);
                INSERT INTO recruitment_candidate_resumes(Id,CandidateId,AttachmentPublicId) VALUES(42,40,'abc');
                INSERT INTO recruitment_application_scores(Id,ApplicationId,ResumeId) VALUES(43,31,42);
                INSERT INTO recruitment_application_pipeline_instances(Id,ApplicationId,PipelineVersionId,PositionPipelineAssignmentId) VALUES(1,31,1,1);
                INSERT INTO recruitment_interviews(Id,IsStandalone,DirectClientId) VALUES(7,1,20),(8,1,21);
                INSERT INTO external_portal_subjects(Id,ClientId,CandidateId) VALUES(1,20,40),(2,21,41);
                INSERT INTO external_portal_subjects(Id,ClientId) VALUES(3,20);
                INSERT INTO form_definitions(Id,ClientId,ModuleCode) VALUES (1,20,'RECRUITMENT'),(2,20,'EMPLOYEES');
                INSERT INTO form_versions(Id,FormDefinitionId) VALUES(1,1),(2,2);
                INSERT INTO form_submissions(Id,FormVersionId,ClientId,ExternalSubjectId) VALUES (1,1,20,1),(2,2,20,3);
                INSERT INTO form_public_sessions(Id,PostingId,ExternalSubjectId) VALUES(1,1,1);
                INSERT INTO recruitment_position_pipeline_instances(Id,ClientId,PositionId) VALUES(5,20,30);
                INSERT INTO recruitment_hiring_case_advance_requests(Id,HiringCaseId,WorkflowInstanceId) VALUES(71,5,12);
                INSERT INTO workflowinstances(Id,ResourceType,ResourceId) VALUES(12,'RecruitmentPipelineTransition','HIRING_CASE:71'),(13,'Payroll','71');
                INSERT INTO workflowtasks(Id,InstanceId) VALUES(50,12),(51,13);
                INSERT INTO recruitment_offers(Id,ApplicationId,ClientId,Status) VALUES(1,31,20,'Draft');
                INSERT INTO recruitment_document_offer_render_setups(ClientId,SetupHash) VALUES(20,'a'),(21,'b');
                INSERT INTO recruitment_number_sequences(Id,ClientId,SeriesCode,LastNumber) VALUES(1,20,'CAN',3),(2,20,'CONFIG',9);
                INSERT INTO notification_queue(Id,ClientId,ResourceType,Status) VALUES (1,20,'RecruitmentOffer','Processing'),(2,21,'RecruitmentOffer','Sent');
                INSERT INTO attachment_storage_servers(id,storage_type,server_code,is_active) VALUES(1,'LocalFileSystem','API_LOCAL',0);
                INSERT INTO attachment_field_configurations(id,client_id,module_code) VALUES(1,0,'RECRUITMENT');
                INSERT INTO entity_attachments(id,public_id,client_id,storage_server_id,storage_key,entity_type,field_configuration_id,is_deleted,is_current)
                    VALUES(1,'abc',20,1,'client-20/test.pdf','CANDIDATE',1,0,1),(2,'def',21,1,'client-21/test.pdf','CANDIDATE',1,0,1),
                    (3,'orphan',20,1,'client-20/old.pdf','CANDIDATE',1,1,0);
                """);
            async Task<TalentDeletionPreview> Review() => (await cleanup.PreviewAsync(20,admin,default))!;
            Task<TalentDeletionResult> Apply(TalentDeletionPreview p) => cleanup.ApplyAsync(20,new(20,"ALPHA",p.Version),admin,default);
            var busy = await Review();
            Assert.NotEmpty(busy.Blockers);
            await Assert.ThrowsAsync<InvalidOperationException>(()=>Apply(busy));
            await db.ExecuteAsync("UPDATE notification_queue SET Status='Sent' WHERE Id=1");
            var first = await Review();
            Assert.Empty(first.Blockers);
            await db.ExecuteAsync("UPDATE recruitment_interviews SET Id=9 WHERE Id=7");
            await Assert.ThrowsAsync<InvalidOperationException>(()=>Apply(first));
            await db.ExecuteAsync("UPDATE recruitment_candidates SET EmployeeId=1 WHERE Id=40");
            Assert.NotEmpty((await Review()).Blockers);
            await db.ExecuteAsync("UPDATE recruitment_candidates SET EmployeeId=NULL WHERE Id=40");
            await db.ExecuteAsync("UPDATE entity_attachments SET storage_key='client-20/test.pdf' WHERE id=2");
            Assert.NotEmpty((await Review()).Blockers);
            await db.ExecuteAsync("UPDATE entity_attachments SET storage_key='client-21/test.pdf' WHERE id=2");
            var fresh = await Review();
            Assert.Equal(2, fresh.FileCount);
            Assert.Contains(fresh.Groups, g => g.Label == "Candidate portal identities" && g.Count == 1);
            await db.ExecuteAsync("CREATE TRIGGER fail_reset BEFORE DELETE ON recruitment_number_sequences FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='rollback test'");
            await Assert.ThrowsAsync<MySqlException>(()=>Apply(fresh));
            Assert.Equal(1,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_offers"));
            Assert.True(File.Exists(file));
            await db.ExecuteAsync("DROP TRIGGER fail_reset");
            var result = await Apply(fresh);
            Assert.Equal(2,result.FilesPending);
            Assert.True(File.Exists(file));
            await db.ExecuteAsync("UPDATE attachment_storage_servers SET is_active=1 WHERE id=1");
            var retry = await Review();
            Assert.Empty(retry.Groups);
            Assert.Equal(2,(await Apply(retry)).FilesRemoved);
            Assert.False(File.Exists(file));
            foreach (var table in new[]{"recruitment_pipeline_definitions","recruitment_pipeline_versions","recruitment_templates","employees","recruitment_number_sequences"})
                Assert.Equal(1,await db.ExecuteScalarAsync<int>($"SELECT COUNT(*) FROM {table}"));
            Assert.Equal(21,await db.ExecuteScalarAsync<int>("SELECT ClientId FROM recruitment_candidates"));
            Assert.Equal(new long[] { 2, 3 }, await db.QueryAsync<long>("SELECT Id FROM external_portal_subjects ORDER BY Id"));
            Assert.Equal(2,await db.ExecuteScalarAsync<int>("SELECT Id FROM form_submissions"));
            Assert.Equal(13,await db.ExecuteScalarAsync<int>("SELECT Id FROM workflowinstances"));
            Assert.Equal(51,await db.ExecuteScalarAsync<int>("SELECT Id FROM workflowtasks"));
            Assert.Equal(0,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM recruitment_application_scores"));
            Assert.Equal(0,await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM form_public_sessions"));
            Assert.Equal(21,await db.ExecuteScalarAsync<int>("SELECT DirectClientId FROM recruitment_interviews"));
            Assert.Equal(21,await db.ExecuteScalarAsync<int>("SELECT client_id FROM entity_attachments"));
            Assert.Equal(21,await db.ExecuteScalarAsync<int>("SELECT ClientId FROM recruitment_document_offer_render_setups"));
            Assert.Equal(0,(await Review()).FileCount);
        }
        finally
        {
            if(File.Exists(file)) File.Delete(file);
            folder.Delete();
            root.Delete();
        }
    }
}
