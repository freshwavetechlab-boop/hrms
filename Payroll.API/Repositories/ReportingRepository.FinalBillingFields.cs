using System.Globalization;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    internal sealed record FinalBillingMasterData(IReadOnlyList<string> Columns, Dictionary<int, Dictionary<string, object?>> Values);

    private static async Task<FinalBillingMasterData> ReadFinalBillingMasterDataAsync(MySqlConnection db,
        MySqlTransaction transaction, ReportFilter filter, List<BillingEmployeeRow> employees)
    {
        var employeeIds = employees.Select(e => e.EmployeeId).Distinct().ToArray();
        List<string> columns = filter.IncludeEmployeeMasterColumns ? [.. FinalMasterFieldNames] : [];
        var requested = filter.EmployeeFields.ToHashSet(StringComparer.OrdinalIgnoreCase);
        Dictionary<int, Dictionary<string, object?>> values = filter.IncludeEmployeeMasterColumns && requested.Count > 0
            ? await ReadFinalMasterFieldsAsync(db, transaction, filter.ClientId, employeeIds, requested) : [];
        if (!filter.IncludeEmployeeFormColumns) return new(columns, values);

        var forms = await EmployeeAttributeRepository.ExchangeFormsAsync(db, filter.ClientId, transaction);
        var formFields = EmployeeAttributeRepository.Columns(forms);
        var formColumns = FinalEmployeeFormColumns(formFields);
        columns.AddRange(formColumns.Keys);
        var selected = formColumns.Where(pair => requested.Contains(pair.Key)).ToDictionary(pair => pair.Value.Code, pair => pair);
        if (selected.Count > 0 && employeeIds.Length > 0)
        {
            var submitted = await EmployeeAttributeRepository.ReadExchangeValuesAsync(db, filter.ClientId,
                selected.Values.Select(pair => pair.Value).ToList(), employeeIds, transaction);
            foreach (var (employeeId, fields) in submitted)
            {
                if (!values.TryGetValue(employeeId, out var row)) values[employeeId] = row = [];
                foreach (var (code, value) in fields)
                {
                    var column = selected[code];
                    row[column.Key] = column.Value.Field.FieldTypeCode == "NUMBER"
                        && decimal.TryParse(value, NumberStyles.Number, CultureInfo.InvariantCulture, out var number) ? number : value;
                }
            }
        }
        return new(columns, values);
    }

    internal static Dictionary<string, EmployeeFieldColumn> FinalEmployeeFormColumns(List<EmployeeFieldColumn> fields)
    {
        var used = FinalEmployeeColumns.Concat(FinalAmountColumns).Concat(FinalIdentifierColumns)
            .Concat(FinalOptionalColumns).Concat(FinalMasterFieldNames).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var duplicates = fields.GroupBy(f => f.Field.Label.Trim(), StringComparer.OrdinalIgnoreCase)
            .Where(g => g.Count() > 1).Select(g => g.Key).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var columns = new Dictionary<string, EmployeeFieldColumn>(StringComparer.OrdinalIgnoreCase);
        foreach (var field in fields)
        {
            var label = field.Field.Label.Trim();
            if (label.Length == 0 || duplicates.Contains(label) || !used.Add(label))
            {
                label = field.Header;
                for (var n = 2; !used.Add(label); n++) label = $"{field.Header} ({n})";
            }
            columns.Add(label, field);
        }
        return columns;
    }
}
