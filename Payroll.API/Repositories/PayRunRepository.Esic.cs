using System.Globalization;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    internal const string SavedEsicPolicySource = "Saved ESIC policy";

    private static bool IsEmployeeEsic(string code, string category, string statutoryType) => IsDeductionCategory(category)
        && (statutoryType == "ESI Employee" || ((statutoryType is "" or "None")
            && (code.ToUpperInvariant() is "ESIC" or "ESI" or "ESI_EE" or "ESIC_EE")));

    private static bool IsEmployerEsic(string code, string category, string statutoryType) => category == "Benefit"
        && (statutoryType == "ESI Employer" || ((statutoryType is "" or "None")
            && (code.ToUpperInvariant() is "ESIC_ER" or "ESI_ER")));

    internal static bool IsEsicContribution(string code, string category, string statutoryType) =>
        IsEmployeeEsic(code, category, statutoryType) || IsEmployerEsic(code, category, statutoryType);

    private static bool IsEsicContribution(PayrollComponent component) => IsEsicContribution(component.Code, component.Category, component.StatutoryType);

    internal static void ValidateEsicWageComponents(EsicPolicy policy, string setupJson)
    {
        var components = ReadPayrollSetup(setupJson).Components;
        if (policy.WageComponentCodes.Any(code => !Regex.IsMatch(code, "^[A-Z][A-Z0-9_]*$")
            || !components.Any(component => component.Active && IsPayableEarningCategory(component.Category)
                && component.Code.Equals(code, StringComparison.OrdinalIgnoreCase))))
            throw new InvalidOperationException("Select active earnings as ESIC wage components.");
    }

    private sealed record EsicContributionRule(EsicPolicy Policy, IReadOnlyList<PayrollComponent> WageComponents, bool CoveredEarlier)
    {
        public string Formula(PayrollComponent contribution)
        {
            var rate = IsEmployeeEsic(contribution.Code, contribution.Category, contribution.StatutoryType) ? Policy.EmployeeRate : Policy.EmployerRate;
            var earned = string.Join("+", WageComponents.Select(component => component.Code + "_EARNED"));
            var amount = FormattableString.Invariant($"ROUNDUP(MAX(0,{earned})*{rate}%,0)");
            if (CoveredEarlier) return amount;
            var monthly = string.Join("+", WageComponents.Select(component => component.Code + "_MONTHLY"));
            return FormattableString.Invariant($"IF({monthly}<={Policy.WageCeiling},{amount},0)");
        }

        public bool IsCovered(IReadOnlyDictionary<string, decimal> values) => CoveredEarlier
            || WageComponents.Sum(component => values[component.Code + "_MONTHLY"]) <= Policy.WageCeiling;
    }

    private static EsicContributionRule? ResolveEsicRule(EsicPolicy? policy, IEnumerable<PayrollComponent> templateComponents,
        IReadOnlySet<string>? excludedIds, bool coveredEarlier)
    {
        if (policy is not { Enabled: true }) return null;
        var components = templateComponents.ToArray();
        var contributions = components.Where(component => IsEsicContribution(component) && excludedIds?.Contains(component.Id) != true).ToArray();
        if (contributions.Length == 0) return null;
        if (contributions.GroupBy(component => component.Category, StringComparer.OrdinalIgnoreCase).Any(group => group.Count() > 1))
            throw new InvalidOperationException("Use one Employee ESIC and one Employer ESIC component at most in a salary template.");
        var codes = policy.WageComponentCodes.ToHashSet(StringComparer.OrdinalIgnoreCase);
        var wages = components.Where(component => IsPayableEarningCategory(component.Category) && codes.Contains(component.Code)).ToArray();
        if (wages.Length == 0)
            throw new InvalidOperationException("The saved ESIC policy has no wage component in this salary template. Review the eligible earnings in Statutory Setup → ESIC.");
        return new(policy, wages, coveredEarlier);
    }

    internal static string? EsicContributionPeriodStart(string payPeriod)
    {
        if (!DateTime.TryParseExact(payPeriod + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var month) || month.Year < 2) return null;
        var start = month.Month switch
        {
            >= 10 => new DateTime(month.Year, 10, 1),
            >= 4 => new DateTime(month.Year, 4, 1),
            _ => new DateTime(month.Year - 1, 10, 1)
        };
        return start.ToString("yyyy-MM", CultureInfo.InvariantCulture);
    }

    private static async Task<HashSet<int>> ReadEsicCoverageAsync(MySqlConnection db, MySqlTransaction tx,
        EsicPolicy? policy, int clientId, string payPeriod, IReadOnlyCollection<int> employeeIds)
    {
        var start = EsicContributionPeriodStart(payPeriod);
        if (policy is not { Enabled: true } || employeeIds.Count == 0 || start is null || start == payPeriod) return [];

        // A saved coverage result also counts when the employee earned no wages that month.
        // Pre-policy runs may have positive ESIC amounts but no coverage result to read.
        var rows = await db.QueryAsync<int>("""
            SELECT DISTINCT p.EmployeeId
            FROM payruns r
            JOIN payrunemployees p ON p.PayRunId=r.Id
            CROSS JOIN JSON_TABLE(p.DetailsJson, '$[*]' COLUMNS (
                componentCode VARCHAR(100) PATH '$.Id' NULL ON EMPTY,
                statutoryType VARCHAR(50) PATH '$.StatutoryType' NULL ON EMPTY,
                covered VARCHAR(8) PATH '$.esicCovered' NULL ON EMPTY,
                amount DECIMAL(18,4) PATH '$.amount' NULL ON EMPTY
            )) line
            WHERE r.ClientId=@clientId AND r.PayPeriod>=@start AND r.PayPeriod<@payPeriod
              AND r.RunType='Regular' AND r.Status IN ('Approved','Partially Paid','Paid')
              AND p.EmployeeId IN @EmployeeIds AND p.IsSkipped=FALSE
              AND (line.covered IN ('true','1') OR (line.covered IS NULL AND line.amount>0 AND (
                  line.statutoryType IN ('ESI Employee','ESI Employer')
                  OR line.componentCode IN ('ESIC','ESI','ESI_EE','ESIC_EE','ESI_ER','ESIC_ER'))))
            """, new { clientId, start, payPeriod, EmployeeIds = employeeIds.ToArray() }, tx);
        return rows.ToHashSet();
    }

    private static async Task LoadEsicCoverageAsync(MySqlConnection db, MySqlTransaction tx, EsicPolicy? policy,
        IReadOnlyCollection<PayRunSourceEmployee> employees, string payPeriod)
    {
        if (employees.Count == 0 || policy is not { Enabled: true }) return;
        var covered = await ReadEsicCoverageAsync(db, tx, policy, employees.First().ClientId, payPeriod, employees.Select(employee => employee.Id).ToArray());
        foreach (var employee in employees) employee.EsicCoveredEarlier = covered.Contains(employee.Id);
    }
}
