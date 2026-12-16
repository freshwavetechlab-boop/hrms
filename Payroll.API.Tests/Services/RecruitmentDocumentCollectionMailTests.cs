using Microsoft.Extensions.Configuration;
using System.Security.Cryptography;
using System.Text;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class RecruitmentDocumentCollectionMailTests
{
    private static IConfiguration Config(string? url) => new ConfigurationBuilder()
        .AddInMemoryCollection(new Dictionary<string, string?> { ["PublicPortal:BaseUrl"] = url }).Build();

    [Fact]
    public void UploadLinkUsesConfiguredPortalAndOpaqueTokenOnly()
    {
        Assert.Equal("https://careers.example.invalid/candidate-documents/opaque_token-19", RecruitmentDocumentCollectionMail.BuildUploadUrl(Config("https://careers.example.invalid/"), "opaque_token-19"));
        Assert.Equal("http://127.0.0.1:5207/candidate-documents/local", RecruitmentDocumentCollectionMail.BuildUploadUrl(Config("http://127.0.0.1:5207"), "local"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("javascript:alert(1)")]
    [InlineData("http://external.example.invalid")]
    [InlineData("https://user:password@example.invalid")]
    [InlineData("https://example.invalid/?redirect=other")]
    [InlineData("https://example.invalid/#fragment")]
    public void UploadLinkRejectsMissingOrUnsafePortal(string? portal)
        => Assert.Throws<InvalidOperationException>(() => RecruitmentDocumentCollectionMail.BuildUploadUrl(Config(portal), "opaque-token"));

    [Theory]
    [InlineData("")]
    [InlineData("../../candidate")]
    [InlineData("token\" onclick=\"bad")]
    [InlineData("token?email=person@example.invalid")]
    public void UploadLinkRejectsNonOpaqueTokens(string token)
        => Assert.Throws<InvalidOperationException>(() => RecruitmentDocumentCollectionMail.BuildUploadUrl(Config("https://example.invalid"), token));

    [Fact]
    public void MailContainsDirectNoLoginLinkAndSingleSubmissionInstruction()
    {
        var body = RecruitmentDocumentCollectionMail.AppendUploadLink("<p>Offer attached.</p>", "https://example.invalid/candidate-documents/token");
        Assert.StartsWith("<p>Offer attached.</p>", body);
        Assert.Contains("href=\"https://example.invalid/candidate-documents/token\"", body);
        Assert.Contains("No login is required", body);
        Assert.Contains("Already submitted", body);
        Assert.Throws<InvalidOperationException>(() => RecruitmentDocumentCollectionMail.AppendUploadLink("", "javascript:alert(1)"));
    }

    [Fact]
    public void Combined_mail_replaces_the_separate_offer_and_document_links()
    {
        var template = $"<p>Offer attached.</p><a class='offer' href='{RecruitmentDocumentCollectionMail.OfferLinkPlaceholder}'>Review and respond</a>"
            + "<p><a href=\"https://example.invalid/candidate-documents/old\">Upload joining documents</a></p>";
        var body = RecruitmentDocumentCollectionMail.AppendCombinedOfferLink(template, "https://example.invalid/candidate-documents/combined");
        Assert.Single(System.Text.RegularExpressions.Regex.Matches(body, "href="));
        Assert.Contains("href=\"https://example.invalid/candidate-documents/combined\"", body);
        Assert.Contains("Offer attached.", body);
        Assert.DoesNotContain("/old", body);
    }

    [Fact]
    public void Joining_mail_contains_only_the_stable_ess_link_and_otp_instructions()
    {
        var template = "<a href='https://careers.example.invalid/candidate-action/old'>Respond</a>"
            + "<a href='https://careers.example.invalid/candidate-documents/old'>Upload</a>";
        var body = RecruitmentDocumentCollectionMail.AppendCombinedOfferLink(template, RecruitmentDocumentCollectionMail.JoiningUrl);
        Assert.Single(System.Text.RegularExpressions.Regex.Matches(body, "href="));
        Assert.Contains("href=\"https://gad-ess.frevo.co.in/joining-documents\"", body);
        Assert.Contains("one-time code", body);
    }

    [Fact]
    public void A_legacy_redirect_can_only_select_the_exact_link_sent_with_the_offer()
    {
        var original = "offer-" + new string('A', 120);
        var different = "offer-" + new string('B', 120);
        var html = $"<a href=\"https://hrms.example.test/candidate-documents/{original}\">Review offer</a>";
        string Digest(string token) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(token))).ToLowerInvariant();
        Assert.True(RecruitmentDocumentCollectionRepository.MatchesDeliveredLink(html, Digest(original)));
        Assert.False(RecruitmentDocumentCollectionRepository.MatchesDeliveredLink(html, Digest(different)));
        Assert.False(RecruitmentDocumentCollectionRepository.MatchesDeliveredLink($"<div>{original}</div>", Digest(original)));
    }
}
