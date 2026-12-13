using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public class PayrollRestartTests
{
    [Theory]
    [InlineData("Draft", true)]
    [InlineData("Failed", true)]
    [InlineData("Pending Approval", true)]
    [InlineData("Approved", false)]
    [InlineData("Partially Paid", false)]
    [InlineData("Paid", false)]
    [InlineData("Restarted", false)]
    public void Only_unapproved_attempts_can_be_removed_by_restart(string status, bool restartable)
    {
        Assert.Equal(restartable, PayRunRepository.CanRestartPayrollStatus(status));
    }
}
