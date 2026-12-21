using System.Data;
using System.Text.Json.Nodes;
using Dapper;
using Microsoft.AspNetCore.DataProtection;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public sealed partial class SalaryTemplateCreateTests
{
    [LocalWorkflowScopeDatabaseFact]
    public async Task Direct_revision_date_is_shared_and_moves_an_unchanged_template_without_rewriting_payroll()
    {
        await using var f = await Fixture.CreateAsync();
        var original = Request();
        var id = (await f.Repository.CreateClientSalaryTemplateAsync(20, original))["id"]!.GetValue<long>();
        var undated = (await f.Repository.GetSalaryTemplateRevisionDateAsync(20, id))!;
        Assert.Null(undated.EffectiveMonth);
        Assert.Null(await f.Repository.GetSalaryTemplateRevisionDateAsync(10, id));
        var december = await SaveAsync("2026-12", undated.Version);
        Assert.False((await ResolveAsync("2026-11"))["active"]!.GetValue<bool>());
        await Assert.ThrowsAsync<InvalidOperationException>(() => ReadBasicPayPreviewAsync("2026-11"));

        var november = await SaveAsync("2026-11", december.Version);
        Assert.Equal(november, await f.Repository.GetSalaryTemplateRevisionDateAsync(20, id));
        Assert.True((await ResolveAsync("2026-11"))["active"]!.GetValue<bool>());
        Assert.Empty(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(f.Db, null, 20, "2026-11"));
        await Assert.ThrowsAsync<DBConcurrencyException>(() => SaveAsync("2027-01", december.Version));
        await Assert.ThrowsAsync<InvalidOperationException>(() => SaveAsync("2026-13", november.Version));

        var january = await SaveAsync("2027-01", november.Version);
        Assert.False((await ResolveAsync("2026-12"))["active"]!.GetValue<bool>());
        Assert.True((await ResolveAsync("2027-01"))["active"]!.GetValue<bool>());
        Assert.Equal(undated, await SaveAsync(null, january.Version));
        Assert.True((await ResolveAsync("2026-11"))["active"]!.GetValue<bool>());

        var edited = Request();
        edited.Lines[0].Value = "22500";
        await f.Repository.UpdateClientSalaryTemplateAsync(20, id, new()
        {
            Expected = original, Template = edited, SaveWithoutRevision = true,
        });
        var pending = (await f.Repository.GetSalaryTemplateRevisionDateAsync(20, id))!;
        Assert.True(pending.Pending);
        Assert.False((await SaveAsync("2026-11", pending.Version)).Pending);
        Assert.Equal(original.Lines[0].Value, (await ResolveAsync("2026-10"))["lines"]![0]!["value"]!.GetValue<string>());
        Assert.Equal("22500", (await ResolveAsync("2026-11"))["lines"]![0]!["value"]!.GetValue<string>());
        Assert.Equal(original.Lines[0].Value, await ReadBasicPayPreviewAsync("2026-10"));
        Assert.Equal("22500", await ReadBasicPayPreviewAsync("2026-11"));
        Assert.Equal(12345.67m, await f.Db.ExecuteScalarAsync<decimal>("SELECT NetPay FROM payrunemployees WHERE Id=1"));

        async Task<SalaryTemplateRevisionDate> SaveAsync(string? month, string? version) =>
            (await f.Repository.UpdateSalaryTemplateRevisionDateAsync(20, id, new() { EffectiveMonth = month, ExpectedVersion = version }))!;

        async Task<JsonNode> ResolveAsync(string month)
        {
            var setup = JsonNode.Parse(await PayrollDataTableStore.GetSetupJsonAsync(f.Db, clientId: 20, payPeriod: month));
            return Assert.Single(setup!["salaryStructures"]!.AsArray(), row => row!["id"]!.GetValue<long>() == id)!;
        }

        async Task<string> ReadBasicPayPreviewAsync(string month)
        {
            var request = new PayrollSimulationRequest { ClientId = 20, TemplateId = id.ToString(), PayPeriod = month };
            PayRunRepository.UseEffectiveBasicPayTemplate(request,
                await PayrollDataTableStore.GetSetupJsonAsync(f.Db, clientId: 20, payPeriod: month));
            return request.Snapshot!.Lines[0].Value;
        }
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Backdated_salary_template_revision_replaces_December_and_preserves_the_earlier_version()
    {
        await using var f = await Fixture.CreateAsync();
        await f.Db.ExecuteAsync("""
            CREATE TABLE employees (
                Id INT PRIMARY KEY, ClientId INT, IsActive BOOLEAN, EmployeeCode VARCHAR(80),
                FirstName VARCHAR(80), LastName VARCHAR(80), WorkLocationId INT,
                AnnualCtc DECIMAL(18,2), SalaryStructureId VARCHAR(80), SalaryJson JSON, PersonalJson JSON
            );
            """);
        var expected = Request();
        var id = (await f.Repository.CreateClientSalaryTemplateAsync(20, expected))["id"]!.GetValue<long>();
        var edited = Request();
        edited.Lines[0].Value = "22500";
        const string month = "2026-12", earlierMonth = "2026-11";
        var actor = new AuthUser { Id = 1, IsActive = true, Permissions = ["settings.manage", "employees.manage"] };
        var protector = new EphemeralDataProtectionProvider().CreateProtector("salary-template-revision-test");

        var preview = await f.Repository.PreviewSalaryTemplateCtcImpactAsync(20, id, new SalaryTemplateCtcImpactRequest
        {
            Expected = expected, Template = edited, EffectiveMonth = month,
        }, actor, protector);
        Assert.NotNull(preview);
        var saved = await f.Repository.UpdateClientSalaryTemplateAsync(20, id, new SalaryTemplateUpdateRequest
        {
            Expected = expected, Template = edited, Revision = new(month, preview.ReviewToken),
        }, actor, protector);
        Assert.Equal("22500", saved?["lines"]?[0]?["value"]?.GetValue<string>());
        Assert.Empty(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(f.Db, null, 20, month));
        var earlier = Assert.Single(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(f.Db, null, 20, earlierMonth));
        Assert.Equal(expected.Lines[0].Value, earlier.Previous.Lines[0].Value);
        Assert.Equal(expected.Lines[0].Value, await ReadPayrollBasicAsync(earlierMonth));

        Assert.Contains(await f.Repository.ListSalaryTemplateDraftsAsync(20), row => row.Id == id);
        var approved = (await f.Repository.GetSalaryTemplateDraftAsync(20, id))!;
        Assert.Equal(month, approved.ApprovedEffectiveMonth);
        Assert.False(approved.Saved);
        Assert.NotNull(approved.Version);
        await Assert.ThrowsAsync<InvalidOperationException>(() => f.Repository.PreviewSalaryTemplateCtcImpactAsync(20, id, new()
        {
            Expected = edited, Template = edited, EffectiveMonth = month, DraftVersion = approved.Version,
        }, actor, protector));
        var backdatedReview = await f.Repository.PreviewSalaryTemplateCtcImpactAsync(20, id, new()
        {
            Expected = edited, Template = edited, EffectiveMonth = earlierMonth, DraftVersion = approved.Version,
        }, actor, protector);
        Assert.NotNull(backdatedReview);
        var move = new SalaryTemplateUpdateRequest
        {
            Expected = edited, Template = edited, Revision = new(earlierMonth, backdatedReview.ReviewToken, approved.Version),
        };
        var backdatedSaved = await f.Repository.UpdateClientSalaryTemplateAsync(20, id, move, actor, protector);
        Assert.Equal("22500", backdatedSaved?["lines"]?[0]?["value"]?.GetValue<string>());
        Assert.NotNull(await f.Repository.UpdateClientSalaryTemplateAsync(20, id, move, actor, protector));
        Assert.False(await f.Db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM modulesettings WHERE client_id=20 AND ModuleCode=@code)",
            new { code = $"salary.revision:{id}:{month}" }));
        Assert.True(await f.Db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM modulesettings WHERE client_id=20 AND ModuleCode=@code)",
            new { code = $"salary.revision:{id}:{earlierMonth}" }));
        Assert.Empty(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(f.Db, null, 20, earlierMonth));
        Assert.Empty(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(f.Db, null, 20, month));
        var october = Assert.Single(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(f.Db, null, 20, "2026-10"));
        Assert.Equal(expected.Lines[0].Value, october.Previous.Lines[0].Value);
        Assert.Equal(edited.Lines[0].Value, await ReadPayrollBasicAsync(earlierMonth));
        Assert.Equal(edited.Lines[0].Value, await ReadPayrollBasicAsync(month));
        Assert.Equal(expected.Lines[0].Value, await ReadPayrollBasicAsync("2026-10"));
        Assert.Equal(12345.67m, await f.Db.ExecuteScalarAsync<decimal>("SELECT NetPay FROM payrunemployees WHERE Id=1"));

        async Task<string?> ReadPayrollBasicAsync(string period)
        {
            var setup = JsonNode.Parse(await PayrollDataTableStore.GetSetupJsonAsync(f.Db, clientId: 20, payPeriod: period));
            var structure = Assert.Single(setup!["salaryStructures"]!.AsArray(), row => row!["id"]!.GetValue<long>() == id);
            Assert.True(structure!["active"]!.GetValue<bool>());
            return structure["lines"]![0]!["value"]!.GetValue<string>();
        }
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Toggle_only_edit_preserves_lines_and_waits_for_the_template_revision()
    {
        await using var f = await Fixture.CreateAsync();
        var original = await f.Repository.CreateClientSalaryTemplateAsync(20, Request());
        var id = original["id"]!.GetValue<long>();
        var edited = Request();
        edited.PfCappingEnabled = false;
        var saved = await f.Repository.UpdateClientSalaryTemplateAsync(20, id, new()
        {
            Expected = Request(), Template = edited, SaveWithoutRevision = true
        });
        Assert.False(saved!["pfCappingEnabled"]!.GetValue<bool>());
        Assert.True(JsonNode.DeepEquals(original["lines"], saved["lines"]));
        var reopened = await f.Repository.GetSalaryTemplateDraftAsync(20, id);
        Assert.False(reopened!.Expected["pfCappingEnabled"]!.GetValue<bool>());
        var effective = Assert.Single(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(f.Db, null, 20, "2026-12"));
        Assert.True(effective.Previous.PfCappingEnabled);
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Skip_saves_the_template_and_keeps_current_payroll_on_the_approved_formula()
    {
        await using var fixture = await Fixture.CreateAsync();
        var expected = Request();
        var live = await fixture.Repository.CreateClientSalaryTemplateAsync(20, expected);
        var id = live["id"]!.GetValue<long>();
        var edited = Request();
        edited.Lines[0].Value = "22500";
        var request = new SalaryTemplateUpdateRequest { Expected = expected, Template = edited, SaveWithoutRevision = true };

        var saved = await fixture.Repository.UpdateClientSalaryTemplateAsync(20, id, request);
        Assert.Equal("22500", saved?["lines"]?[0]?["value"]?.GetValue<string>());
        var reopened = await fixture.Repository.GetSalaryTemplateDraftAsync(20, id);
        Assert.NotNull(reopened?.Version);
        Assert.True(reopened!.Saved);
        Assert.True(JsonNode.DeepEquals(saved, reopened.Expected));
        Assert.True(JsonNode.DeepEquals(saved, reopened.Template));
        Assert.True(JsonNode.DeepEquals(saved, await fixture.Repository.UpdateClientSalaryTemplateAsync(20, id, request)));
        Assert.Contains(await fixture.Repository.ListSalaryTemplateDraftsAsync(20), row => row.Id == id);

        var secondEdit = Request();
        secondEdit.Lines[0].Value = "23000";
        await Assert.ThrowsAsync<DBConcurrencyException>(() => fixture.Repository.UpdateClientSalaryTemplateAsync(20, id,
            new SalaryTemplateUpdateRequest { Expected = expected, Template = secondEdit, SaveWithoutRevision = true }));
        Assert.Equal("22500", await fixture.Db.ExecuteScalarAsync<string>(
            "SELECT ValueText FROM salarystructurelines WHERE StructureId=@id AND ComponentId=@componentId",
            new { id, componentId = expected.Lines[0].ComponentId }));
        var payrollTemplate = Assert.Single(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(fixture.Db, null, 20, "2026-12"));
        Assert.Equal(expected.Lines[0].Value, payrollTemplate.Previous.Lines[0].Value);
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Revision_replaces_an_invalid_pending_baseline_and_prior_revisions_even_after_payroll()
    {
        await using var f = await Fixture.CreateAsync();
        await f.Db.ExecuteAsync("""
            CREATE TABLE employees (
                Id INT PRIMARY KEY, ClientId INT, IsActive BOOLEAN, EmployeeCode VARCHAR(80),
                FirstName VARCHAR(80), LastName VARCHAR(80), WorkLocationId INT,
                AnnualCtc DECIMAL(18,2), SalaryStructureId VARCHAR(80), SalaryJson JSON, PersonalJson JSON
            );
            CREATE TABLE employee_it0008_basic_pay (Id INT PRIMARY KEY, EmployeeId INT, ClientId INT,
                EffectiveFrom DATE, EffectiveTo DATE, SalaryStructureId VARCHAR(80), AnnualCtc DECIMAL(18,2),
                ActionType VARCHAR(80), SalaryJson JSON);
            CREATE TABLE employee_audit_trail (EmployeeId INT, InfotypeCode VARCHAR(4), ActionType VARCHAR(80),
                EffectiveFrom DATE, FieldName VARCHAR(80), NewValue VARCHAR(80) COLLATE utf8mb4_0900_ai_ci);
            CREATE TABLE worklocations (Id INT PRIMARY KEY, ClientId INT, Name VARCHAR(80), State VARCHAR(80),
                City VARCHAR(80), IsActive BOOLEAN);
            CREATE TABLE payruns (Id INT PRIMARY KEY, ClientId INT, PayPeriod VARCHAR(7), Status VARCHAR(30));
            ALTER TABLE payrunemployees ADD PayRunId INT, ADD ClientId INT, ADD EmployeeId INT, ADD IsSkipped BOOLEAN;
            INSERT INTO payruns VALUES (1,20,'2026-12','Paid'), (2,20,'2026-12','Draft');
            UPDATE payrunemployees SET PayRunId=1,ClientId=20,EmployeeId=42,IsSkipped=FALSE WHERE Id=1;
            INSERT INTO payrunemployees VALUES (2,9999,2,20,42,FALSE);
            UPDATE salarycomponents SET Priority=1 WHERE Id=1;
            UPDATE salarycomponents SET StatutoryType='PF Employee', Priority=10 WHERE Id=4;
            UPDATE salarycomponents SET StatutoryType='PF Employer', Priority=11 WHERE Id=6;
            INSERT INTO modulesettings VALUES
                (0,'payroll-pf-wage-ceilings',TRUE,'{"versions":[{"id":"limit","versionNumber":1,"effectiveFrom":"2026-01-01","monthlyWageCeiling":25000}]}'),
                (20,'salary.revision:31:2026-10',TRUE,'{}'),
                (10,'salary.revision:31:2026-10',TRUE,'{}');
            """);
        var previous = Request();
        previous.Lines[0].Value = "10000";
        previous.Lines[4].Formula = "BASIC + BASIC * 12%";
        var id = (await f.Repository.CreateClientSalaryTemplateAsync(20, previous))["id"]!.GetValue<long>();
        var older = $"salary.revision:{id}:2026-11";
        var latest = $"salary.revision:{id}:2026-12";
        var pending = $"salary.revision.pending:20:{id}";
        await f.Db.ExecuteAsync("""
            INSERT INTO employees VALUES(42,20,TRUE,'TEST-42','Sample','Employee',0,120000,@id,'{}','{}');
            INSERT INTO modulesettings VALUES (20,@older,TRUE,'{}'), (20,@latest,TRUE,'{}'), (10,@older,TRUE,'{}');
            """, new { id, older, latest });
        var draft = Request();
        draft.Lines[0].Value = "12000";
        await f.Repository.UpdateClientSalaryTemplateAsync(20, id, new()
        {
            Expected = previous, Template = draft, SaveWithoutRevision = true,
        });
        var pendingDraft = await f.Repository.GetSalaryTemplateDraftAsync(20, id);
        Assert.True(pendingDraft?.Saved);
        var actor = new AuthUser { Id = 1, IsActive = true, Permissions = ["settings.manage", "employees.manage"] };
        var protector = new EphemeralDataProtectionProvider().CreateProtector("replace-salary-revision");
        var stateBeforeReview = await f.SnapshotAsync();
        var preview = await f.Repository.PreviewSalaryTemplateCtcImpactAsync(20, id, new()
        {
            Expected = draft, Template = draft, EffectiveMonth = "2026-12", DraftVersion = pendingDraft!.Version,
        }, actor, protector);
        var affected = Assert.Single(preview!.Rows);
        Assert.Null(affected.OldNet);
        Assert.Null(affected.OldCtc);
        Assert.True(affected.NewNet > 0);
        Assert.Equal(stateBeforeReview, await f.SnapshotAsync());

        var update = new SalaryTemplateUpdateRequest
        {
            Expected = draft, Template = draft,
            Revision = new("2026-12", preview.ReviewToken, pendingDraft.Version),
        };
        Assert.NotNull(await f.Repository.UpdateClientSalaryTemplateAsync(20, id, update, actor, protector));
        Assert.NotNull(await f.Repository.UpdateClientSalaryTemplateAsync(20, id, update, actor, protector));
        Assert.Equal(new[] { latest }, await f.Db.QueryAsync<string>("""
            SELECT ModuleCode FROM modulesettings WHERE client_id=20 AND ModuleCode IN (@older,@latest,@pending)
            """, new { older, latest, pending }));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM modulesettings WHERE client_id=10 AND ModuleCode=@older", new { older }));
        Assert.Equal(1, await f.Db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM modulesettings WHERE client_id=20 AND ModuleCode='salary.revision:31:2026-10'"));
        Assert.Equal(120000m, await f.Db.ExecuteScalarAsync<decimal>("SELECT AnnualCtc FROM employees WHERE Id=42"));
        Assert.Equal(new[] { "Paid", "Draft" }, await f.Db.QueryAsync<string>("SELECT Status FROM payruns ORDER BY Id"));
        Assert.Equal(new[] { 12345.67m, 9999m }, await f.Db.QueryAsync<decimal>("SELECT NetPay FROM payrunemployees ORDER BY Id"));
        Assert.Empty(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(f.Db, null, 20, "2026-12"));
        var earlier = Assert.Single(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(f.Db, null, 20, "2026-11"));
        Assert.False(earlier.Previous.Active);
        Assert.Empty(earlier.Previous.Lines);

        var moved = Request();
        moved.Lines[0].Value = "13000";
        await f.Repository.UpdateClientSalaryTemplateAsync(20, id, new()
        {
            Expected = draft, Template = moved, SaveWithoutRevision = true,
        });
        var pendingMove = (await f.Repository.GetSalaryTemplateDraftAsync(20, id))!;
        var moveReview = await f.Repository.PreviewSalaryTemplateCtcImpactAsync(20, id, new()
        {
            Expected = moved, Template = moved, EffectiveMonth = "2026-11", DraftVersion = pendingMove.Version,
        }, actor, protector);
        var movedEmployee = Assert.Single(moveReview!.Rows);
        Assert.Null(movedEmployee.OldNet);
        Assert.Null(movedEmployee.OldCtc);
        Assert.True(movedEmployee.NewNet > 0);
        Assert.NotNull(await f.Repository.UpdateClientSalaryTemplateAsync(20, id, new()
        {
            Expected = moved, Template = moved, Revision = new("2026-11", moveReview.ReviewToken, pendingMove.Version),
        }, actor, protector));
        Assert.Equal(new[] { older }, await f.Db.QueryAsync<string>("""
            SELECT ModuleCode FROM modulesettings WHERE client_id=20 AND ModuleCode IN (@older,@latest,@pending)
            """, new { older, latest, pending }));
        Assert.False(Assert.Single(await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(f.Db, null, 20, "2026-10")).Previous.Active);
        Assert.Equal(new[] { "Paid", "Draft" }, await f.Db.QueryAsync<string>("SELECT Status FROM payruns ORDER BY Id"));
        Assert.Equal(new[] { 12345.67m, 9999m }, await f.Db.QueryAsync<decimal>("SELECT NetPay FROM payrunemployees ORDER BY Id"));
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Salary_template_edit_saves_one_formula_while_unrelated_setup_rows_are_locked()
    {
        await using var f = await Fixture.CreateAsync();
        var original = await f.Repository.CreateClientSalaryTemplateAsync(20, Request());
        var id = original["id"]!.GetValue<long>();
        await f.Db.ExecuteAsync("""
            UPDATE salarystructurelines SET SortOrder=(SortOrder+1)*10 WHERE StructureId=@id;
            INSERT INTO salarystructures(Id, ClientId, ClientRef, Name) VALUES (99, 20, '20', 'Other template for this client');
            INSERT INTO salarystructurelines(StructureId, ComponentId, ValueText) VALUES (99, '1', '5000');
            """, new { id });
        var originalOrder = (await f.Db.QueryAsync<(string Code, int SortOrder)>(
            "SELECT ComponentId, SortOrder FROM salarystructurelines WHERE StructureId=@id ORDER BY SortOrder", new { id })).ToArray();
        var otherRecords = await f.SnapshotAsync(id);
        var edit = new SalaryTemplateUpdateRequest { Expected = Request(), Template = Request() };
        edit.Template.Lines[1].Formula = "MIN(BASIC_EARNED,15000)*12%";

        var saved = await SaveWithUnrelatedRowsLocked(f, id, edit);
        Assert.NotNull(saved);
        Assert.Equal(id, saved["id"]!.GetValue<long>());
        var wanted = original.DeepClone().AsObject();
        wanted["lines"]![1]!["formula"] = edit.Template.Lines[1].Formula;
        Assert.True(JsonNode.DeepEquals(wanted, saved));
        Assert.Equal(edit.Template.Lines[1].Formula, await f.Db.ExecuteScalarAsync<string>(
            "SELECT Formula FROM salarystructurelines WHERE StructureId=@id AND ComponentId='4'", new { id }));
        Assert.Equal(originalOrder, await f.Db.QueryAsync<(string Code, int SortOrder)>(
            "SELECT ComponentId, SortOrder FROM salarystructurelines WHERE StructureId=@id ORDER BY SortOrder", new { id }));
        Assert.Equal(otherRecords, await f.SnapshotAsync(id));
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Salary_template_edit_adds_removes_and_reorders_only_target_lines_under_contention()
    {
        await using var f = await Fixture.CreateAsync();
        var id = (await f.Repository.CreateClientSalaryTemplateAsync(20, Request()))["id"]!.GetValue<long>();
        await f.Db.ExecuteAsync("UPDATE salarystructurelines SET SortOrder=(SortOrder+1)*10 WHERE StructureId=@id", new { id });
        var otherRecords = await f.SnapshotAsync(id);
        var edit = new SalaryTemplateUpdateRequest { Expected = Request(), Template = Request() };
        edit.Template.Lines.RemoveAt(3);
        edit.Template.Lines.Reverse();
        edit.Template.Lines.Add(new() { ComponentId = "2", CalculationType = "Daily Rate", Value = "700" });
        var originalIds = (await f.Db.QueryAsync<(string Code, long Id)>(
            "SELECT ComponentId, Id FROM salarystructurelines WHERE StructureId=@id", new { id })).ToDictionary(line => line.Code, line => line.Id);
        Assert.NotNull(await SaveWithUnrelatedRowsLocked(f, id, edit));
        var stored = (await f.Db.QueryAsync<(string Code, long Id)>(
            "SELECT ComponentId, Id FROM salarystructurelines WHERE StructureId=@id ORDER BY SortOrder, Id", new { id })).ToArray();
        Assert.Equal(edit.Template.Lines.Select(line => line.ComponentId), stored.Select(row => row.Code));
        Assert.All(stored.Where(row => originalIds.ContainsKey(row.Code)), row => Assert.Equal(originalIds[row.Code], row.Id));
        Assert.Equal(otherRecords, await f.SnapshotAsync(id));
    }

    private static async Task<JsonObject?> SaveWithUnrelatedRowsLocked(Fixture f, long id, SalaryTemplateUpdateRequest edit)
    {
        await using var blocker = await f.Db.BeginTransactionAsync(IsolationLevel.ReadCommitted);
        await f.Db.QueryAsync("SELECT Id FROM payrollsetups FOR UPDATE", transaction: blocker);
        await f.Db.QueryAsync("SELECT Id FROM salarystructures WHERE Id IN (31,99) FOR UPDATE", transaction: blocker);
        var otherLineIds = await f.Db.QueryAsync<long>(
            "SELECT Id FROM salarystructurelines WHERE StructureId IN (31,99)", transaction: blocker);
        await f.Db.QueryAsync("SELECT Id FROM salarystructurelines FORCE INDEX (PRIMARY) WHERE Id IN @otherLineIds FOR UPDATE",
            new { otherLineIds }, blocker);
        await f.Db.QueryAsync("SELECT Id FROM paysliptemplates FOR UPDATE", transaction: blocker);
        var saving = f.Repository.UpdateClientSalaryTemplateAsync(20, id, edit);
        var completed = await Task.WhenAny(saving, Task.Delay(TimeSpan.FromSeconds(10)));
        await blocker.RollbackAsync();
        var saved = await saving;
        Assert.True(completed == saving, "Editing the target template waited for an unrelated row lock.");
        return saved;
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Salary_template_edit_preserves_newer_edits_and_allows_a_retry_after_a_lost_response()
    {
        await using var f = await Fixture.CreateAsync();
        var id = (await f.Repository.CreateClientSalaryTemplateAsync(20, Request()))["id"]!.GetValue<long>();
        var edit = new SalaryTemplateUpdateRequest { Expected = Request(), Template = Request() };
        edit.Template.Lines[0].Value = "22000";
        var saved = await f.Repository.UpdateClientSalaryTemplateAsync(20, id, edit);
        Assert.NotNull(saved);
        var afterSave = await f.SnapshotAsync();
        var retry = await f.Repository.UpdateClientSalaryTemplateAsync(20, id, edit);
        Assert.True(JsonNode.DeepEquals(saved, retry));
        edit.Template.Lines[0].Value = "24000";
        await Assert.ThrowsAsync<DBConcurrencyException>(() => f.Repository.UpdateClientSalaryTemplateAsync(20, id, edit));
        Assert.Equal(afterSave, await f.SnapshotAsync());
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Salary_template_edit_rejects_one_of_two_simultaneous_edits_to_the_same_version()
    {
        await using var f = await Fixture.CreateAsync();
        var id = (await f.Repository.CreateClientSalaryTemplateAsync(20, Request()))["id"]!.GetValue<long>();
        async Task<bool> SaveValue(string value)
        {
            var edit = new SalaryTemplateUpdateRequest { Expected = Request(), Template = Request() };
            edit.Template.Lines[0].Value = value;
            try { return await f.Repository.UpdateClientSalaryTemplateAsync(20, id, edit) is not null; }
            catch (DBConcurrencyException) { return false; }
        }
        var saved = await Task.WhenAll(SaveValue("21000"), SaveValue("24000"));
        Assert.Single(saved, succeeded => succeeded);
        Assert.Equal(saved[0] ? "21000" : "24000", await f.Db.ExecuteScalarAsync<string>(
            "SELECT ValueText FROM salarystructurelines WHERE StructureId=@id AND ComponentId='1'", new { id }));
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Salary_template_edit_rolls_back_its_header_and_lines_if_writing_a_new_line_fails()
    {
        await using var f = await Fixture.CreateAsync();
        var id = (await f.Repository.CreateClientSalaryTemplateAsync(20, Request()))["id"]!.GetValue<long>();
        var edit = new SalaryTemplateUpdateRequest { Expected = Request(), Template = Request() };
        edit.Template.Name = "Updated name";
        edit.Template.Lines[0].Value = "21000";
        edit.Template.Lines.Add(new() { ComponentId = "2", CalculationType = "Daily Rate", Value = "700" });
        await f.Db.ExecuteAsync("""
            CREATE TRIGGER reject_added_line BEFORE INSERT ON salarystructurelines FOR EACH ROW
            BEGIN IF NEW.ComponentId='2' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Injected line failure'; END IF; END
            """);
        var before = await f.SnapshotAsync();
        var failure = await Assert.ThrowsAsync<MySqlException>(() => f.Repository.UpdateClientSalaryTemplateAsync(20, id, edit));
        Assert.Contains("Injected line failure", failure.Message);
        Assert.Equal(before, await f.SnapshotAsync());
    }

    [LocalWorkflowScopeDatabaseFact]
    public async Task Salary_template_edit_enforces_ownership_validates_edits_and_preserves_managed_templates()
    {
        await using var f = await Fixture.CreateAsync();
        var id = (await f.Repository.CreateClientSalaryTemplateAsync(20, Request()))["id"]!.GetValue<long>();
        var edit = new SalaryTemplateUpdateRequest { Expected = Request(), Template = Request() };
        edit.Template.Name = "Edited monthly template";
        var before = await f.SnapshotAsync();
        Assert.Null(await f.Repository.UpdateClientSalaryTemplateAsync(10, id, edit));
        Assert.Null(await f.Repository.UpdateClientSalaryTemplateAsync(20, 987654, edit));
        edit.Template.Lines.Add(edit.Template.Lines[0]);
        await Assert.ThrowsAsync<InvalidOperationException>(() => f.Repository.UpdateClientSalaryTemplateAsync(20, id, edit));
        Assert.Equal(before, await f.SnapshotAsync());
        edit.Template.Lines.RemoveAt(edit.Template.Lines.Count - 1);

        await f.Db.ExecuteAsync("UPDATE salarystructures SET ClientRef='20,10' WHERE Id=@id", new { id });
        before = await f.SnapshotAsync();
        Assert.Null(await f.Repository.UpdateClientSalaryTemplateAsync(20, id, edit));
        Assert.Equal(before, await f.SnapshotAsync());

        await f.Db.ExecuteAsync("""
            UPDATE salarystructures SET ClientRef='20' WHERE Id=@id;
            INSERT INTO modulesettings VALUES (20,CONCAT('named-input-t:',@id),TRUE,JSON_OBJECT('fixture','protected'));
            """, new { id });
        before = await f.SnapshotAsync();
        await Assert.ThrowsAsync<DBConcurrencyException>(() => f.Repository.UpdateClientSalaryTemplateAsync(20, id, edit));
        Assert.Equal(before, await f.SnapshotAsync());
    }
}
