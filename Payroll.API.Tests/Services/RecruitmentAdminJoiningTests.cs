using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Http;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class RecruitmentAdminJoiningTests
{
    private static AuthUser Admin() => new() { Id = 42, IsActive = true, Roles = ["super_admin"] };

    [Fact]
    public void Only_an_active_unrestricted_superadmin_can_open_the_document_form()
    {
        Assert.True(RecruitmentAdminJoiningEndpoints.Allowed(Admin()));
        foreach (var change in new Action<AuthUser>[]
        {
            user => user.Id = 0, user => user.IsActive = false, user => user.MustChangePassword = true,
            user => user.ClientId = 5, user => user.ClientAccessMode = "Selected", user => user.ClientAccessMode = "Other",
            user => { user.Roles = ["admin"]; user.Permissions = ["settings.manage", "security.manage", "recruitment.manage"]; },
        })
        {
            var actor = Admin();
            change(actor);
            Assert.False(RecruitmentAdminJoiningEndpoints.Allowed(actor));
        }
    }

    [Fact]
    public void A_single_hash_is_required_even_when_an_offer_id_is_known()
    {
        var hash = new string('a', 64);
        Assert.True(RecruitmentAdminJoiningEndpoints.ValidSelector(hash, "", null));
        Assert.True(RecruitmentAdminJoiningEndpoints.ValidSelector("", hash, 31));
        Assert.False(RecruitmentAdminJoiningEndpoints.ValidSelector(hash, hash, 31));
        Assert.False(RecruitmentAdminJoiningEndpoints.ValidSelector("", "", 31));
        Assert.False(RecruitmentAdminJoiningEndpoints.ValidSelector(hash, "", 0));
        Assert.False(RecruitmentAdminJoiningEndpoints.ValidSelector(hash[..63], "", 31));
        Assert.False(RecruitmentAdminJoiningEndpoints.ValidSelector("", new string('z', 64), 31));
    }

    [Fact]
    public async Task Admin_upload_rejects_decisions_and_mismatched_targets_before_using_storage()
    {
        var repo = new RecruitmentDocumentCollectionRepository(null!, null!, new EphemeralDataProtectionProvider());
        var scope = new RecruitmentDocumentCollectionRepository.AdminJoiningScope(Admin(), 1, 2, 3, 4, 5,
            "test@example.invalid", "docs", "action", "link");
        Task<RecruitmentDocumentCollectionResult?> Submit(PublicRecruitmentDocumentMetadata body, long id = 2,
            string email = "test@example.invalid") => repo.SubmitByHashAsync("docs", id, "action", email, body,
                new FormFileCollection(), "", "", default, null, scope);
        Assert.Null(await Submit(new(), id: 3));
        Assert.Null(await Submit(new(), email: "other@example.invalid"));
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Submit(new() { AcceptOffer = true }));
        await Assert.ThrowsAsync<RecruitmentDocumentCollectionValidationException>(() => Submit(new() { OfferValues = [new()] }));
        scope.Actor.Roles.Clear();
        Assert.Null(await Submit(new()));
    }
}
