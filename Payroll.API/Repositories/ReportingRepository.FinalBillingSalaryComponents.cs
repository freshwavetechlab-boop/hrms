using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    private static async Task<List<BillingComponentColumn>> ReadFinalBillingTemplateComponentsAsync(
        MySqlConnection db, MySqlTransaction tx, int clientId)
    {
        var templates = await db.QueryAsync<(long Id, int ClientId, string ClientRef)>(
            "SELECT Id,ClientId,ClientRef FROM salarystructures WHERE Active=TRUE", transaction: tx);
        var templateIds = templates.Where(t =>
                SelectedClientOwnershipStore.ResolveSalaryStructureOwner(t.ClientId, t.ClientRef, clientId) is int owner
                && (owner == 0 || owner == clientId))
            .Select(t => t.Id).ToArray();
        if (templateIds.Length == 0) return [];

        // Older setups keep the component master in payrollsetups until the first normalized save.
        const string sql = """
            WITH component_master AS (
                SELECT CAST(Id AS CHAR) Id, Code, Name, Category FROM salarycomponents
                UNION ALL
                SELECT legacy.Id,legacy.Code,legacy.Name,legacy.Category
                FROM (SELECT SetupJson FROM payrollsetups WHERE NOT EXISTS (SELECT 1 FROM salarycomponents) ORDER BY Id LIMIT 1) setup
                JOIN JSON_TABLE(setup.SetupJson,'$.salaryComponents[*]' COLUMNS (
                    Id VARCHAR(80) PATH '$.id', Code VARCHAR(80) PATH '$.code',
                    Name VARCHAR(160) PATH '$.name', Category VARCHAR(60) PATH '$.category'
                )) legacy ON TRUE
            )
            SELECT DISTINCT c.Category,c.Code,c.Name
            FROM salarystructurelines l JOIN component_master c ON BINARY c.Id=BINARY l.ComponentId
            WHERE l.StructureId IN @TemplateIds AND c.Code IS NOT NULL AND TRIM(c.Code)<>''
            ORDER BY c.Category,c.Name,c.Code
            """;
        var members = await db.QueryAsync<(string? Category, string Code, string? Name)>(sql, new { TemplateIds = templateIds }, tx);
        return members.Select(c => new BillingComponentColumn(c.Category ?? "", c.Code, c.Name ?? c.Code, 0, ""))
            .OrderBy(c => ComponentGroupOrder(c.Category)).ThenBy(c => c.Name, StringComparer.OrdinalIgnoreCase)
            .ThenBy(c => c.ComponentCode, StringComparer.OrdinalIgnoreCase).ToList();
    }
}
