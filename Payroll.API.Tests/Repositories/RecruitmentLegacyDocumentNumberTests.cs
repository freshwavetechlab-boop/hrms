using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentLegacyDocumentNumberTests
{
    [Theory]
    [InlineData("Resume / CV")]
    [InlineData("Previous appointment letter")]
    [InlineData("References")]
    public void Unnumbered_uploads_only_show_number_fields_when_configured(string label)
    {
        var field = new AttachmentFieldConfiguration { FieldLabel = label, IsRequired = true };
        Assert.Equal("Hidden", RecruitmentDocumentCollectionRepository.DefaultNumberMode(field));
        Assert.Equal("Hidden", RecruitmentDocumentCollectionRepository.LegacyNumberMode(field));
        field.RequiresDocumentNumber = true;
        Assert.Equal("Required", RecruitmentDocumentCollectionRepository.LegacyNumberMode(field));
        Assert.Equal("Required", RecruitmentDocumentCollectionRepository.DefaultNumberMode(field));
        field.RequiresDocumentNumber = false;
        field.OfferDocumentNumberMode = "Optional";
        Assert.Equal("Optional", RecruitmentDocumentCollectionRepository.DefaultNumberMode(field));
        field.OfferDocumentNumberMode = null;
        field.DocumentNumberLabel = "Reference ID";
        Assert.Equal("Optional", RecruitmentDocumentCollectionRepository.LegacyNumberMode(field));
    }

    [Theory]
    [InlineData(false, null, "Optional")]
    [InlineData(false, "Optional", "Optional")]
    [InlineData(false, "Required", "Optional")]
    [InlineData(false, "Hidden", "Hidden")]
    [InlineData(true, null, "Required")]
    [InlineData(true, "Optional", "Required")]
    public void Missing_number_mode_preserves_the_original_master_requirement(bool required, string? currentDefault, string expected)
    {
        var field = new AttachmentFieldConfiguration { RequiresDocumentNumber = required, OfferDocumentNumberMode = currentDefault };
        Assert.Equal(expected, RecruitmentDocumentCollectionRepository.LegacyNumberMode(field));
    }
}
