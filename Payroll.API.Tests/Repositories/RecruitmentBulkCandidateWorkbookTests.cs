using Payroll.API.Models;
using Payroll.API.Repositories;
using static Payroll.API.Repositories.RecruitmentTalentRepository;

namespace Payroll.API.Tests.Repositories;

public class RecruitmentBulkCandidateWorkbookTests
{
    [Fact]
    public void Promoted_talent_pool_application_keeps_the_shared_profile_read_only()
    {
        var shared = new BulkApplicationRow { ClientId = 0, ApplicationClientId = 82, FirstName = "Sample ",
            PositionId = 7, ApplicationCode = "APP-7", PositionCode = "RS", StageName = "Offer", CurrentCtc = 350000 };
        var workbook = BuildBulkCandidateTemplate([shared], null, [], false);
        Assert.Equal("APP-7", Assert.Single(workbook.Records)["applicationCode"]);
        var incoming = new SaveRecruitmentCandidate { ClientId = 82, FirstName = "Sample", CurrentCtc = 350000 };
        Assert.True(UnchangedCandidateProfile(shared, incoming));
        incoming.Email = "another@example.invalid";
        Assert.False(UnchangedCandidateProfile(shared, incoming));
    }

    [Fact]
    public void Unfiltered_export_includes_unposted_manual_applications_and_preserves_other_jobs_for_the_same_person()
    {
        var export = BuildBulkCandidateTemplate([
            new() { Id = 7, ApplicationCode = "APP-1", PositionId = 21, PositionCode = "LAB", PositionTitle = "Researcher",
                JobLocation = "Chennai", FirstName = "Sample", StageName = "Offer", OfferedCtc = 720000,
                ProposedJoiningDate = new DateTime(2027, 1, 8), EmployeeDetails = """{"grade":"A","district":"South"}""" },
            new() { Id = 7, ApplicationCode = "APP-2", PositionId = 22, PositionCode = "OPS", JobPostingId = 300, StageName = "Checking" },
            new() { Id = 8, ApplicationCode = "APP-3", PositionId = 22, PositionCode = "OPS", JobPostingId = 301, StageName = "Interview" }
        ], null, [], false);

        Assert.Equal(["LAB", "OPS"], export.Jobs.Select(job => job.Code));
        Assert.Equal("Researcher", export.Jobs[0].Title);
        Assert.Equal("Chennai", export.Jobs[0].Location);
        Assert.Equal(["Checking", "Interview"], export.Jobs[1].Stages);
        Assert.Equal(["APP-1", "APP-2", "APP-3"], export.Records.Select(row => row["applicationCode"]));
        var manual = export.Records[0];
        Assert.Equal("LAB", manual["job"]);
        Assert.Equal("Sample", manual["firstName"]);
        Assert.Equal("Offer", manual["status"]);
        Assert.Equal("720000", manual["annualCtc"]);
        Assert.Equal("08-01-2027", manual["joining"]);
        Assert.Equal("South", manual["district"]);
        Assert.Equal("A", manual["grade"]);
    }

    [Fact]
    public void Empty_client_has_no_fictitious_jobs_and_selected_posting_retains_its_label()
    {
        var empty = BuildBulkCandidateTemplate([], null, [], false);
        Assert.Empty(empty.Jobs);
        Assert.Empty(empty.Records);
        var selected = BuildBulkCandidateTemplate([], [new() { PositionId = 1, PositionCode = "A", PublicTitle = "QA" }], [], true);
        Assert.Equal("QA", Assert.Single(selected.Jobs).Title);
        Assert.True(selected.IrctcContract);
        Assert.Empty(selected.Records);
    }

    [Fact]
    public void Update_mode_never_falls_back_to_intake_even_with_blank_code_or_old_client_flag()
    {
        var batch = new RecruitmentQuickCandidateBatch([], [new(2, new() { ["applicationCode"] = "" })], [], Intake: new(Guid.NewGuid()));
        Assert.False(IsBulkCandidateUpdate(batch));
        Assert.True(IsBulkCandidateUpdate(batch with { UpdateExisting = true }));
        batch.Rows.Add(new(3, new() { ["applicationCode"] = "APP-1" }));
        Assert.True(IsBulkCandidateUpdate(batch));
    }

    [Fact]
    public void Unchanged_profile_does_not_insert_empty_metadata_or_overwrite_imported_score()
    {
        var manual = new BulkApplicationRow { DisplayedScore = 89 };
        Assert.False(HasBulkDetailsChanges(manual, null, new() { ["grade"] = "" }));
        Assert.True(HasBulkDetailsChanges(manual, 82, []));
        var prior = new BulkApplicationRow { ImportedScore = 78, EmployeeDetails = """{"grade":"A","custom":"keep"}""" };
        Assert.False(HasBulkDetailsChanges(prior, 78, new() { ["grade"] = "A" }));
        Assert.True(HasBulkDetailsChanges(prior, 78, new() { ["grade"] = "" }));
    }

    [Fact]
    public void Shared_candidate_can_have_different_roles_and_terms_but_no_conflicting_profile_edits()
    {
        var first = new RecruitmentQuickBulkRow(2, new() { ["job"] = "OPS", ["firstName"] = "Same", ["annualCtc"] = "300000" });
        var second = new RecruitmentQuickBulkRow(3, new() { ["job"] = "LAB", ["firstName"] = "Same", ["annualCtc"] = "400000" });
        Assert.True(SameBulkProfile(first, second));
        second.Cells["location"] = "New city";
        Assert.False(SameBulkProfile(first, second));
    }
}
