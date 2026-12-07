using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class ReportingManagerAssignmentTests
{
    [Fact]
    public void Assigning_an_employee_back_to_their_own_report_is_rejected()
    {
        var parents = new Dictionary<int,int> { [10] = 20, [20] = 30 };
        Assert.Throws<InvalidOperationException>(() => EmployeeRepository.EnsureReportingChain(10, [40, 30], parents));
        Assert.Throws<InvalidOperationException>(() => EmployeeRepository.EnsureReportingChain(10, [10], parents));
        EmployeeRepository.EnsureReportingChain(10, [40, 50], parents);
    }

    [Fact]
    public void Unrelated_historical_cycle_does_not_block_valid_assignments()
    {
        var parents = new Dictionary<int,int> { [10] = 20, [20] = 10, [30] = 40 };
        Assert.Throws<InvalidOperationException>(() => EmployeeRepository.EnsureReportingChain(10, [50], parents));
        EmployeeRepository.EnsureReportingChain(30, [50], parents);
    }
}
