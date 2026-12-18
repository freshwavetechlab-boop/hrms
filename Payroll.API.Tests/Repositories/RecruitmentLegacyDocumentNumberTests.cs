using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentLegacyDocumentNumberTests
{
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
