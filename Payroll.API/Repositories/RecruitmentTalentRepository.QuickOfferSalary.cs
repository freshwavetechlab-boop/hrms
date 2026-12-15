using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    private const string QuickOfferSalaryAudit = "Q offer salary template";
    private sealed record QuickOfferSalary(long TemplateId, decimal AnnualCtc, List<RecruitmentRosterSalaryLine> Lines);

    private static async Task<QuickOfferSalary?> PrepareQuickOfferSalaryAsync(MySqlConnection db, int clientId, SaveRecruitmentOffer request)
    {
        if (request.QuickSalaryTemplateId is null) return null;
        if (request.QuickSalaryTemplateId == 0) return new(0, request.OfferedCtc, []);
        var amounts = request.QuickSalaryAmounts;
        if (request.QuickSalaryTemplateId < 0 || amounts is not { Count: > 0 and <= 100 }
            || amounts.Any(pair => pair.Value < 0 || pair.Value > 999999999999.99m || decimal.Round(pair.Value, 2) != pair.Value))
            throw new InvalidOperationException("Choose a salary template with valid monthly component amounts.");
        await EmployeeRepository.ValidateSalaryTemplateAssignmentAsync(db, new Employee
        {
            ClientId = clientId, SalaryStructureId = request.QuickSalaryTemplateId.Value.ToString(CultureInfo.InvariantCulture)
        }, null);
        var components = await db.QueryAsync<RecruitmentRosterSalaryComponent>(@"
SELECT DISTINCT CAST(component.Id AS CHAR) Id,component.Code,component.Name,component.Category
FROM salarystructurelines line
JOIN salarycomponents component ON CAST(component.Id AS CHAR)=line.ComponentId AND component.Active=TRUE
WHERE line.StructureId=@TemplateId AND line.ComponentId IN @Ids ORDER BY component.Category,component.Name",
            new { TemplateId = request.QuickSalaryTemplateId.Value, Ids = amounts.Keys.ToArray() });
        var lines = components.Select(component => new RecruitmentRosterSalaryLine(component.Name, component.Category, amounts[component.Id])).ToList();
        if (lines.Count != amounts.Count) throw new InvalidOperationException("One or more salary components are unavailable on the selected template.");
        return new(request.QuickSalaryTemplateId.Value, request.OfferedCtc, lines);
    }

    private static async Task<QuickOfferSalary?> ReadQuickOfferSalaryAsync(MySqlConnection db, long offerId, decimal annualCtc, MySqlTransaction? tx = null)
    {
        var raw = await db.ExecuteScalarAsync<string?>(@"SELECT CAST(NewValueJson AS CHAR) FROM recruitment_audit
WHERE EntityType='RecruitmentOffer' AND EntityId=@Id AND Action=@Action ORDER BY Id DESC LIMIT 1",
            new { Id = offerId, Action = QuickOfferSalaryAudit }, tx);
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var snapshot = JsonSerializer.Deserialize<QuickOfferSalary>(raw);
        return snapshot is { TemplateId: > 0 } && snapshot.AnnualCtc == annualCtc ? snapshot : null;
    }
}
