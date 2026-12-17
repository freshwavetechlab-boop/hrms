using System.Security.Cryptography;
using System.Text;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class CurrentOfferLetterServiceTests
{
    private static AuthUser Actor(string permission) => new()
    {
        Id = 5, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [42],
        Permissions = [permission]
    };

    [Theory]
    [InlineData("recruitment.offer.issue", true, true)]
    [InlineData("recruitment.offer.manage", true, false)]
    [InlineData("recruitment.proposal.approve", true, false)]
    [InlineData("recruitment.candidate.manage", false, false)]
    [InlineData("ess.self", false, false)]
    public void Hr_access_checks_both_source_and_client(string permission, bool pipeline, bool roster)
    {
        var actor = Actor(permission);
        Assert.Equal(pipeline, CurrentOfferLetterService.CanReadHr(actor, 42, "Offer"));
        Assert.Equal(roster, CurrentOfferLetterService.CanReadHr(actor, 42, "Roster"));
        Assert.False(CurrentOfferLetterService.CanReadHr(actor, 42, "Candidate"));
        Assert.False(CurrentOfferLetterService.CanReadHr(actor, 43, "Offer"));
        Assert.False(CurrentOfferLetterService.CanReadHr(actor, 43, "Roster"));
    }

    [Fact]
    public void Issue_permission_does_not_override_session_restrictions()
    {
        var actor = Actor("recruitment.offer.issue");
        actor.ClientId = 43;
        Assert.False(CurrentOfferLetterService.CanReadHr(actor, 42, "Offer"));
        actor.ClientId = 42;
        actor.MustChangePassword = true;
        Assert.False(CurrentOfferLetterService.CanReadHr(actor, 42, "Roster"));
        actor.MustChangePassword = false;
        actor.IsActive = false;
        Assert.False(CurrentOfferLetterService.CanReadHr(actor, 42, "Offer"));
        actor.IsActive = true;
        actor.Id = 0;
        Assert.False(CurrentOfferLetterService.CanReadHr(actor, 42, "Offer"));
    }

    [Theory]
    [InlineData("", 1, 42, null)]
    [InlineData("Candidate", 1, 42, null)]
    [InlineData("Offer", 0, 42, null)]
    [InlineData("Roster", -1, 42, null)]
    [InlineData("Roster", 1, 0, null)]
    [InlineData("Offer", 1, 42, 0)]
    [InlineData("Roster", 1, 42, -1)]
    public async Task Invalid_source_or_owner_is_rejected_before_querying(string source, long id, int client, int? employee)
    {
        Assert.Null(await CurrentOfferLetterService.ResolveAsync(null!, source, id, client, employee));
    }

    [Fact]
    public async Task Missing_candidate_offer_id_never_resolves_a_roster_document()
    {
        Assert.Null(await CurrentOfferLetterService.CandidateDocumentAsync(null!, 0, 42, 21, 30));
    }

    [Fact]
    public void Issued_layout_returns_exact_bytes_and_keeps_old_render_inputs_compatible()
    {
        var renderer = new BrandedOfferPdfService();
        var previous = FinalOfferRenderSnapshot.ForTemplate("Offer", "Original {{candidateName}}",
            new() { ["candidateName"] = "Sample" }, null);
        Assert.DoesNotContain("IssuedPdf", previous.Text);
        var bytes = previous.Render(renderer);
        var frozen = FinalOfferRenderSnapshot.ForTemplate("Contract", "Layout", [], null,
            issuedLayout: true, issuedPdf: bytes);
        Assert.Equal(bytes, frozen.Render(renderer));
        Assert.NotEqual(previous.StorageKey(70), frozen.StorageKey(70));
        Assert.Throws<InvalidDataException>(() => FinalOfferRenderSnapshot.ForTemplate("Offer", "Layout", [], null,
            issuedLayout: true, issuedPdf: [1, 2, 3]).Render(renderer));
    }

    [Fact]
    public async Task Issued_pdf_materializes_from_frozen_values_and_a_mismatched_roster_hash_is_rejected()
    {
        var values = new Dictionary<string, string> { ["candidateName"] = "Example", ["formattedCtc"] = "3,00,000" };
        var snapshot = FinalOfferRenderSnapshot.ForTemplate("Offer", "Dear {{candidateName}}, annual CTC {{formattedCtc}}.", values, null);
        var issued = snapshot.Render(new BrandedOfferPdfService());
        var content = Encoding.Latin1.GetString(issued);
        Assert.StartsWith("%PDF-", content);
        Assert.Contains("Dear Example, annual CTC 3,00,000.", content);
        values["formattedCtc"] = "6,00,000";
        Assert.Equal(issued, snapshot.Render(new BrandedOfferPdfService()));

        var hash = Convert.ToHexString(SHA256.HashData(issued)).ToLowerInvariant();
        Assert.Equal(issued, await RecruitmentDocumentRepository.MaterializeOfferPdfAsync(null!, 13, 42, issued, hash));
        var changed = issued.ToArray();
        changed[^1] ^= 1;
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            RecruitmentDocumentRepository.MaterializeOfferPdfAsync(null!, 13, 42, changed, hash));
    }
}
