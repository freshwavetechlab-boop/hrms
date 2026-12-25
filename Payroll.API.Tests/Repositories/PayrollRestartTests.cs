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

    [Theory]
    [InlineData("Draft", true)]
    [InlineData("Failed", true)]
    [InlineData("AwaitingProcessing", true)]
    [InlineData("Pending Approval", true)]
    [InlineData("Queued", false)]
    [InlineData("Processing", false)]
    [InlineData("Approved", false)]
    [InlineData("Completed", false)]
    [InlineData("Partially Paid", false)]
    [InlineData("Paid", false)]
    public void Hard_delete_allows_unapproved_saved_runs_and_protects_active_or_final_runs(string status, bool deletable)
    {
        Assert.Equal(deletable, PayRunRepository.CanHardDeletePayrollStatus(status));
    }
}
