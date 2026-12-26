using Payroll.API.Repositories;
using Payroll.API.Models;
using static Payroll.API.Repositories.EmployeeRepository;

namespace Payroll.API.Tests.Repositories;

public sealed class EmployeeImportMasterTests
{
    private static readonly ImportMasterAccess Admin = new(1, true, true, true);

    [Fact]
    public void ExistingLabelsAreNotNewMasterRequestsOrApprovalsForOtherRows()
    {
        List<List<string>> rows = [
            ["Employee Code", "Employee ID", "Department", "Designation", "Employee Grade", "Employee Type", "Skill Category", "Active"],
            ["SYN-01", "11", "Old department", "Old role", "Old grade", "Legacy", "Skilled", " false "],
            ["SYN-02", "12", "Old department", "New role", "", "", "", "TRUE"],
            ["SYN-03", "", "Old department", "Old role", "", "", "", "TRUE"]
        ];
        List<Employee> existing = [
            new() { Id = 11, ClientId = 7, EmployeeCode = "SYN-01", Department = "Old department", Designation = "Old role",
                Grade = "Old grade", IsActive = true, PersonalDetails = new() { EmploymentType = "Legacy", SkillCategory = "Skilled" } },
            new() { Id = 12, ClientId = 7, EmployeeCode = "SYN-02", Department = "Other", Designation = "Other", IsActive = true }
        ];
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = rows });
        PrepareBasicEmployeeHeaders(workbook);
        var reviews = BuildImportIdentityPreflightRows(workbook, "upsert", existing);
        var owners = MatchedMasterOwners(7, "upsert", existing, reviews);
        Assert.Equal(2, owners.Count);
        Assert.Empty(MatchedMasterOwners(8, "update", existing, reviews));
        Assert.Empty(MatchedMasterOwners(7, "insert", existing, reviews));
        Assert.Empty(MatchedMasterOwners(7, "update", existing, [reviews[0] with { MatchStatus = "IdentityConflict" }]));
        var plan = new ImportMasterPlan(Admin, "");
        var catalog = new List<ImportMasterEntry> { new(31, 7, "Designation", "Old role", false, "") };
        var groups = ResolveImportMasters(7, rows, [2, 3, 4], catalog, plan, owners)!.Groups;
        Assert.Equal(3, groups.Count);
        Assert.Equal(new[] { 3, 4 }, groups.Single(g => g.Field == "Department").Rows);
        Assert.Equal(new[] { 4 }, groups.Single(g => g.Value == "Old role").Rows);
        Assert.All(groups, group => Assert.DoesNotContain(2, group.Rows));
        Assert.Empty(plan.Approved);
        CheckEmployeeUploadRows(rows, existing, reviews, [new("Designation", "Old role", false)], [], "upsert", owners);
        Assert.Empty(reviews[0].BlockingReasons);
        Assert.True(Assert.Single(reviews[0].Changes).PayrollImpact);
        Assert.NotEmpty(reviews[2].BlockingReasons);
    }

    [Fact]
    public void RepeatedInactiveAndNewValuesNeedOneDecisionEachAndOnlyForThisClient()
    {
        List<List<string>> rows = [["Designation", "Department", "Employee Category"]];
        rows.AddRange(Enumerable.Range(1, 400).Select(i => new List<string>
            { i % 2 == 0 ? "Assistant Gardener" : " assistant gardener ", "Gardens", "Skilled" }));
        List<ImportMasterEntry> catalog = [
            new(1, 7, "Designation", "Assistant Gardener", false, ""),
            new(2, 8, "Designation", "Assistant Gardener", true, ""),
            new(3, 8, "Department", "Gardens", true, ""),
            new(4, 0, "Designation", "Gardener", true, ""),
            new(5, 0, "Designation", "Assistant Gardener", false, "")
        ];
        var numbers = Enumerable.Range(2, 400);
        var plan = new ImportMasterPlan(Admin, "");
        var review = ResolveImportMasters(7, rows, numbers, catalog, plan)!;
        Assert.Empty(plan.Approved);
        Assert.Equal(2, review.Groups.Count);
        Assert.Equal("Gardener", Assert.Single(review.Options).Value);
        var inactive = Assert.Single(review.Groups, g => g.Kind == "inactive");
        Assert.False(inactive.Shared);
        Assert.Equal(400, inactive.Rows.Count);
        Assert.Equal(0, inactive.Column);
        Assert.Equal("Department", Assert.Single(review.Groups, g => g.Kind == "new").Field);
        var confirmed = new ImportMasterPlan(Admin, string.Join(',', review.Groups.Select(g => g.Key)));
        Assert.Null(ResolveImportMasters(7, rows, numbers, catalog, confirmed));
        Assert.Equal(2, confirmed.Approved.Count);
        Assert.Equal(1, confirmed.Find("Designation", "assistant gardener")!.Id);
        Assert.Equal(0, confirmed.Find("Department", "Gardens")!.Id);
        Assert.False(catalog[0].IsActive);
    }

    [Fact]
    public void WrongScopeStaleKeysAndMissingPermissionsCannotActivateMasters()
    {
        List<List<string>> rows = [["Grade"], ["G1"]];
        ImportMasterEntry global = new(5, 0, "Employee Grade", "G1", false, "");
        var scoped = new ImportMasterPlan(new(2, true, true, false), global.Key);
        var issue = Assert.Single(ResolveImportMasters(7, rows, [2], [global], scoped)!.Groups);
        Assert.True(issue.Shared);
        Assert.False(issue.CanSave);
        Assert.Empty(scoped.Approved);
        var local = global with { ClientId = 7 };
        var denied = new ImportMasterPlan(new(3, false, true, false), local.Key);
        Assert.False(Assert.Single(ResolveImportMasters(7, rows, [2], [local], denied)!.Groups).CanSave);
        var stale = new ImportMasterPlan(Admin, global.Key);
        Assert.NotNull(ResolveImportMasters(7, rows, [2], [local], stale));
        Assert.NotNull(ResolveImportMasters(7, rows, [2], [global with { Id = 6 }], stale));
        Assert.Empty(stale.Approved);
        Assert.Null(ResolveImportMasters(7, rows, [2], [global, local with { IsActive = true }], stale));
        Assert.Empty(stale.Approved);
    }

    [Fact]
    public void LocationNameNeedsUniqueIdAndMappedLocationMustBelongToClient()
    {
        List<List<string>> rows = [["Work Location", "Work Location Id"], ["Depot", ""], ["Depot", "2"],
            ["Depot", "99"], ["Old", ""], ["Old", "3"], ["Old", "1"], ["Branch", ""]];
        List<ImportMasterEntry> catalog = [new(1, 7, "Work Location", "Depot", true, "East"),
            new(2, 7, "Work Location", "Depot", true, "West"), new(3, 7, "Work Location", "Old", false, ""),
            new(99, 8, "Work Location", "Depot", true, "Another client")];
        var plan = new ImportMasterPlan(new(1, false, true, false), "");
        var review = ResolveImportMasters(7, rows, Enumerable.Range(2, 7), catalog, plan)!;
        Assert.Equal(2, review.Options.Count);
        Assert.Equal(2, Assert.Single(Assert.Single(review.Groups, g => g.Kind == "ambiguous").Rows));
        Assert.Equal(2, review.Groups.Count(g => g.Kind == "invalidId"));
        var inactive = Assert.Single(review.Groups, g => g.Kind == "inactive");
        Assert.True(inactive.CanSave);
        Assert.Equal([5, 6], inactive.Rows);
        Assert.Equal(1, inactive.IdColumn);
        var approved = new ImportMasterPlan(plan.Access, inactive.Key);
        Assert.Null(ResolveImportMasters(7, rows, [5, 6], catalog, approved));
        Assert.Equal(3, Assert.Single(approved.Approved).Id);
        Assert.Single(review.Groups, g => g.Kind == "new" && g.Value == "Branch");
    }

    [Fact]
    public void ApprovalSurvivesEmployeeReviewButRemovedRowsAreNotReapproved()
    {
        var item = new ImportMasterEntry(1, 7, "Designation", "Gardener", false, "");
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] =
            [["Employee Code", "First Name", "Designation"], ["TEST1", "First", "Gardener"], ["TEST2", "Second", ""]] })
            { MasterPlan = new(Admin, item.Key) };
        var rows = workbook.Sheets["Employees"];
        Assert.Null(ResolveImportMasters(7, rows, [2, 3], [item], workbook.MasterPlan));
        var reviews = BuildImportIdentityPreflightRows(workbook, "insert", []);
        var result = ApplyImportReviewDecisions(workbook, new(Guid.NewGuid(), 2, true, false, reviews, DateTime.UtcNow.AddMinutes(5)), "[]");
        Assert.Null(result.Error);
        Assert.Equal(item, Assert.Single(result.Workbook!.MasterPlan!.Approved));
        var later = new ImportMasterPlan(Admin, item.Key);
        Assert.Null(ResolveImportMasters(7, rows, [3], [item], later));
        Assert.Empty(later.Approved);
    }
}
