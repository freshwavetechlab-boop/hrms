using System.Text.Json;
using System.Text.Json.Nodes;
using Dapper;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public sealed class PayslipDesignLegacySettingsTests
{
    [LocalWorkflowScopeDatabaseFact]
    public async Task Hard_delete_rechecks_the_preview_and_removes_only_the_reviewed_duplicate()
    {
        await using var f = await Fixture.CreateAsync();
        await f.Db.ExecuteAsync("""
            INSERT INTO clients VALUES (72,TRUE);
            INSERT INTO paysliptemplates(Id,ClientId,ClientRef,Name,Active)
            VALUES (301,72,'72','Standard Payslip',TRUE),(302,72,'72','Standard Payslip',TRUE);
            """);
        var repo = f.PresentationRepository();
        var actor = new AuthUser { Id = 11, IsActive = true, ClientId = 72, Permissions = ["settings.manage"] };
        var evidence = await f.WitnessAsync(exceptRetiredIds: true);
        var preview = await repo.DeletePreviewAsync(301, 72, actor);
        Assert.Empty(preview.Blockers);
        await f.Db.ExecuteAsync("UPDATE paysliptemplates SET Name='Renamed duplicate' WHERE Id=301");
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            repo.HardDeleteAsync(301, new(72, preview.PreviewToken, false), actor));
        Assert.Equal(2, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM paysliptemplates WHERE ClientId=72"));

        preview = await repo.DeletePreviewAsync(301, 72, actor);
        await repo.HardDeleteAsync(301, new(72, preview.PreviewToken, false), actor);
        Assert.Equal(new long[] { 302 }, await f.Db.QueryAsync<long>("SELECT Id FROM paysliptemplates WHERE ClientId=72"));
        Assert.True(await f.Db.ExecuteScalarAsync<bool>("SELECT Active FROM paysliptemplates WHERE Id=302"));
        Assert.Equal(evidence, await f.WitnessAsync(exceptRetiredIds: true));
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Client_admin_cannot_preview_a_global_template_for_hard_delete()
    {
        await using var f = await Fixture.CreateAsync();
        var repo = f.PresentationRepository();
        var actor = new AuthUser { Id = 10, IsActive = true, ClientId = 10, Permissions = ["settings.manage"] };
        await f.Db.ExecuteAsync("INSERT INTO paysliptemplates(Id,ClientId,Name,Active) VALUES(305,0,'Global standard',TRUE)");
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repo.DeletePreviewAsync(305, 0, actor));
        Assert.True(await f.Db.ExecuteScalarAsync<bool>("SELECT Active FROM paysliptemplates WHERE Id=305"));
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Deleting_a_design_requires_confirmation_of_its_own_field_mappings()
    {
        await using var f = await Fixture.CreateAsync();
        await f.Db.ExecuteAsync("""
            INSERT INTO clients VALUES (72,TRUE);
            INSERT INTO paysliptemplates(Id,ClientId,ClientRef,Name,Theme,Active)
            VALUES (303,72,'72','Test mapping','Excel Payslip',FALSE);
            """);
        var repo = f.PresentationRepository();
        var actor = new AuthUser { Id = 11, IsActive = true, ClientId = 72, Permissions = ["settings.manage"] };
        var design = new PayslipDesignProfile { TemplateId = 303, ClientId = 72, Fields = [new() { Label = "Basic", Kind = "earning", NativeCode = "BASIC" }] };
        await f.AddProtectedSettingAsync(72, "payslip.design:303", design);
        const string ownedReceipt = "payslip.design.request:10000000000000000000000000000001";
        const string otherReceipt = "payslip.design.request:10000000000000000000000000000002";
        await f.AddProtectedSettingAsync(72, ownedReceipt, new { templateId = 303, requestHash = new string('a', 64) });
        await f.AddProtectedSettingAsync(72, otherReceipt, new { templateId = 304, requestHash = new string('b', 64) });

        var preview = await repo.DeletePreviewAsync(303, 72, actor);
        Assert.True(preview.HasMappings);
        Assert.Equal(1, preview.MappingCount);
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            repo.HardDeleteAsync(303, new(72, preview.PreviewToken, false), actor));
        Assert.Equal(3, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM modulesettings WHERE client_id=72"));
        await repo.HardDeleteAsync(303, new(72, preview.PreviewToken, true), actor);
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM paysliptemplates WHERE Id=303"));
        Assert.Equal(new[] { otherReceipt }, await f.Db.QueryAsync<string>(
            "SELECT ModuleCode FROM modulesettings WHERE client_id=72 AND ModuleCode LIKE 'payslip.design%'"));
    }

    [Fact]
    public void Reviewed_design_identity_tracks_ordered_mappings_periods_and_precision_independently_of_edit_receipts()
    {
        var profile = new PayslipDesignProfile
        {
            ClientId = 10, TemplateId = 101, SourceBatchId = "batch", SourceHash = "source",
            PayPeriods = ["2026-08", "2026-07"], Fields = [new() { SourceColumn = 0, Label = "Basic", NativeCode = "BASIC" }]
        };
        var original = PayslipDesignRepository.ProfileConfiguration(profile);
        profile.TemplateId = 103; profile.RequestId = "copy"; profile.ReviewedBy = 2;
        profile.PayPeriods.Reverse();
        Assert.Equal(original, PayslipDesignRepository.ProfileConfiguration(profile));
        profile.AmountDecimalPlaces = 2;
        Assert.NotEqual(original, PayslipDesignRepository.ProfileConfiguration(profile));
        profile.AmountDecimalPlaces = 0;
        profile.Fields[0].Visible = false;
        Assert.NotEqual(original, PayslipDesignRepository.ProfileConfiguration(profile));
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Editing_an_older_presentation_can_activate_it_without_changing_another_client_or_its_saved_profiles()
    {
        await using var f = await Fixture.CreateAsync();
        var repo = f.PresentationRepository();
        var actor = new AuthUser { Id = 1, IsActive = true, ClientId = 10, Permissions = ["settings.manage"] };
        var template = await f.Db.QuerySingleAsync<PayslipDesignTemplate>("SELECT * FROM paysliptemplates WHERE Id=101");
        var witness = await f.WitnessAsync();
        template.Name = "  mANAGED    one ";
        var duplicate = await Assert.ThrowsAsync<InvalidOperationException>(() => repo.SavePresentationAsync(template, actor));
        Assert.Equal(PayslipDesignRepository.DuplicateTemplateName, duplicate.Message);
        Assert.True(await f.Db.ExecuteScalarAsync<bool>("SELECT Active FROM paysliptemplates WHERE Id=999"));
        template.Name = "Foreign legacy"; // the other client may use this name
        await repo.SavePresentationAsync(template, actor);
        Assert.Equal(new long[] { 101 }, await f.Db.QueryAsync<long>("SELECT Id FROM paysliptemplates WHERE ClientId=10 AND Active=TRUE"));
        Assert.True(await f.Db.ExecuteScalarAsync<bool>("SELECT Active FROM paysliptemplates WHERE Id=201"));
        Assert.Equal(witness, await f.WitnessAsync());
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Whole_setup_rejects_new_identical_layout_even_under_a_different_name()
    {
        await using var f = await Fixture.CreateAsync();
        var before = await f.TemplateSnapshotAsync();
        var copy = JsonNode.Parse(Payload(Row(101,10,"One")))!.AsObject();
        var rows = copy["payslipTemplates"]!.AsArray();
        var second = rows[0]!.DeepClone();
        second["id"] = 103; second["name"] = "One copy";
        rows.Add(second);
        var duplicate = await Assert.ThrowsAsync<InvalidOperationException>(() => PayrollDataTableStore.SaveSetupJsonAsync(f.Db,copy.ToJsonString()));
        Assert.Equal(PayslipDesignRepository.DuplicatePresentation, duplicate.Message);
        Assert.Equal(before, await f.TemplateSnapshotAsync());
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Stale_global_settings_preserve_atomic_designs_and_keep_ordinary_template_CRUD()
    {
        await using var f = await Fixture.CreateAsync();
        var protectedBefore = await f.ReservedSnapshotAsync();
        var witness = await f.WitnessAsync();
        await PayrollDataTableStore.SaveSetupJsonAsync(f.Db, Payload(
            Row(101,10,"Renamed legacy"), Row(103,10,"New legacy"),
            Row(1999,64,"Stale managed name", "Classic", false)));
        Assert.Equal(protectedBefore, await f.ReservedSnapshotAsync());
        Assert.Equal("Renamed legacy", await f.Db.ExecuteScalarAsync<string>("SELECT Name FROM paysliptemplates WHERE Id=101"));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM paysliptemplates WHERE Id=103"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM paysliptemplates WHERE Id IN(102,201)"));
        Assert.Equal(witness, await f.WitnessAsync());
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Selected_client_settings_preserve_managed_and_foreign_rows_while_editing_ordinary_rows()
    {
        await using var f = await Fixture.CreateAsync();
        var protectedBefore = await f.ReservedSnapshotAsync();
        var foreignBefore = await f.Db.ExecuteScalarAsync<string>("SELECT CONCAT(Name,'|',Theme,'|',Active) FROM paysliptemplates WHERE Id=201");
        await using (var tx = await f.Db.BeginTransactionAsync())
        {
            var after = JsonNode.Parse(Payload(Row(103,10,"New scoped legacy"), Row(999,10,"Stale managed name","Modern",false)))!.AsObject();
            await PayrollDataTableStore.SaveSelectedClientSetupJsonAsync(f.Db,tx,10,new(),after);
            await tx.CommitAsync();
        }
        Assert.Equal(protectedBefore, await f.ReservedSnapshotAsync());
        Assert.Equal(foreignBefore, await f.Db.ExecuteScalarAsync<string>("SELECT CONCAT(Name,'|',Theme,'|',Active) FROM paysliptemplates WHERE Id=201"));
        Assert.Equal(0, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM paysliptemplates WHERE Id IN(101,102)"));
        Assert.Equal(10, await f.Db.ExecuteScalarAsync<int>("SELECT ClientId FROM paysliptemplates WHERE Id=103"));

        await using var badTx = await f.Db.BeginTransactionAsync();
        var forged = JsonNode.Parse(Payload(Row(201,10,"Foreign reparent")))!.AsObject();
        await Assert.ThrowsAsync<InvalidOperationException>(() => PayrollDataTableStore.SaveSelectedClientSetupJsonAsync(f.Db,badTx,10,new(),forged));
        await badTx.RollbackAsync();
        Assert.Equal(64, await f.Db.ExecuteScalarAsync<int>("SELECT ClientId FROM paysliptemplates WHERE Id=201"));
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Legacy_settings_cannot_create_convert_or_reuse_a_managed_or_foreign_profile_ID()
    {
        await using var f = await Fixture.CreateAsync();
        var before = await f.TemplateSnapshotAsync();
        await f.Db.ExecuteAsync("INSERT INTO modulesettings VALUES(64,'payslip.design:7000',TRUE,JSON_OBJECT('fixture','orphan'))");
        foreach(var invalid in new[] {
            Row(9000,10,"Unreviewed new design","Excel Payslip"), Row(101,10,"Unreviewed conversion","Excel Payslip"),
            Row(999,64,"Foreign managed ID","Classic"), Row(7000,10,"Foreign orphan ID","Classic") })
        {
            await Assert.ThrowsAsync<InvalidOperationException>(() => PayrollDataTableStore.SaveSetupJsonAsync(f.Db,Payload(invalid)));
            Assert.Equal(before, await f.TemplateSnapshotAsync());
        }
        // A foreign profile cannot become a valid reservation for this row, but
        // the corruption also must not block an unrelated scoped client's CRUD.
        await f.Db.ExecuteAsync("INSERT INTO modulesettings VALUES(10,'payslip.design:201',TRUE,JSON_OBJECT('fixture','foreign'))");
        await Assert.ThrowsAsync<InvalidOperationException>(() => PayrollDataTableStore.SaveSetupJsonAsync(f.Db,Payload(Row(101,10,"Do not save"))));
        Assert.Equal(before, await f.TemplateSnapshotAsync());
        await using var tx = await f.Db.BeginTransactionAsync();
        await PayrollDataTableStore.SaveSelectedClientSetupJsonAsync(f.Db,tx,10,new(),JsonNode.Parse(Payload(Row(101,10,"Scoped edit"),Row(102,10,"Legacy two")))!.AsObject());
        await tx.CommitAsync();
        Assert.Equal("Scoped edit",await f.Db.ExecuteScalarAsync<string>("SELECT Name FROM paysliptemplates WHERE Id=101"));
        Assert.Equal(64,await f.Db.ExecuteScalarAsync<int>("SELECT ClientId FROM paysliptemplates WHERE Id=201"));
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Concurrent_atomic_insert_commits_before_stale_legacy_save_without_being_deleted()
    {
        await using var f = await Fixture.CreateAsync();
        await using var atomic = await f.OpenAsync();
        await using var tx = await atomic.BeginTransactionAsync();
        // Match the atomic designer's lock order without invoking live sources.
        await atomic.ExecuteScalarAsync<int>("SELECT Id FROM clients WHERE Id=10 FOR UPDATE",transaction:tx);
        await atomic.ExecuteScalarAsync<string>("SELECT Id FROM excel_payslip_batches WHERE Id='fixture' FOR UPDATE",transaction:tx);
        await atomic.ExecuteAsync("INSERT INTO paysliptemplates(Id,ClientId,ClientRef,Name,Theme) VALUES(9000,10,'10','Concurrent design','Excel Payslip'); INSERT INTO modulesettings VALUES(10,'payslip.design:9000',TRUE,JSON_OBJECT('fixture','concurrent'))",transaction:tx);
        await using var legacy = await f.OpenAsync();
        var connectionId = await legacy.ExecuteScalarAsync<long>("SELECT CONNECTION_ID()");
        var save = PayrollDataTableStore.SaveSetupJsonAsync(legacy,Payload(Row(101,10,"Legacy edit")));
        await using var observer = await f.OpenAsync();
        try { await f.WaitForLockAsync(connectionId,observer); }
        finally { await tx.CommitAsync(); }
        await save.WaitAsync(TimeSpan.FromSeconds(10));
        Assert.Equal("Concurrent design",await f.Db.ExecuteScalarAsync<string>("SELECT Name FROM paysliptemplates WHERE Id=9000"));
        Assert.Equal(1,await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM modulesettings WHERE client_id=10 AND ModuleCode='payslip.design:9000'"));
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Legacy_template_lock_does_not_take_client_lock_and_deadlock_atomic_edit()
    {
        await using var f = await Fixture.CreateAsync();
        await using var legacyTx = await f.Db.BeginTransactionAsync();
        await PayrollDataTableStore.SaveSelectedClientSetupJsonAsync(f.Db,legacyTx,10,new(),JsonNode.Parse(Payload(Row(101,10,"Legacy edit"),Row(102,10,"Legacy two")))!.AsObject());
        await using var atomic = await f.OpenAsync();
        var connectionId = await atomic.ExecuteScalarAsync<long>("SELECT CONNECTION_ID()");
        await using var atomicTx = await atomic.BeginTransactionAsync();
        // These locks complete while the legacy transaction holds templates.
        await atomic.ExecuteScalarAsync<int>("SELECT Id FROM clients WHERE Id=10 FOR UPDATE",transaction:atomicTx).WaitAsync(TimeSpan.FromSeconds(3));
        await atomic.ExecuteScalarAsync<string>("SELECT Id FROM excel_payslip_batches WHERE Id='fixture' FOR UPDATE",transaction:atomicTx).WaitAsync(TimeSpan.FromSeconds(3));
        var edit = atomic.ExecuteAsync("UPDATE paysliptemplates SET Active=FALSE,Note='Atomic deactivation' WHERE Id=999 AND ClientId=10",transaction:atomicTx);
        await using var observer = await f.OpenAsync();
        try { await f.WaitForLockAsync(connectionId,observer); }
        finally { await legacyTx.CommitAsync(); }
        await edit.WaitAsync(TimeSpan.FromSeconds(10));
        await atomicTx.CommitAsync();
        Assert.False(await f.Db.ExecuteScalarAsync<bool>("SELECT Active FROM paysliptemplates WHERE Id=999"));
        Assert.Equal("Atomic deactivation",await f.Db.ExecuteScalarAsync<string>("SELECT Note FROM paysliptemplates WHERE Id=999"));
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Legacy_bootstrap_without_module_settings_keeps_normal_CRUD_and_reserves_the_new_theme()
    {
        await using var f = await Fixture.CreateAsync();
        await f.Db.ExecuteAsync("DROP TABLE modulesettings");
        await PayrollDataTableStore.SaveSetupJsonAsync(f.Db,Payload(Row(101,10,"Legacy bootstrap edit"),Row(103,10,"Legacy bootstrap new")));
        Assert.Equal("Legacy bootstrap edit",await f.Db.ExecuteScalarAsync<string>("SELECT Name FROM paysliptemplates WHERE Id=101"));
        Assert.Equal(1,await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM paysliptemplates WHERE Id=103"));
        Assert.Equal(2,await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM paysliptemplates WHERE Id IN(999,1999) AND Theme='Excel Payslip'"));
    }

    private static object Row(long id,int client,string name,string theme="Classic",bool active=true) => new
    { id,clientId=client.ToString(System.Globalization.CultureInfo.InvariantCulture),name,theme,showLogo=false,showClient=false,showYtd=false,showBank=false,note=$"Stale legacy footer {id}",active };
    private static string Payload(params object[] rows) => JsonSerializer.Serialize(new { payslipTemplates=rows });

    private sealed class Fixture(MySqlConnection root,MySqlConnection db,string name,string connection) : IAsyncDisposable
    {
        internal MySqlConnection Db { get; }=db;
        private IConfiguration Config { get; } = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["ConnectionStrings:Default"] = connection,
                ["IntegrationCredentialEncryption:MasterKey"] = "synthetic-payslip-master-test"
            }).Build();
        private PortableIntegrationCredentialProtector Protector() => new(Config, new EphemeralDataProtectionProvider(),
            NullLogger<PortableIntegrationCredentialProtector>.Instance);
        internal PayslipDesignRepository PresentationRepository() => new(Config, Protector(), new());
        internal async Task AddProtectedSettingAsync(int clientId, string code, object item)
        {
            var payload = Protector().ProtectPayslipDesign(JsonSerializer.Serialize(item, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
            await Db.ExecuteAsync("""
                INSERT INTO modulesettings(client_id,ModuleCode,IsEnabled,SettingsJson) VALUES(@clientId,@code,TRUE,JSON_OBJECT('value',@payload))
                """, new { clientId, code, payload });
        }
        internal static async Task<Fixture> CreateAsync()
        {
            var target=new MySqlConnectionStringBuilder(Environment.GetEnvironmentVariable("FREVO_WORKFLOW_SCOPE_TEST_DB")??throw new InvalidOperationException("Owned loopback fixture required."));
            Assert.Contains(target.Server,new[]{"localhost","127.0.0.1","::1"});Assert.Equal(33331u,target.Port);target.Database="";
            var root=new MySqlConnection(target.ConnectionString);await root.OpenAsync();
            Assert.Equal("frevo-workflow-scope-test-20261114",await root.ExecuteScalarAsync<string>("SELECT @@hostname"));
            var name="hrms_design_legacy_test_"+Guid.NewGuid().ToString("N");
            await root.ExecuteAsync($"CREATE DATABASE `{name}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");target.Database=name;
            var db=new MySqlConnection(target.ConnectionString);await db.OpenAsync();
            await db.ExecuteAsync("""
CREATE TABLE paysliptemplates(Id BIGINT PRIMARY KEY,ClientId INT NOT NULL,ClientRef VARCHAR(200) DEFAULT '',Name VARCHAR(200) NOT NULL,Theme VARCHAR(80) DEFAULT 'Classic',ShowLogo BOOLEAN DEFAULT TRUE,ShowClient BOOLEAN DEFAULT TRUE,ShowYtd BOOLEAN DEFAULT FALSE,ShowBank BOOLEAN DEFAULT TRUE,Note VARCHAR(500) DEFAULT '',Active BOOLEAN DEFAULT TRUE);
CREATE TABLE modulesettings(client_id INT NOT NULL,ModuleCode VARCHAR(120) NOT NULL,IsEnabled BOOLEAN,SettingsJson JSON,PRIMARY KEY(client_id,ModuleCode));
CREATE TABLE payrollsetups(Id INT PRIMARY KEY AUTO_INCREMENT,SetupJson JSON);
CREATE TABLE clients(Id INT PRIMARY KEY,IsActive BOOLEAN);INSERT INTO clients VALUES(10,TRUE),(64,TRUE);
CREATE TABLE excel_payslip_batches(Id VARCHAR(80) PRIMARY KEY,SourceJson JSON);INSERT INTO excel_payslip_batches VALUES('fixture',JSON_OBJECT('unchanged','source salary'));
CREATE TABLE payrunemployees(Id INT PRIMARY KEY,NetPay DECIMAL(18,2));INSERT INTO payrunemployees VALUES(1,12345.67);
INSERT INTO paysliptemplates(Id,ClientId,ClientRef,Name,Theme,Note) VALUES(101,10,'10','Legacy one','Classic','Legacy'),(102,10,'10','Legacy two','Modern','Legacy'),(201,64,'64','Foreign legacy','Classic','Foreign'),(999,10,'10','Managed one','Excel Payslip','Reviewed one'),(1999,64,'64','Managed two','Excel Payslip','Reviewed two'),(2000,64,'64','Profile bound old theme','Classic','Protected profile');
INSERT INTO modulesettings VALUES(10,'payslip.design:999',TRUE,JSON_OBJECT('fixture','one')),(64,'payslip.design:1999',TRUE,JSON_OBJECT('fixture','two')),(64,'PAYSLIP.DESIGN:2000',TRUE,JSON_OBJECT('fixture','old theme'));
""");
            return new(root,db,name,target.ConnectionString);
        }
        internal async Task<MySqlConnection> OpenAsync(){var result=new MySqlConnection(connection);await result.OpenAsync();await result.ExecuteAsync("SET SESSION innodb_lock_wait_timeout=10");return result;}
        internal async Task<string> TemplateSnapshotAsync()=>JsonSerializer.Serialize(await Db.QueryAsync("SELECT * FROM paysliptemplates ORDER BY Id"));
        internal async Task<string> ReservedSnapshotAsync()=>JsonSerializer.Serialize(await Db.QueryAsync("SELECT * FROM paysliptemplates WHERE Id IN(999,1999,2000) ORDER BY Id"));
        internal async Task<string> WitnessAsync(bool exceptRetiredIds = false)=>JsonSerializer.Serialize(new { source=await Db.ExecuteScalarAsync<string>("SELECT CAST(SourceJson AS CHAR) FROM excel_payslip_batches WHERE Id='fixture'"),salary=await Db.ExecuteScalarAsync<decimal>("SELECT NetPay FROM payrunemployees WHERE Id=1"),profiles=await Db.QueryAsync("SELECT * FROM modulesettings WHERE @exceptRetiredIds=FALSE OR ModuleCode NOT LIKE 'payslip.retired:%' ORDER BY client_id,ModuleCode", new { exceptRetiredIds }) });
        internal async Task WaitForLockAsync(long id,MySqlConnection? observer=null)
        {
            var db=observer??Db;
            for(var attempt=0;attempt<200;attempt++)
            {
                if(await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.innodb_trx WHERE trx_mysql_thread_id=@Id AND trx_state='LOCK WAIT'",new{Id=id})>0)return;
                await Task.Delay(25);
            }
            throw new InvalidOperationException("The intended concurrent template lock was not observed: "+JsonSerializer.Serialize(await db.QueryAsync("SELECT trx_mysql_thread_id,trx_state,trx_query FROM information_schema.innodb_trx")));
        }
        public async ValueTask DisposeAsync()
        {
            await Db.DisposeAsync();MySqlConnection.ClearAllPools();Assert.Matches("^hrms_design_legacy_test_[a-f0-9]{32}$",name);
            await root.ExecuteAsync($"DROP DATABASE `{name}`");await root.DisposeAsync();
        }
    }
}
