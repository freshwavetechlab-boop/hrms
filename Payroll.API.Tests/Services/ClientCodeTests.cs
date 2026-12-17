using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Services;

public class ClientCodeTests
{
    [Theory]
    [InlineData("North Grid Distribution Ltd", "NORTH_GRID_DISTRIBUTION_LTD")]
    [InlineData("  Wind & Solar Services  ", "WIND_SOLAR_SERVICES")]
    public void ClientNameGeneratesUppercaseCode(string name, string expected) =>
        Assert.Equal(expected, OrganizationRepository.ClientCodeFromName(name));

    [Theory]
    [InlineData("NORTHGRID")]
    [InlineData("north grid")]
    [InlineData("NORTH_GRID")]
    public void NewClientsCannotReuseAFormattedVariant(string code)
    {
        Client[] clients = [new() { Id = 1, Code = "NORTH GRID", IsActive = false }];
        Assert.True(OrganizationRepository.ClientCodeConflicts(clients, 0, code));
        Assert.True(OrganizationRepository.ClientCodeConflicts(clients, 2, code));
    }

    [Fact]
    public void LegacyDuplicateCanBeEditedOrMovedToUnusedCode()
    {
        Client[] clients = [new() { Id = 1, Code = "NORTH GRID" }, new() { Id = 2, Code = "NORTHGRID" }];
        Assert.False(OrganizationRepository.ClientCodeConflicts(clients, 1, "NORTH GRID"));
        Assert.False(OrganizationRepository.ClientCodeConflicts(clients, 1, "NORTH_GRID_LTD"));
        Assert.True(OrganizationRepository.ClientCodeConflicts(clients, 1, "NORTHGRID"));
        Assert.True(OrganizationRepository.ClientCodeConflicts(clients, 0, "NORTHGRID"));
    }
}
