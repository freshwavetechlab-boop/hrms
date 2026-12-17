using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class IrctcQuickOfferContractTests
{
    [Fact]
    public void Annual_ctc_replaces_monthly_emolument_in_the_contract_layout()
    {
        const string contract = """
            <!-- frevo-document-layout:v1 -->
            {"sections":[{"elements":[
                {"x":45,"y":150,"width":475,"height":24,"runs":[
                    {"text":"Your Total Emolument is INR "},{"text":"{{monthlyGross.money}} ({{salaryInWords}})."}
                ]},
                {"x":45,"y":180,"width":475,"height":24,"text":"Designation: {{positionTitle}}"}
            ]}],"inputs":[
                {"key":"monthlyGross","type":"money","required":true},{"key":"salaryInWords","required":true},{"key":"positionTitle","required":true}
            ]}
            """;

        var issued = LayoutDocumentPdfService.Parse(IrctcQuickOfferContract.AnnualCtcLayout(contract));
        Assert.DoesNotContain(issued.Inputs, input => input.Key != "positionTitle" && input.Required);
        Assert.True(issued.Inputs.Single(input => input.Key == "positionTitle").Required);
        Assert.Collection(issued.Sections.Single().Elements,
            salary =>
            {
                Assert.Equal("Your approved annual CTC is {{currency}} {{formattedCtc}}.", salary.Text);
                Assert.Empty(salary.Runs);
            },
            role => Assert.Equal("Designation: {{positionTitle}}", role.Text));
    }

    [Fact]
    public void Preview_identifies_missing_contract_details_and_keeps_provided_fields()
    {
        var values = new Dictionary<string, string> { ["branch"] = "Existing office", ["workState"] = "" };
        IrctcQuickOfferContract.MarkMissingPreviewDetails(values);
        Assert.Equal("Existing office", values["branch"]);
        Assert.Equal("[Designation missing]", values["positionTitle"]);
        Assert.Equal("[Work state missing]", values["workState"]);
    }

    [Fact]
    public void Existing_snapshots_keep_their_original_render_format()
    {
        var original = FinalOfferRenderSnapshot.ForTemplate("Offer", "Hello", [], null);
        var issued = FinalOfferRenderSnapshot.ForTemplate("Offer", "Hello", [], null, issuedLayout: true);

        Assert.DoesNotContain("IssuedLayout", original.Text);
        Assert.Contains("\"IssuedLayout\":true", issued.Text);
        Assert.NotEqual(original.StorageKey(70), issued.StorageKey(70));
    }
}
