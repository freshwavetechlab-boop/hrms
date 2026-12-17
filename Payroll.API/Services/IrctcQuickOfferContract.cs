using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class IrctcQuickOfferContract
{
    internal const string TemplateCode = "IRCTC_FIXED_TERM_MONTHLY_PAY_OPTIONAL";
    internal const string DefaultQuickTemplateCode = "QUICK_ANNUAL_OFFER_V1";
    internal const string Designation = "offerDesignation";
    internal const string WorkState = "offerWorkState";
    internal const string RegionalOffice = "offerRegionalOffice";

    internal static Task<long?> FindReplacementAsync(MySqlConnection db, int clientId, long? templateId = null) =>
        db.ExecuteScalarAsync<long?>("""
            SELECT contract.Id FROM recruitment_templates contract
            WHERE contract.ClientId=@ClientId AND contract.TemplateCode=@ContractCode
              AND contract.TemplateType='Offer Letter'
              AND (@TemplateId IS NULL OR EXISTS(
                  SELECT 1 FROM recruitment_templates currentTemplate
                  WHERE currentTemplate.Id=@TemplateId AND currentTemplate.ClientId=@ClientId
                    AND currentTemplate.TemplateCode=@QuickCode))
            """, new { ClientId = clientId, ContractCode = TemplateCode, QuickCode = DefaultQuickTemplateCode, TemplateId = templateId });

    internal static void MarkMissingPreviewDetails(Dictionary<string, string> values)
    {
        foreach (var (key, label) in new[] { ("positionTitle", "Designation"), ("branch", "Regional office"), ("workState", "Work state") })
            if (string.IsNullOrWhiteSpace(values.GetValueOrDefault(key))) values[key] = $"[{label} missing]";
    }

    internal static string AnnualCtcLayout(string body)
    {
        var layout = LayoutDocumentPdfService.Parse(body);
        var text = layout.Header.Cast<DocumentText>().Concat(layout.Footer)
            .Concat(layout.Sections.SelectMany(section => section.Elements.Cast<DocumentText>()
                .Concat(section.Blocks).Concat(section.Blocks.SelectMany(block => block.Rows.SelectMany(row => row)))));
        var paragraph = text.SingleOrDefault(item => item.Text.Contains("{{monthlyGross.money}}", StringComparison.Ordinal)
            || item.Runs.Any(run => run.Text.Contains("{{monthlyGross.money}}", StringComparison.Ordinal)));
        var wording = paragraph is null ? "" : (paragraph.Runs.Count > 0 ? string.Concat(paragraph.Runs.Select(run => run.Text)) : paragraph.Text).Trim();
        if (paragraph is null || !wording.StartsWith("Your Total Emolument ", StringComparison.OrdinalIgnoreCase)
            || !wording.Contains("{{salaryInWords}}", StringComparison.Ordinal))
            throw new InvalidOperationException("Review the salary paragraph in the IRCTC offer template.");
        paragraph.Runs.Clear();
        paragraph.Text = "Your approved annual CTC is {{currency}} {{formattedCtc}}.";
        foreach (var input in layout.Inputs.Where(input => input.Key is "monthlyGross" or "salaryInWords"))
            input.Required = false;
        return LayoutDocumentPdfService.Marker + JsonSerializer.Serialize(layout, new JsonSerializerOptions(JsonSerializerDefaults.Web));
    }
}
