using MySqlConnector;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public class ClientBillingFinalMasterFieldTests
{
    [Fact]
    public async Task Unknown_or_unselected_headings_and_empty_employee_scopes_do_not_read_any_master_values()
    {
        // No connection is opened. Any accidental broad SELECT fails this test.
        await using var db = new MySqlConnection();
        foreach (var choice in new string[][] { [], ["Additional note"], ["PersonalJson", "PaymentJson", "e.AnnualCtc"] })
            Assert.Empty(await ReportingRepository.ReadFinalMasterFieldsAsync(db, null!, 7, [101], choice));
        Assert.Empty(await ReportingRepository.ReadFinalMasterFieldsAsync(db, null!, 7, [], ["Aadhaar"]));
    }
}
