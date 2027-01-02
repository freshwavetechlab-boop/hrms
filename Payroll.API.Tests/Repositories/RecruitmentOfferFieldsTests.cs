using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Services;
using PdfSharp.Pdf.IO;
using static Payroll.API.Repositories.RecruitmentTalentRepository;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentOfferFieldsTests
{
    private static OfferSource Draft() => new()
    {
        ClientId = 82, ApplicationId = 15, OfferId = 7, TemplateId = 9,
        CandidateName = "Sample Candidate", OfferNumber = "OFF-7", OfferedCtc = 312000,
        City = "Chennai", Currency = "INR"
    };

    private static RecruitmentDocumentLayout Layout() => new()
    {
        Inputs = [
            new() { Key = "candidateName", Label = "Candidate", Required = true },
            new() { Key = "offeredCtc", Label = "CTC", Type = "money", Required = true },
            new() { Key = "JoiningDate", Label = "Joining date", Type = "date", Required = true },
            new() { Key = "projectName", Label = "Name of project", Required = true },
            new() { Key = "principalInvestigator", Label = "Principal Investigator", Required = true },
            new() { Key = "workLocationCity", Label = "City of posting", Required = true, DefaultValue = "Other" },
            new() { Key = "workState", Label = "State", Required = true, DefaultValue = "Tamil Nadu" },
            new() { Key = "contractEndDate", Label = "Contract end", Type = "date", Required = true, EmptyValues = ["To update"] },
            new() { Key = "monthlyBasic", Label = "Monthly basic", Type = "money", Required = true },
            new() { Key = "hraRate", Label = "HRA rate", Type = "percent", Required = true },
            new() { Key = "monthlyGross", Label = "Gross monthly emoluments", Type = "money", Required = true },
            new() { Key = "pfWages", Label = "PF wages", Type = "number", Required = true },
            new() { Key = "professionalTax", Label = "Professional tax", Type = "money", Required = true }
        ],
        Calculations = [new() { Key = "hraAmount", Operation = "multiply", Inputs = ["monthlyBasic", "hraRate"] }]
    };

    private static OfferFields Read(OfferSource source, string version = "v1") =>
        ReadFieldValues(source, "ICMR-NIE Chennai", version, Layout().Inputs);

    private static SaveRecruitmentOffer Edit(OfferFields current, Dictionary<string, string> values) => new()
    {
        Id = current.OfferId, ApplicationId = current.ApplicationId, ExpectedOfferTemplateId = current.TemplateId,
        DocumentRevision = current.Revision, DocumentValues = values
    };

    [Theory]
    [InlineData("candidateName")]
    [InlineData("offeredCtc")]
    [InlineData("JoiningDate")]
    [InlineData("unknownField")]
    [InlineData("hraAmount")]
    public void Template_inputs_cannot_override_native_or_undeclared_fields(string key)
    {
        var current = Read(Draft());
        Assert.False(current.Values.ContainsKey(key));
        Assert.DoesNotContain(current.Fields, field => field.Key == key);
        var request = Edit(current, new() { [key] = "override" });
        Assert.Throws<InvalidOperationException>(() => ValidateFieldUpdate(current, request, out _));
    }

    [Fact]
    public void Revisions_reject_stale_writes_and_mismatched_offer_application_or_template()
    {
        var source = Draft();
        var current = Read(source);
        var edit = Edit(current, new() { ["projectName"] = "Trial" });
        Assert.Equal(current.Revision, Read(source).Revision);
        Assert.Throws<InvalidOperationException>(() => ValidateFieldUpdate(Read(source, "v2"), edit, out _));
        source.OfferedCtc++;
        Assert.Throws<InvalidOperationException>(() => ValidateFieldUpdate(Read(source), edit, out _));
        foreach (var change in new Action<SaveRecruitmentOffer>[] { r => r.Id++, r => r.ApplicationId++, r => r.ExpectedOfferTemplateId++ })
        {
            var other = Edit(current, []);
            change(other);
            Assert.Throws<InvalidOperationException>(() => ValidateFieldUpdate(current, other, out _));
        }
    }

    [Theory]
    [InlineData(83, 15, 9)]
    [InlineData(82, 16, 9)]
    [InlineData(82, 15, 10)]
    public void Never_prefill_values_from_another_client_application_or_template(int client, long application, long template)
    {
        var source = Draft();
        source.SavedJson = JsonSerializer.Serialize(new DocumentFieldSnapshot(client, application, template,
            new() { ["projectName"] = "Unrelated project", ["workLocationCity"] = "Mumbai" }));
        var fields = Read(source);
        Assert.Empty(fields.Values["projectName"]);
        Assert.Equal("Chennai", fields.Values["workLocationCity"]);
        Assert.Equal("Tamil Nadu", fields.Values["workState"]);
    }

    [Theory]
    [InlineData("contractEndDate", "31/02/2027")]
    [InlineData("monthlyBasic", "twenty thousand")]
    [InlineData("hraRate", "unknown%")]
    [InlineData("pfWages", "fifteen")]
    public void Draft_rejects_invalid_entered_values_even_when_other_fields_are_missing(string key, string raw)
    {
        var current = Read(Draft());
        var edit = Edit(current, new() { [key] = raw });
        var error = Assert.Throws<InvalidOperationException>(() => ValidateFieldUpdate(current, edit, out _));
        Assert.Contains(current.Fields.Single(f => f.Key == key).Label, error.Message);
        Assert.Empty(current.Values[key]);
    }

    [Fact]
    public void Partial_ICMR_draft_reopens_and_a_second_edit_completes_the_PDF_inputs()
    {
        var source = Draft();
        var initial = Read(source);
        Assert.Contains("Name of project", initial.Issues);
        var first = Edit(initial, new() { ["projectName"] = "  Health Study  ", ["contractEndDate"] = "To update" });
        var partial = ValidateFieldUpdate(initial, first, out var pending);
        Assert.Contains("Contract end", pending);
        Assert.DoesNotContain("Name of project", pending);
        source.SavedJson = JsonSerializer.Serialize(partial);
        var reopened = Read(source);
        Assert.Equal("Health Study", reopened.Values["projectName"]);
        Assert.Equal(pending, reopened.Issues);
        Assert.Throws<InvalidOperationException>(() => ValidateFieldUpdate(reopened, first, out _));

        var completion = Edit(reopened, new()
        {
            ["principalInvestigator"] = "Sample PI", ["workLocationCity"] = "Madurai",
            ["monthlyBasic"] = "INR 20,000/-", ["hraRate"] = "30%", ["monthlyGross"] = "26,000",
            ["contractEndDate"] = "Up to 31st March 2027", ["professionalTax"] = "0", ["pfWages"] = "15000"
        });
        source.SavedJson = JsonSerializer.Serialize(ValidateFieldUpdate(reopened, completion, out var missing));
        Assert.Empty(missing);
        var complete = Read(source);
        Assert.Empty(complete.Issues);
        var inputs = new Dictionary<string, string>(complete.Values)
        {
            ["candidateName"] = source.CandidateName, ["offeredCtc"] = "312000", ["joiningDate"] = "2027-01-01"
        };
        var prepared = LayoutDocumentPdfService.PrepareValues(Layout(), inputs, true, out var issues);
        Assert.Empty(issues);
        Assert.Equal("Health Study", prepared["projectName"]);
        Assert.Equal("Madurai", prepared["workLocationCity"]);
        Assert.Equal("2027-03-31", prepared["contractEndDate"]);
        Assert.Equal("30%", prepared["hraRate.percent"]);
        Assert.Equal("6,000", prepared["hraAmount.amount"]);
        Assert.Equal("26000", prepared["monthlyGross"]);
        Assert.Equal("0", prepared["professionalTax"]);

        var layout = Layout();
        layout.Sections.Add(new() { Flow = true, Blocks = [
            new() { Text = "{{candidateName}} - {{projectName}} - {{principalInvestigator}}" },
            new() { Text = "{{workLocationCity}} / {{contractEndDate.date}} / HRA {{hraAmount.amount}}" }
        ] });
        var body = LayoutDocumentPdfService.Marker + JsonSerializer.Serialize(layout, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        var renderer = new TemplatePdfService();
        var pdf = renderer.Create("Offer", body, inputs);
        Assert.Equal("", pdf.Error);
        Assert.NotNull(pdf.Bytes);
        using var document = PdfReader.Open(new MemoryStream(pdf.Bytes), PdfDocumentOpenMode.Import);
        Assert.Equal(1, document.PageCount);
        inputs.Remove("projectName");
        var incomplete = renderer.Create("Offer", body, inputs);
        Assert.Null(incomplete.Bytes);
        Assert.Contains("Name of project", incomplete.Error);
    }
}
