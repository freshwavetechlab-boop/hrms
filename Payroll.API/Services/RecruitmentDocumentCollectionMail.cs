using System.Net;
using System.Text.RegularExpressions;

namespace Payroll.API.Services;

public static class RecruitmentDocumentCollectionMail
{
    internal const string OfferLinkPlaceholder = "__CANDIDATE_OFFER_LINK__";
    internal const string JoiningUrl = EmployeeProfileCompletionService.EssUrl + "joining-documents";

    public static string BuildUploadUrl(IConfiguration configuration, string token)
    {
        if (string.IsNullOrWhiteSpace(token) || token.Length > 400 || token.Any(c => !char.IsAsciiLetterOrDigit(c) && c is not '-' and not '_'))
            throw new InvalidOperationException("The document upload link is unavailable.");
        var configured = configuration["PublicPortal:BaseUrl"]?.Trim();
        if (!Uri.TryCreate(configured, UriKind.Absolute, out var portal)
            || (portal.Scheme != Uri.UriSchemeHttps && !(portal.Scheme == Uri.UriSchemeHttp && portal.IsLoopback))
            || !string.IsNullOrEmpty(portal.UserInfo) || !string.IsNullOrEmpty(portal.Query) || !string.IsNullOrEmpty(portal.Fragment))
            throw new InvalidOperationException("Configure the public portal HTTPS address before sending document upload links.");
        return portal.AbsoluteUri.TrimEnd('/') + "/candidate-documents/" + Uri.EscapeDataString(token);
    }

    public static string AppendUploadLink(string body, string url)
    {
        var link = EncodePublicLink(url);
        return body + "<p>Please upload your requested joining documents using the link below. No login is required. Enter this email address and submit all documents together once.</p>"
            + "<p><a href=\"" + link + "\">Upload joining documents</a></p>"
            + "<p>After submission, this link will show Already submitted.</p>";
    }

    internal static string AppendCombinedOfferLink(string body, string url)
    {
        var link = EncodePublicLink(url);
        var content = Regex.Replace(body, "<a\\b[^>]*?\\bhref\\s*=\\s*(?<quote>[\"']?)(?<url>[^\\s\"'<>]+)\\k<quote>[^>]*>.*?</a\\s*>", match =>
        {
            var target = WebUtility.HtmlDecode(match.Groups["url"].Value);
            return target.Contains(OfferLinkPlaceholder, StringComparison.OrdinalIgnoreCase)
                || target.Contains("/candidate-action/", StringComparison.OrdinalIgnoreCase)
                || target.Contains("/candidate-documents/", StringComparison.OrdinalIgnoreCase)
                || target.Contains("/joining-documents", StringComparison.OrdinalIgnoreCase) ? "" : match.Value;
        }, RegexOptions.IgnoreCase | RegexOptions.Singleline, TimeSpan.FromSeconds(1)).Replace(OfferLinkPlaceholder, "", StringComparison.OrdinalIgnoreCase);
        return content + $"<p>Sign in with the email address that received this offer. We will send you a one-time code to review your offer, upload joining documents and submit your response.</p><p><a href=\"{link}\">Review offer and upload joining documents</a></p>";
    }

    private static string EncodePublicLink(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var link)
            || (link.Scheme != Uri.UriSchemeHttps && !(link.Scheme == Uri.UriSchemeHttp && link.IsLoopback))
            || !string.IsNullOrEmpty(link.UserInfo))
            throw new InvalidOperationException("The document upload link is unavailable.");
        return WebUtility.HtmlEncode(url);
    }
}
