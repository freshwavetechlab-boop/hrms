using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public static partial class PayrollDataTableStore
{
    private sealed record DesignProfileOwner(int ClientId, string ModuleCode);

    private static async Task SaveLegacyPayslipTemplatesInTransactionAsync(MySqlConnection connection,
        MySqlTransaction transaction, IReadOnlyCollection<PayslipTemplateDto> submitted, int? selectedClientId)
    {
        // Current DB ownership, not a stale settings payload, defines the atomic
        // designer's reserved rows. Lock before reading any profile identities.
        var current = (await connection.QueryAsync<PayslipTemplateRow>(
            "SELECT * FROM paysliptemplates ORDER BY Id FOR UPDATE", transaction: transaction)).ToDictionary(row => row.Id);
        var owners = new Dictionary<long, HashSet<int>>();
        if (await connection.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='modulesettings'", transaction: transaction) > 0)
        {
            var insertedIds = submitted.Where(row => row.Id > 0 && !current.ContainsKey(row.Id))
                .Select(row => PayslipDesignRepository.RetiredPayslipId(row.Id)).Distinct().ToArray();
            if (insertedIds.Length > 0 && await connection.QueryFirstOrDefaultAsync<string>(
                "SELECT ModuleCode FROM modulesettings WHERE ModuleCode IN @Codes LIMIT 1 FOR UPDATE", new { Codes = insertedIds }, transaction) is not null)
                throw new InvalidOperationException("A payslip template in these settings has been permanently deleted. Refresh before saving.");
            var profiles = await connection.QueryAsync<DesignProfileOwner>(
                "SELECT client_id ClientId,ModuleCode FROM modulesettings WHERE ModuleCode LIKE 'payslip.design:%'", transaction: transaction);
            foreach (var profile in profiles)
            {
                const string prefix = "payslip.design:";
                if (!profile.ModuleCode.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
                    || !long.TryParse(profile.ModuleCode.AsSpan(prefix.Length), NumberStyles.None, CultureInfo.InvariantCulture, out var id) || id <= 0
                    || profile.ModuleCode[prefix.Length..] != id.ToString(CultureInfo.InvariantCulture)) continue;
                if (!owners.TryGetValue(id, out var clients)) owners[id] = clients = [];
                clients.Add(profile.ClientId);
            }
        }
        bool Owned(PayslipTemplateRow row) => selectedClientId is null
            || SettingsRepository.IsPureClientRow(JsonSerializer.SerializeToNode(ToDto(row), JsonOptions)!.AsObject(), selectedClientId.Value);
        var reserved = new HashSet<long>();
        foreach (var row in current.Values)
        {
            if (owners.TryGetValue(row.Id, out var clients))
            {
                if (clients.Count != 1 || !clients.Contains(row.ClientId) || row.ClientId <= 0)
                {
                    if (Owned(row)) throw new InvalidOperationException("A payslip design profile has conflicting client ownership. No template changes were saved.");
                    continue;
                }
                reserved.Add(row.Id);
            }
            if (string.Equals(row.Theme, NativePayslipDesignService.Theme, StringComparison.OrdinalIgnoreCase)) reserved.Add(row.Id);
        }
        var ordinary = new List<PayslipTemplateDto>();
        foreach (var row in submitted.Where(row => row.Id > 0))
        {
            if (reserved.Contains(row.Id))
            {
                var owner = current[row.Id];
                if (!SettingsRepository.IsPureClientRow(JsonSerializer.SerializeToNode(row, JsonOptions)!.AsObject(), owner.ClientId))
                    throw new InvalidOperationException("This reviewed payslip design belongs to another client. Its ID cannot be reused.");
                // An unrelated or stale whole-setup save must preserve the
                // committed design, including flags, active state and footer.
                continue;
            }
            if (owners.ContainsKey(row.Id)) throw new InvalidOperationException("This payslip design profile ID cannot be reused by legacy settings.");
            if (string.Equals(row.Theme, NativePayslipDesignService.Theme, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Create or convert an Excel Payslip design through its reviewed template editor.");
            if (selectedClientId is int scope && (RefId(row.ClientId) != scope || current.TryGetValue(row.Id, out var existing) && !Owned(existing)))
                throw new InvalidOperationException("A payslip template belongs to another client or is shared.");
            ordinary.Add(row);
        }
        ordinary = ordinary.GroupBy(row => row.Id).Select(group => group.Last()).ToList();
        static PayslipAppearance SubmittedStyle(PayslipTemplateDto row) => new(row.Theme, row.ShowLogo, row.ShowClient, row.ShowYtd, row.ShowBank, row.Note);
        static PayslipAppearance StoredStyle(PayslipTemplateRow row) => new(row.Theme, row.ShowLogo, row.ShowClient, row.ShowYtd, row.ShowBank, row.Note);
        var styles = ordinary.ToLookup(row => (RefId(row.ClientId), SubmittedStyle(row)));
        foreach (var group in styles.Where(group => group.Count() > 1))
            if (group.Any(row => !current.TryGetValue(row.Id, out var old) || old.ClientId != group.Key.Item1 || StoredStyle(old) != group.Key.Item2))
                throw new InvalidOperationException(PayslipDesignRepository.DuplicatePresentation);
        // Legacy whole-setup saves can still create or rename classic rows. Include
        // protected designs in name checks, using their locked database identities.
        var names = reserved.Select(id => (Scope: current[id].ClientId, current[id].Name))
            .Concat(ordinary.Select(row => (RefId(row.ClientId), row.Name)))
            .ToLookup(entry => entry.Item1, entry => PayslipDesignRepository.TemplateName(entry.Name));
        foreach (var row in ordinary)
        {
            var clientId = RefId(row.ClientId);
            var name = PayslipDesignRepository.TemplateName(row.Name);
            if (current.TryGetValue(row.Id, out var old) && old.ClientId == clientId
                && StringComparer.OrdinalIgnoreCase.Equals(PayslipDesignRepository.TemplateName(old.Name), name)) continue;
            if (name.Length is 0 or > 200) throw new InvalidOperationException("Enter a payslip template name of up to 200 characters.");
            if (names[clientId].Count(value => StringComparer.OrdinalIgnoreCase.Equals(value, name)) > 1)
                throw new InvalidOperationException(PayslipDesignRepository.DuplicateTemplateName);
            row.Name = name;
        }
        // A whole-setup snapshot has no explicit activation intent for protected
        // designs. Retain those actives. Explicit switches use the row save API.
        foreach (var group in ordinary.Where(row => row.Active).GroupBy(row => RefId(row.ClientId)))
        {
            var proposed = group.Where(row => !current.TryGetValue(row.Id, out var old) || !old.Active || old.ClientId != group.Key).ToList();
            long? winner = null;
            if (!reserved.Any(id => current[id].ClientId == group.Key && current[id].Active))
            {
                if (proposed.Count > 1)
                    throw new InvalidOperationException("Select one active payslip template per client before saving.");
                winner = proposed.Count == 1 ? proposed[0].Id : group.Max(row => row.Id);
            }
            foreach (var row in group) row.Active = row.Id == winner;
        }
        var ids = ordinary.Select(row => row.Id).ToHashSet();
        var removed = current.Values.Where(row => Owned(row) && !reserved.Contains(row.Id) && !ids.Contains(row.Id)).Select(row => row.Id).ToArray();
        // Explicit current IDs cannot catch an atomic design inserted after the
        // read, even with a database isolation level that does not gap-lock.
        if (removed.Length > 0) await connection.ExecuteAsync("DELETE FROM paysliptemplates WHERE Id IN @Ids", new { Ids = removed }, transaction);
        foreach (var row in ordinary)
        {
            var values = new { row.Id, ClientId = RefId(row.ClientId), ClientRef = row.ClientId ?? "", row.Name, row.Theme, row.ShowLogo, row.ShowClient, row.ShowYtd, row.ShowBank, row.Note, row.Active };
            if (current.ContainsKey(row.Id))
                await connection.ExecuteAsync(@"UPDATE paysliptemplates SET ClientId=@ClientId,ClientRef=@ClientRef,Name=@Name,Theme=@Theme,ShowLogo=@ShowLogo,ShowClient=@ShowClient,ShowYtd=@ShowYtd,ShowBank=@ShowBank,Note=@Note,Active=@Active WHERE Id=@Id", values, transaction);
            else
                // A concurrent allocation of this global primary key must fail,
                // never overwrite the atomic design (or another client).
                await connection.ExecuteAsync(@"INSERT INTO paysliptemplates(Id,ClientId,ClientRef,Name,Theme,ShowLogo,ShowClient,ShowYtd,ShowBank,Note,Active)
VALUES(@Id,@ClientId,@ClientRef,@Name,@Theme,@ShowLogo,@ShowClient,@ShowYtd,@ShowBank,@Note,@Active)", values, transaction);
        }
    }
}
