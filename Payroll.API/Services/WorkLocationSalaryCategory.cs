using System.Globalization;
using System.Text.Json;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal static class WorkLocationSalaryCategory
{
    internal sealed record ProjectionResult(IReadOnlyDictionary<int, LocationSalaryRulesDocument> Documents, IReadOnlyDictionary<int, string> Errors);

    internal static LocationSalaryRulesDocument ReadProjection(int clientId, string? schemaVersionJson, string? ownerClientIdJson, string? revisionJson, string? locationsJson)
    {
        try
        {
            var document = new LocationSalaryRulesDocument
            {
                SchemaVersion = JsonSerializer.Deserialize<int>(schemaVersionJson ?? "1"),
                ClientId = JsonSerializer.Deserialize<int>(ownerClientIdJson ?? "null"),
                Revision = JsonSerializer.Deserialize<long>(revisionJson ?? "null"),
                Locations = JsonSerializer.Deserialize<List<LocationSalaryLocation>>(locationsJson ?? "[]", LocationSalaryRules.Json)!
            };
            RequireOwner(document, clientId);
            if (document.Revision < 1) throw new InvalidOperationException("The saved location salary-rule version is invalid. Review its configuration before changing the master.");
            return document;
        }
        catch (JsonException) { throw new InvalidOperationException("The Work Location salary categories could not be read. Existing location rules were retained."); }
    }

    internal static LocationSalaryRulesDocument ReadStored(int clientId, string json)
    {
        LocationSalaryRulesDocument document;
        try { document = JsonSerializer.Deserialize<LocationSalaryRulesDocument>(json, LocationSalaryRules.Json) ?? throw new JsonException(); }
        catch (JsonException) { throw new InvalidOperationException("The Work Location salary categories could not be read. Existing location rules were retained."); }
        RequireOwner(document, clientId);
        if (document.Revision < 1 || document.Rules is null || document.Bindings is null)
            throw new InvalidOperationException("The saved location salary-rule version is invalid. Review its configuration before changing the master.");
        return document;
    }

    internal static void Project(IReadOnlyCollection<WorkLocation> locations, IReadOnlyDictionary<int, LocationSalaryRulesDocument> documents, IReadOnlyDictionary<int, string>? errors = null)
    {
        foreach (var group in locations.GroupBy(location => location.ClientId))
        {
            if (errors is not null && errors.TryGetValue(group.Key, out var error))
            {
                foreach (var location in group) { location.SalaryCityCategory = null; location.HardshipCategory = null; location.SalaryCityCategoryError = error; }
                continue;
            }
            foreach (var location in group) location.SalaryCityCategoryError = null;
            if (!documents.TryGetValue(group.Key, out var document))
            { foreach (var location in group) { location.SalaryCityCategory = ""; location.HardshipCategory = ""; } continue; }
            RequireOwner(document, group.Key);
            var categories = document.Locations.ToDictionary(location => location.WorkLocationId);
            foreach (var location in group)
            {
                var category = categories.GetValueOrDefault(location.Id);
                location.SalaryCityCategory = category?.CityCategory ?? "";
                location.HardshipCategory = category?.HardshipCategory ?? "";
            }
        }
    }

    internal static bool Update(LocationSalaryRulesDocument document, int clientId, int workLocationId, string? value, int actorId, DateTime nowUtc, string? hardshipCategory = null)
    {
        RequireOwner(document, clientId);
        if (!SetClassification(document, workLocationId, value, hardshipCategory)) return false;
        document.Revision = checked(document.Revision + 1);
        document.UpdatedAtUtc = nowUtc; document.UpdatedBy = actorId.ToString(CultureInfo.InvariantCulture);
        return true;
    }

    private static bool SetClassification(LocationSalaryRulesDocument document, int workLocationId, string? value, string? hardshipCategory)
    {
        if (workLocationId <= 0) throw new InvalidOperationException("Select the saved Work Location before classifying its salary city category.");
        var current = document.Locations.SingleOrDefault(location => location.WorkLocationId == workLocationId);
        value ??= current?.CityCategory ?? "";
        hardshipCategory = hardshipCategory?.Trim() ?? current?.HardshipCategory ?? "";
        if (hardshipCategory.Length > 0 && !string.Equals(hardshipCategory, current?.HardshipCategory, StringComparison.OrdinalIgnoreCase))
            hardshipCategory = ResolveHardshipCategory(document, hardshipCategory);
        else if (hardshipCategory.Length > 0)
            hardshipCategory = current!.HardshipCategory;
        if (value is not ("" or "Metro" or "NonMetro") && value != current?.CityCategory)
            throw new InvalidOperationException("Choose Metro, Non-metro or Not set for the Work Location salary city category.");
        if (value == (current?.CityCategory ?? "") && hardshipCategory == (current?.HardshipCategory ?? "")) return false;
        if (current is null && document.Locations.Count >= 2000)
            throw new InvalidOperationException("The existing location salary configuration supports up to 2,000 classified Work Locations per client.");
        if (current is not null) document.Locations.Remove(current);
        if (value.Length > 0 || hardshipCategory.Length > 0)
            document.Locations.Add(new() { WorkLocationId = workLocationId, CityCategory = value, HardshipCategory = hardshipCategory });
        return true;
    }

    internal static List<LocationSalaryLocation> PreserveForFormulaSave(LocationSalaryRulesDocument current, SaveLocationSalaryRulesRequest request, IReadOnlyCollection<int> activeLocationIds)
    {
        RequireOwner(current, current.ClientId);
        var saved = current.Locations.Select(location => new LocationSalaryLocation { WorkLocationId = location.WorkLocationId, CityCategory = location.CityCategory, HardshipCategory = location.HardshipCategory }).ToList();
        // Formula edits must retain master categories, including inactive locations.
        request.Locations = saved.Where(location => activeLocationIds.Contains(location.WorkLocationId) && location.CityCategory.Length > 0)
            .Select(location => new LocationSalaryLocation { WorkLocationId = location.WorkLocationId, CityCategory = location.CityCategory }).ToList();
        return saved;
    }

    internal static bool ValidHardshipCategory(string? value) =>
        !string.IsNullOrWhiteSpace(value) && value.Length <= 100 && !value.Any(char.IsControl);

    internal static string ResolveHardshipCategory(LocationSalaryRulesDocument document, string name) =>
        document.HardshipRates.FirstOrDefault(rate => string.Equals(rate.Category, name.Trim(), StringComparison.OrdinalIgnoreCase))?.Category
        ?? throw new InvalidOperationException($"Hardship category '{name}' is not configured in this client's Salary component rules.");

    internal static void ApplyHardshipRates(LocationSalaryRulesDocument document, SaveHardshipRatesRequest request,
        IReadOnlySet<int>? activeSites = null)
    {
        if (request.EffectiveFrom == default || request.Rates is not { Count: > 0 } ||
            request.Rates.Any(pair => !ValidHardshipCategory(pair.Key) || pair.Value is < 0 or > 100) ||
            request.Rates.Keys.Select(name => name.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).Count() != request.Rates.Count)
            throw new InvalidOperationException("Select an effective date, enter a unique category name and a rate from 0 to 100.");

        if (request.LocationChanges is { } changes)
        {
            RequireOwner(document, document.ClientId);
            if (request.Rates.Count != 1 || activeSites is null || changes.Assign is null || changes.Unassign is null ||
                changes.Assign.Length + changes.Unassign.Length is < 1 or > 4000)
                throw new InvalidOperationException("Edit work locations for one hardship category at a time.");
            var ids = new HashSet<int>();
            if (changes.Assign.Concat(changes.Unassign).Any(id => id <= 0 || !activeSites.Contains(id) || !ids.Add(id)))
                throw new InvalidOperationException("Choose each active Work Location for this client only once. Reload and review your selection.");
            var original = request.RenameFrom ?? request.Rates.Keys.Single().Trim();
            var assigned = document.Locations.Where(site => string.Equals(site.HardshipCategory, original, StringComparison.OrdinalIgnoreCase))
                .Select(site => site.WorkLocationId).ToHashSet();
            if (changes.Unassign.Any(id => !assigned.Contains(id)))
                throw new InvalidOperationException("Only remove locations assigned to this category. Reload and review your selection.");
        }

        var names = document.HardshipRates.Select(rate => rate.Category)
            .Concat(document.Locations.Select(site => site.HardshipCategory).Where(name => !string.IsNullOrEmpty(name)))
            .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        if (request.RenameFrom is not null)
        {
            if (request.Rates.Count != 1 || !names.Contains(request.RenameFrom, StringComparer.OrdinalIgnoreCase))
                throw new InvalidOperationException("Select one saved category to rename.");
            var nextName = request.Rates.Keys.Single().Trim();
            bool MatchesOld(string name) => string.Equals(name, request.RenameFrom, StringComparison.OrdinalIgnoreCase);
            if (!MatchesOld(nextName) && names.Contains(nextName, StringComparer.OrdinalIgnoreCase))
                throw new InvalidOperationException("This client already has a category with that name.");
            for (var i = 0; i < document.HardshipRates.Count; i++)
                if (MatchesOld(document.HardshipRates[i].Category)) document.HardshipRates[i] = document.HardshipRates[i] with { Category = nextName };
            foreach (var site in document.Locations.Where(site => MatchesOld(site.HardshipCategory))) site.HardshipCategory = nextName;
            names.RemoveAll(MatchesOld); names.Add(nextName);
        }
        foreach (var (label, rate) in request.Rates)
        {
            var category = names.FirstOrDefault(name => string.Equals(name, label.Trim(), StringComparison.OrdinalIgnoreCase)) ?? label.Trim();
            document.HardshipRates.RemoveAll(row => row.EffectiveFrom == request.EffectiveFrom && string.Equals(row.Category, category, StringComparison.OrdinalIgnoreCase));
            document.HardshipRates.Add(new(category, request.EffectiveFrom, rate));
        }

        // Only explicit changes are applied. The repository versions the entire edit once.
        if (request.LocationChanges is { } edits)
        {
            foreach (var id in edits.Unassign) SetClassification(document, id, null, "");
            var target = request.Rates.Keys.Single().Trim();
            foreach (var id in edits.Assign) SetClassification(document, id, null, target);
        }
    }

    private static void RequireOwner(LocationSalaryRulesDocument document, int clientId)
    {
        if (clientId <= 0 || document.ClientId != clientId || document.SchemaVersion != 1 || document.Revision < 0 || document.Locations is null
            || document.Locations.Any(location => location is null || location.WorkLocationId <= 0 || location.CityCategory is null || location.HardshipCategory is null
                || (location.HardshipCategory.Length == 0 ? string.IsNullOrWhiteSpace(location.CityCategory) : !ValidHardshipCategory(location.HardshipCategory))
                || location.CityCategory.Length > 60 || location.CityCategory != location.CityCategory.Trim() || location.CityCategory.Any(char.IsControl))
            || document.Locations.Select(location => location.WorkLocationId).Distinct().Count() != document.Locations.Count)
            throw new InvalidOperationException("The Work Location category owner or configuration is invalid. Reload the current client master.");
    }
}
