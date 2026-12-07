using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    private const string IncludeSalaryBreakdown = "includeSalaryBreakdown";
    private const string OfferSalaryComponents = "offerSalaryComponentsJson";
    private const string OfferSalaryBreakdownSnapshot = "_offerSalaryBreakdownSnapshotJson";
    private const int MaximumOfferComponents = 30;
    private const string OfferSalaryComponentsSql = "SELECT CAST(Id AS CHAR) Id,Code,Name,Category FROM salarycomponents WHERE Active=TRUE AND CalculationType<>'Daily Rate'";

    public async Task<IReadOnlyList<RecruitmentRosterSalaryComponent>> OfferSalaryComponentsAsync(int clientId, AuthUser user)
    {
        Access(user, clientId);
        await using var db = Db(); await db.OpenAsync();
        return (await db.QueryAsync<RecruitmentRosterSalaryComponent>(OfferSalaryComponentsSql + " ORDER BY Category,Priority,Id")).AsList();
    }

    private static async Task ApplyOfferSalaryBreakdownAsync(MySqlConnection db, MySqlTransaction tx,
        Dictionary<string, string> values, IReadOnlyDictionary<string, string> requested)
    {
        if (requested.TryGetValue("annualCtc", out var annual))
        {
            var amount = annual.Replace("₹", "").Replace("INR", "", StringComparison.OrdinalIgnoreCase).Replace(",", "").Trim();
            if (amount.EndsWith("/-", StringComparison.Ordinal)) amount = amount[..^2].TrimEnd();
            if (amount.Length > 0 && (!decimal.TryParse(amount, NumberStyles.Number, CultureInfo.InvariantCulture, out var parsed)
                || parsed <= 0 || parsed > 999999999999.99m || decimal.Round(parsed, 2) != parsed))
                throw new InvalidOperationException("Enter a valid annual CTC greater than zero, or clear the field to use the configured monthly remuneration rule.");
            values["annualCtc"] = amount;
        }

        var changesInclusion = requested.TryGetValue(IncludeSalaryBreakdown, out var inclusion);
        var changesAmounts = requested.TryGetValue(OfferSalaryComponents, out var enteredAmounts);
        if (!changesInclusion && !changesAmounts) return;
        if (changesInclusion && !bool.TryParse(inclusion, out _)) throw new InvalidOperationException("Choose whether to include the salary breakdown.");
        var include = string.Equals(changesInclusion ? inclusion : values.GetValueOrDefault(IncludeSalaryBreakdown), "true", StringComparison.OrdinalIgnoreCase);
        var previousAmounts = values.GetValueOrDefault(OfferSalaryComponents, "{}");
        if (!EmployeeRepository.TrySalaryMap(changesAmounts ? enteredAmounts! : previousAmounts, out var amounts)
            || amounts.Count > MaximumOfferComponents
            || amounts.Any(pair => !long.TryParse(pair.Key, NumberStyles.None, CultureInfo.InvariantCulture, out var id) || id <= 0
                || pair.Key != id.ToString(CultureInfo.InvariantCulture) || pair.Value < 0 || pair.Value > 999999999999.99m || decimal.Round(pair.Value, 2) != pair.Value))
            throw new InvalidOperationException($"Enter valid monthly amounts for up to {MaximumOfferComponents} salary components. Each amount can have up to two decimal places.");
        if (include && amounts.Count == 0) throw new InvalidOperationException("Add at least one salary component to include a salary breakdown.");

        var canonical = JsonSerializer.Serialize(new SortedDictionary<string, decimal>(amounts, StringComparer.Ordinal), Json);
        if (amounts.Count == 0)
        {
            values.Remove(IncludeSalaryBreakdown);
            values.Remove(OfferSalaryComponents);
            values.Remove(OfferSalaryBreakdownSnapshot);
            return;
        }
        if (canonical != previousAmounts || !values.ContainsKey(OfferSalaryBreakdownSnapshot))
        {
            var components = (await db.QueryAsync<RecruitmentRosterSalaryComponent>(OfferSalaryComponentsSql + " AND Id IN @Ids ORDER BY Category,Priority,Id",
                new { Ids = amounts.Keys.Select(id => long.Parse(id, CultureInfo.InvariantCulture)).ToArray() }, tx)).ToList();
            if (components.Count != amounts.Count) throw new InvalidOperationException("Choose active Salary Components that accept a monthly amount.");
            values[OfferSalaryBreakdownSnapshot] = JsonSerializer.Serialize(components.Select(component => new RecruitmentRosterSalaryLine(component.Name, component.Category, amounts[component.Id])).ToArray(), Json);
            foreach (var component in components.Where(component => component.Category == "Earning"))
            {
                var key = component.Code.ToUpperInvariant() switch { "BASIC" => "monthlyBasic", "HRA" => "monthlyHra", _ => null };
                if (key is not null) values[key] = amounts[component.Id].ToString(CultureInfo.InvariantCulture);
            }
        }
        values[IncludeSalaryBreakdown] = include ? "true" : "false";
        values[OfferSalaryComponents] = canonical;
    }

    private static IReadOnlyList<RecruitmentRosterSalaryLine>? OfferSalaryLines(IReadOnlyDictionary<string, string> values)
    {
        if (values.GetValueOrDefault(IncludeSalaryBreakdown) != "true") return null;
        if (!values.TryGetValue(OfferSalaryBreakdownSnapshot, out var snapshot)
            || JsonSerializer.Deserialize<List<RecruitmentRosterSalaryLine>>(snapshot, Json) is not { Count: > 0 and <= MaximumOfferComponents } lines)
            throw new InvalidOperationException("Review the salary components before generating this offer letter.");
        return lines;
    }
}
