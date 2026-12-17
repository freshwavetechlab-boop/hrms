using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

public sealed class RecruitmentRosterTemplatePreviewTests
{
    private readonly RecruitmentDocumentRepository repository = new(new ConfigurationBuilder().Build(), null!, new());
    private static AuthUser Issuer() => new()
    {
        Id = 7, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [55],
        Permissions = ["recruitment.offer.issue"]
    };

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public async Task Invalid_selection_must_not_fall_back_to_the_saved_offer(int templateId)
    {
        var error = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            repository.PreviewCurrentOfferAsync(55, 11, false, null, Issuer(), templateId));
        Assert.Contains("offer letter layout", error.Message);
    }

    [Fact]
    public async Task Selecting_another_layout_does_not_extend_client_or_issue_access()
    {
        var user = Issuer();
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            repository.PreviewCurrentOfferAsync(56, 11, false, null, user, 21));
        user.Permissions = ["recruitment.candidate.manage"];
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            repository.PreviewCurrentOfferAsync(55, 11, false, null, user, 21));
    }

    [Fact]
    public async Task Pipeline_preview_rejects_wrong_client_and_missing_selection_before_loading_an_offer()
    {
        var offers = new RecruitmentTalentRepository(new ConfigurationBuilder().Build(), null!, null!, null!, null!,
            null!, new(), new(), null!, null!, null!, null!);
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() =>
            offers.PreviewOfferTemplateAsync(56, 11, 21, Issuer(), CancellationToken.None));
        var (bytes, error) = await offers.PreviewOfferTemplateAsync(55, 11, 0, Issuer(), CancellationToken.None);
        Assert.Null(bytes);
        Assert.Contains("Select an offer template", error);
    }
}
