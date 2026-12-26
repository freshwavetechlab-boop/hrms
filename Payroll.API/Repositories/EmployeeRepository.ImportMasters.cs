using System.Security.Cryptography;
using System.Text;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public record BulkMasterChoice(string Field, int Id, string Value, string Detail);
public record BulkMasterIssue(string Key, string Field, string Value, string Kind, string Reason,
    int Column, int? IdColumn, bool CanSave, bool Shared, List<int> Rows);
public record BulkMasterReview(List<BulkMasterIssue> Groups, List<BulkMasterChoice> Options);

public record ImportMasterAccess(int Actor, bool Dropdowns, bool Locations, bool Global)
{
    public static ImportMasterAccess For(AuthUser user)
    {
        var settings = user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase);
        return new(user.Id, settings, settings || user.Permissions.Contains("client.settings.manage", StringComparer.OrdinalIgnoreCase),
            settings && SelectedClientAccess.IsUnrestrictedAdministrator(user));
    }

    internal bool Allows(ImportMasterEntry item) => Actor > 0 && (item.Type == "Work Location"
        ? Locations && item.ClientId > 0 : Dropdowns && (item.ClientId > 0 || Global));
}

internal sealed record ImportMasterEntry(int Id, int ClientId, string Type, string Value, bool IsActive, string Detail)
{
    // Bind a choice to the exact master shown in preview, even after skipped rows are removed.
    internal string Key => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
        $"{ClientId}|{Type}|{Id}|{Value.Trim().ToUpperInvariant()}")));
}

internal sealed class ImportMasterPlan(ImportMasterAccess access, string approvals)
{
    internal ImportMasterAccess Access => access;
    private readonly HashSet<string> requested = approvals.Split(',', StringSplitOptions.RemoveEmptyEntries).ToHashSet();
    private readonly HashSet<string> accepted = [];
    internal List<ImportMasterEntry> Approved { get; } = [];
    internal bool Accept(ImportMasterEntry item)
    {
        if (!access.Allows(item) || !requested.Contains(item.Key)) return false;
        if (accepted.Add(item.Key)) Approved.Add(item);
        return true;
    }

    internal ImportMasterEntry? Find(string type, string value) => Approved.FirstOrDefault(item =>
        item.Type.Equals(type, StringComparison.OrdinalIgnoreCase) && item.Value.Equals(value.Trim(), StringComparison.OrdinalIgnoreCase));
}

public partial class EmployeeRepository
{
    // A saved label belongs to this employee. It is not a valid dropdown choice for any other row.
    internal static Dictionary<int, Employee> MatchedMasterOwners(int clientId, string mode, IEnumerable<Employee> existing,
        IEnumerable<EmployeeImportPreflightRow> reviews)
    {
        if (mode is not (UpdateImportMode or UpsertImportMode)) return [];
        var owners = existing.Where(e => e.ClientId == clientId && e.Id > 0).ToDictionary(e => e.Id);
        var result = new Dictionary<int, Employee>();
        foreach (var review in reviews)
            if (review.MatchStatus is "MatchedByEmployeeId" or "MatchedByEmployeeCode"
                && review.MatchedEmployeeId is int id && owners.TryGetValue(id, out var employee))
                result[review.RowNumber] = employee;
        return result;
    }

    internal static bool RetainsMasterLabel(Employee? saved, string header, string value)
    {
        if (saved is null || value.Length == 0) return false;
        var previous = header switch
        {
            "Department" => saved.Department,
            "Designation" => saved.Designation,
            "Grade" => saved.Grade,
            "Employee Type" => saved.PersonalDetails?.EmploymentType,
            "Employee Category" => saved.PersonalDetails?.SkillCategory,
            _ => null
        };
        return string.Equals(previous?.Trim(), value.Trim(), StringComparison.Ordinal);
    }

    private static bool HasImportedLocation(List<string> row, Dictionary<string, int> map, ImportMasterEntry item) =>
        int.TryParse(Cell(row, map, "Work Location Id"), out var id) ? id == item.Id :
            Cell(row, map, "Work Location").Equals(item.Value, StringComparison.OrdinalIgnoreCase);

    internal static BulkMasterReview? ResolveImportMasters(int clientId, List<List<string>> rows, IEnumerable<int> numbers,
        List<ImportMasterEntry> catalog, ImportMasterPlan plan, IReadOnlyDictionary<int, Employee>? owners = null)
    {
        const string location = "Work Location";
        var map = HeaderMap(rows[0]);
        var groups = new Dictionary<string, BulkMasterIssue>();
        var choices = new List<BulkMasterChoice>();
        var data = numbers.Distinct().Where(n => n >= 2 && n <= rows.Count).ToArray();
        foreach (var (header, type) in ImportDropdowns.Append((location, location)))
        {
            var column = map.GetValueOrDefault(Norm(header), -1);
            int? idColumn = type == location ? map.GetValueOrDefault(Norm("Work Location Id"), -1) : null;
            if (column < 0 && !(idColumn >= 0)) continue;
            var entries = catalog.Where(m => type.Equals(m.Type, StringComparison.OrdinalIgnoreCase)
                    && (m.ClientId == clientId || (m.ClientId == 0 && type != location)))
                .Select(m => m with { Type = type }).ToList();
            if (type == "Employee Category")
                entries.AddRange(SkillCategories.Select(value => new ImportMasterEntry(0, 0, type, value, true, "")));
            var byValue = entries.ToLookup(m => m.Value, StringComparer.OrdinalIgnoreCase);
            var byId = type == location ? entries.ToDictionary(m => m.Id) : null;
            var before = groups.Count;
            foreach (var n in data)
            {
                var value = Cell(rows[n - 1], map, header);
                if (RetainsMasterLabel(owners?.GetValueOrDefault(n), header, value)) continue;
                var id = type == location ? Cell(rows[n - 1], map, "Work Location Id") : "";
                if (value.Length == 0 && id.Length == 0) continue;
                void Issue(string kind, string message, ImportMasterEntry? target = null)
                {
                    var key = target?.Key ?? $"{type}|{kind}|{id}|{value.ToUpperInvariant()}";
                    if (!groups.TryGetValue(key, out var group))
                    {
                        if (target != null && plan.Accept(target)) return;
                        var label = target?.Value ?? (id.Length > 0 ? $"ID {id} · {value}".TrimEnd(' ', '·') : value);
                        if (type == location && target is { Id: > 0 })
                            label += $" · #{target.Id}" + (target.Detail.Length > 0 ? $" · {target.Detail}" : "");
                        groups[key] = group = new(key, header, label, kind, message, column, idColumn,
                            target != null && plan.Access.Allows(target), target?.ClientId == 0, []);
                    }
                    group.Rows.Add(n);
                }
                ImportMasterEntry? inactive;
                if (id.Length > 0)
                {
                    if (!int.TryParse(id, out var key) || !byId!.TryGetValue(key, out var match)
                        || value.Length > 0 && !value.Equals(match.Value, StringComparison.OrdinalIgnoreCase))
                    {
                        Issue("invalidId", "This ID does not match a work location for this client. Clear the ID to check the name.");
                        continue;
                    }
                    if (match.IsActive) continue;
                    inactive = match;
                }
                else
                {
                    var limit = type == location ? 200 : 100;
                    if (value.Length > limit) { Issue("invalid", $"Use at most {limit} characters."); continue; }
                    var matches = byValue[value];
                    var active = matches.Count(item => item.IsActive);
                    // Dropdowns store the label. Locations store an ID and must be unambiguous.
                    if (active == 1 || active > 1 && type != location) continue;
                    if (!matches.Any())
                    {
                        Issue("new", "This name is missing from the master.", new(0, clientId, type, value, false, ""));
                        continue;
                    }
                    var local = matches.Where(m => m.ClientId == clientId).ToList();
                    var candidates = local.Count > 0 ? local : matches.ToList();
                    if (candidates.Count > 1)
                    {
                        Issue("ambiguous", "Several records have this name. Choose an active match.");
                        continue;
                    }
                    inactive = candidates[0];
                }
                Issue("inactive", inactive.ClientId == 0 ? "Activating this value makes it available to all clients."
                    : "This entry is inactive for this client.", inactive);
            }
            if (groups.Count == before) continue;
            var activeOptions = entries.Where(m => m.IsActive);
            if (type != location) activeOptions = activeOptions.DistinctBy(m => m.Value, StringComparer.OrdinalIgnoreCase);
            choices.AddRange(activeOptions.OrderBy(m => m.Value).Select(m => new BulkMasterChoice(header, m.Id, m.Value, m.Detail)));
        }
        return groups.Count == 0 ? null : new(groups.Values.ToList(), choices);
    }
}
