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
                {"key":"monthlyGross","type":"money"},{"key":"salaryInWords"},{"key":"positionTitle","required":true}
            ]}
            """;

        var issued = LayoutDocumentPdfService.Parse(IrctcQuickOfferContract.AnnualCtcLayout(contract));
        Assert.Collection(issued.Sections.Single().Elements,
            salary =>
            {
                Assert.Equal("Your approved annual CTC is {{currency}} {{formattedCtc}}.", salary.Text);
                Assert.Empty(salary.Runs);
            },
            role => Assert.Equal("Designation: {{positionTitle}}", role.Text));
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
