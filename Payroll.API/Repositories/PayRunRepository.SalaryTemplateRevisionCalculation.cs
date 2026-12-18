using System.Data;
using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    public async Task<Dictionary<int, decimal>> GetCurrentMonthlyGrossAsync(int clientId, CancellationToken token)
    {
        var today = EmployeeEmploymentRules.Today;
        var month = today.ToString("yyyy-MM", CultureInfo.InvariantCulture);
        var start = new DateOnly(today.Year, today.Month, 1);
        var end = start.AddMonths(1).AddDays(-1);
        var days = end.Day;

        await using var db = CreateConnection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, token);
        var employees = (await db.QueryAsync<PayRunSourceEmployee>(new CommandDefinition("""
            SELECT Id, ClientId, EmployeeCode, WorkLocationId, AnnualCtc, SalaryStructureId,
                   (SELECT DateOfBirth FROM employeepersonaldetails WHERE EmployeeId=employees.Id) DateOfBirth,
                   CAST(SalaryJson AS CHAR) SalaryJson, CAST(PersonalJson AS CHAR) PersonalJson
            FROM employees WHERE ClientId=@clientId
            """, new { clientId }, tx, cancellationToken: token))).AsList();
        if (employees.Count == 0) return [];

        await LoadEmployeeBasicPayAsync(db, tx, employees, month, applyTemplatePolicy: true, effectiveOn: today);
        var setup = ReadPayrollSetup(await PayrollDataTableStore.GetSetupJsonAsync(db, tx, clientId, month));
        await LoadEsicCoverageAsync(db, tx, setup.Esic, employees, month);
        var rules = await LocationSalaryRulesRepository.ReadAsync(db, tx, clientId);
        var locations = await ReadRevisionLocationsAsync(db, tx, clientId);
        var pfVersions = await PfPolicyRepository.ReadVersionsAsync(db, tx, clientId);
        var globalCeilings = await PfPolicyRepository.ReadGlobalCeilingsAsync(db, tx);
        var templateIds = setup.Structures.Where(structure => structure.Active && structure.Lines.Count > 0)
            .Select(structure => structure.Id).ToHashSet(StringComparer.Ordinal);
        var gross = new Dictionary<int, decimal>(employees.Count);
        foreach (var group in employees.Where(employee => templateIds.Contains(employee.SalaryStructureId))
            .GroupBy(employee => employee.SalaryStructureId, StringComparer.Ordinal))
        {
            token.ThrowIfCancellationRequested();
            var pfPeriod = new Lazy<PfPolicyPeriod?>(() =>
            {
                var versions = PfPolicyCalculator.ApplicableVersions(pfVersions, group.Key, start, end);
                if (versions.Count == 0 && globalCeilings.Count > 0)
                    versions = ApplicableGlobalPfVersions(setup, setup.Structures.Single(row => row.Id == group.Key), globalCeilings, start, end);
                return FullMonthRevisionPfPeriod(versions, start, end);
            });

            foreach (var employee in group)
            {
                token.ThrowIfCancellationRequested();
                try
                {
                    employee.PfPolicyPeriod = EmployeePfCoverage.IsExcluded(employee.PersonalJson) ? null : pfPeriod.Value;
                    gross[employee.Id] = CalculateRevisionCompensation(employee, setup, rules, locations, month, days).Gross;
                }
                catch (Exception error) when (error is InvalidOperationException or ArithmeticException or JsonException or ArgumentException)
                {
                    // An incompatible assignment or formula leaves just this employee's gross unavailable.
                }
            }
        }
        return gross;
    }

    internal static async Task<int[]> ReadSalaryTemplateRevisionEmployeeIdsAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, long templateId, string effectiveMonth)
    {
        var employees = await ReadSalaryTemplateRevisionEmployeesAsync(db, tx, clientId, templateId, effectiveMonth);
        return employees.Select(employee => employee.Id).ToArray();
    }

    private static async Task<List<PayRunSourceEmployee>> ReadSalaryTemplateRevisionEmployeesAsync(MySqlConnection db,
        MySqlTransaction tx, int clientId, long templateId, string effectiveMonth)
    {
        if (!await TableExistsAsync(db, tx, "employees")) return [];
        var employees = (await db.QueryAsync<PayRunSourceEmployee>("""
            SELECT Id, ClientId, EmployeeCode, FirstName, LastName, WorkLocationId, AnnualCtc, SalaryStructureId,
                   (SELECT DateOfBirth FROM employeepersonaldetails WHERE EmployeeId=employees.Id) DateOfBirth,
                   CAST(SalaryJson AS CHAR) SalaryJson, CAST(PersonalJson AS CHAR) PersonalJson
            FROM employees
            WHERE ClientId=@clientId AND IsActive=TRUE
            ORDER BY Id
            """, new { clientId }, tx)).AsList();
        await LoadEmployeeBasicPayAsync(db, tx, employees, effectiveMonth, applyTemplatePolicy: true);
        var templateKey = templateId.ToString(CultureInfo.InvariantCulture);
        return employees.Where(employee => employee.SalaryStructureId == templateKey).ToList();
    }

    internal static async Task<IReadOnlyList<SalaryTemplateCtcImpactRow>> CalculateSalaryTemplateCtcImpactAsync(
        MySqlConnection db, MySqlTransaction tx, int clientId, long templateId, string effectiveMonth,
        SalaryTemplateCreateRequest previous, SalaryTemplateCreateRequest proposed,
        IReadOnlyList<LocationSalaryBinding>? previousBindings = null)
    {
        var employees = await ReadSalaryTemplateRevisionEmployeesAsync(db, tx, clientId, templateId, effectiveMonth);
        if (employees.Count == 0) return [];

        var setup = ReadPayrollSetup(await PayrollDataTableStore.GetSetupJsonAsync(db, tx));
        var templateKey = templateId.ToString(CultureInfo.InvariantCulture);
        var structure = setup.Structures.SingleOrDefault(row => row.Id == templateKey)
            ?? throw new InvalidOperationException("Reload the selected salary template.");
        var oldSetup = WithRevisionStructure(setup, structure, previous);
        var newSetup = WithRevisionStructure(setup, structure, proposed);
        var rules = await LocationSalaryRulesRepository.ReadAsync(db, tx, clientId);
        var oldRules = previousBindings is null ? rules : new LocationSalaryRulesDocument
        {
            ClientId = rules.ClientId,
            HardshipRates = rules.HardshipRates,
            Revision = rules.Revision,
            FormulaRulesEnabled = rules.FormulaRulesEnabled,
            Locations = rules.Locations,
            Rules = rules.Rules,
            Bindings = [.. rules.Bindings.Where(binding => binding.TemplateId != templateKey), .. previousBindings]
        };
        var locations = await ReadRevisionLocationsAsync(db, tx, clientId);
        var start = DateOnly.FromDateTime(PayPeriodStart(effectiveMonth));
        var end = start.AddMonths(1).AddDays(-1);
        var payrollDays = end.Day;
        await LoadEsicCoverageAsync(db, tx, newSetup.Esic, employees, effectiveMonth);
        var needsPf = employees.Any(employee => !EmployeePfCoverage.IsExcluded(employee.PersonalJson));
        var versions = needsPf ? PfPolicyCalculator.ApplicableVersions(await PfPolicyRepository.ReadVersionsAsync(db, tx, clientId), templateKey, start, end) : [];
        var globalCeilings = needsPf && versions.Count == 0 ? await PfPolicyRepository.ReadGlobalCeilingsAsync(db, tx) : [];
        PfPolicyPeriod? PfPeriod(PayrollSetupData basis) => FullMonthRevisionPfPeriod(versions.Count > 0 ? versions
            : ApplicableGlobalPfVersions(basis, basis.Structures.Single(row => row.Id == templateKey), globalCeilings, start, end), start, end);
        var newPfPeriod = needsPf ? PfPeriod(newSetup) : null;
        PfPolicyPeriod? oldPfPeriod = null;
        var oldPolicyAvailable = true;
        try { if (needsPf && previous.Active) oldPfPeriod = PfPeriod(oldSetup); }
        catch (InvalidOperationException) { oldPolicyAvailable = false; }

        var output = new List<SalaryTemplateCtcImpactRow>(employees.Count);
        foreach (var employee in employees)
        {
            var excludePf = EmployeePfCoverage.IsExcluded(employee.PersonalJson);
            (decimal Ctc, decimal Net, decimal Gross) newAmount;
            try
            {
                employee.PfPolicyPeriod = excludePf ? null : newPfPeriod;
                newAmount = CalculateRevisionCompensation(employee.HistoricalContextClone(), newSetup, rules, locations, effectiveMonth, payrollDays);
            }
            catch (InvalidOperationException error)
            {
                throw new InvalidOperationException($"{employee.EmployeeCode}: {error.Message}", error);
            }

            (decimal Ctc, decimal Net, decimal Gross)? oldAmount = null;
            if (previous.Active && (excludePf || oldPolicyAvailable))
            {
                try
                {
                    employee.PfPolicyPeriod = excludePf ? null : oldPfPeriod;
                    oldAmount = CalculateRevisionCompensation(employee.HistoricalContextClone(), oldSetup, oldRules, locations, effectiveMonth, payrollDays);
                }
                catch (Exception error) when (error is InvalidOperationException or ArithmeticException) { }
            }
            output.Add(new(employee.Id, employee.EmployeeCode, $"{employee.FirstName} {employee.LastName}".Trim(),
                oldAmount?.Ctc, newAmount.Ctc, oldAmount?.Net, newAmount.Net));
        }
        return output;
    }

    private static async Task<Dictionary<int, WorkLocation>> ReadRevisionLocationsAsync(MySqlConnection db, MySqlTransaction tx, int clientId) =>
        (await db.QueryAsync<WorkLocation>("""
            SELECT Id, ClientId, Name, State, City, IsActive FROM worklocations
            WHERE ClientId=@clientId AND IsActive=TRUE
            """, new { clientId }, tx)).ToDictionary(location => location.Id);

    private static PfPolicyPeriod? FullMonthRevisionPfPeriod(IReadOnlyList<PfPolicyVersion> applicable,
        DateOnly start, DateOnly end)
    {
        return applicable.Count == 0 ? null : new PfPolicyPeriod(start, end, applicable,
            applicable.Count == 1 ? [] : Enumerable.Range(0, end.Day)
                .Select(offset => new PfPolicyAttendanceDay(start.AddDays(offset), 1, "Full-month preview")).ToArray());
    }

    private static PayrollSetupData WithRevisionStructure(PayrollSetupData setup, SalaryStructureSetup structure,
        SalaryTemplateCreateRequest version)
    {
        var revised = structure with
        {
            AnnualCtc = version.AnnualCtc,
            Active = version.Active,
            Lines = version.Lines.Select(line => new SalaryStructureLine(line.ComponentId, line.Value, line.CalculationType,
                line.Formula, line.BaseComponent, line.ProRataOverride, line.RoundingMode)).ToList()
        };
        return setup with { Structures = setup.Structures.Select(item => item.Id == structure.Id ? revised : item).ToList() };
    }

    private static (decimal Ctc, decimal Net, decimal Gross) CalculateRevisionCompensation(PayRunSourceEmployee employee,
        PayrollSetupData setup, LocationSalaryRulesDocument rules, Dictionary<int, WorkLocation> locations,
        string effectiveMonth, int payrollDays)
    {
        var structure = setup.Structures.Single(item => item.Id == employee.SalaryStructureId);
        employee.PfExcluded = EmployeePfCoverage.IsExcluded(employee.PersonalJson);
        if (employee.PfExcluded) employee.PfPolicyPeriod = null;
        var componentIds = structure.Lines.Select(line => line.ComponentId).ToArray();
        var employeeLocations = new[] { employee.WorkLocationId };
        employee.Hardship = HardshipPayrollContext.ForTemplate(rules, effectiveMonth, employee.WorkLocationId);
        var locationRulesApply = LocationSalaryRules.LegacyComponentIds(rules, structure.Id, componentIds, employeeLocations).Count > 0
            || LocationSalaryRules.AutomaticComponentIds(rules, componentIds, employeeLocations, requireAllLocations: false, templateId: structure.Id).Count > 0;
        if (locationRulesApply)
        {
            employee.ManagedLocationContext = new() { Rules = rules, Locations = locations, ReferenceLocationId = employee.WorkLocationId };
            employee.ManagedLocationMonth = effectiveMonth;
        }

        // Full-month salary structure at the employee's current Work Location.
        // Attendance, period adjustments and tax projection belong to the pay run.
        var salary = CalculateConfiguredSalary(employee, setup, effectiveMonth, payrollDays, payrollDays, payrollDays);
        if (!salary.Select(line => line.Component.Id).ToHashSet(StringComparer.Ordinal).SetEquals(componentIds))
            throw new InvalidOperationException("Review this employee's Basic Pay inputs before applying the template revision.");
        var gross = salary.Where(line => IsPayableEarningCategory(line.Component.Category)).Sum(line => PayrollEarnedAmount(line, 1, payrollDays));
        var employerCosts = salary.Where(line => line.Component.Category == "Benefit").Sum(line => PayrollEarnedAmount(line, 1, payrollDays));
        var deductions = salary.Where(line => IsDeductionCategory(line.Component.Category)).Sum(line => PayrollEarnedAmount(line, 1, payrollDays));
        return (gross + employerCosts, Math.Max(0, gross - deductions), gross);
    }

    private static async Task LoadEmployeeBasicPayAsync(MySqlConnection connection, MySqlTransaction transaction,
        List<PayRunSourceEmployee> employees, string payPeriod, bool applyTemplatePolicy, DateTime? effectiveOn = null)
    {
        if (employees.Count == 0) return;
        var employeeIds = employees.Select(employee => employee.Id).ToArray();
        var templatePolicies = applyTemplatePolicy
            ? await EmployeeRepository.ReadTemplatePoliciesAsync(connection, employees[0].ClientId, employeeIds, transaction)
            : new Dictionary<int, string>();
        var salaryRows = (await connection.QueryAsync<EmployeeSalaryTableRow>("SELECT EmployeeId,ComponentId,Amount FROM employeesalarycomponents WHERE EmployeeId IN @EmployeeIds", new { EmployeeIds = employeeIds }, transaction)).GroupBy(row => row.EmployeeId).ToDictionary(group => group.Key, group => group.ToDictionary(row => row.ComponentId, row => row.Amount, StringComparer.OrdinalIgnoreCase));
        var periodStart = effectiveOn ?? PayPeriodStart(payPeriod);
        var periodEnd = effectiveOn ?? periodStart.AddMonths(1).AddDays(-1);
        var recurringSalary = applyTemplatePolicy
            ? await EmployeeRepository.ReadRecurringSalaryAsync(connection, transaction, employees[0].ClientId, employeeIds)
            : [];
        var basicPayRows = (await connection.QueryAsync<EmployeeBasicPayInfotypeRow>($@"
SELECT Id, EmployeeId, SalaryStructureId, AnnualCtc, ActionType, CAST(SalaryJson AS CHAR) SalaryJson, {EmployeeRepository.IsBulkSalaryInputSql} IsBulkSalaryInput
FROM employee_it0008_basic_pay h
WHERE EmployeeId IN @EmployeeIds
  AND (@UseCurrentSalary=FALSE OR h.ClientId=@ClientId)
  AND EffectiveFrom <= @PeriodEnd
  AND (EffectiveTo IS NULL OR EffectiveTo >= @PeriodStart)
ORDER BY EmployeeId, EffectiveFrom DESC, Id DESC", new { EmployeeIds = employeeIds, ClientId = employees[0].ClientId,
            UseCurrentSalary = effectiveOn.HasValue, PeriodStart = periodStart, PeriodEnd = periodEnd }, transaction))
            .GroupBy(row => row.EmployeeId)
            .ToDictionary(group => group.Key, group => group.First());
        var missingPeriods = effectiveOn.HasValue ? [] : templatePolicies.Keys.Where(id => !basicPayRows.ContainsKey(id)).ToArray();
        var employeesWithOtherSalaryPeriods = missingPeriods.Length == 0 ? new HashSet<int>() :
            (await connection.QueryAsync<int>("SELECT DISTINCT EmployeeId FROM employee_it0008_basic_pay WHERE EmployeeId IN @Ids", new { Ids = missingPeriods }, transaction)).ToHashSet();
        foreach (var employee in employees)
        {
            employee.EffectiveSalaryHistoryId=0;
            employee.IsBulkSalaryInput = false;
            employee.SalaryInputTemplateId = null;
            employee.SalaryComponents = salaryRows.GetValueOrDefault(employee.Id) ?? [];
            if (basicPayRows.TryGetValue(employee.Id, out var basicPay))
            {
                employee.EffectiveSalaryHistoryId=basicPay.Id;
                employee.IsBulkSalaryInput = basicPay.IsBulkSalaryInput;
                employee.SalaryStructureId = basicPay.SalaryStructureId;
                if (!effectiveOn.HasValue || basicPay.IsBulkSalaryInput)
                {
                    employee.AnnualCtc = basicPay.AnnualCtc;
                    employee.SalaryJson = string.IsNullOrWhiteSpace(basicPay.SalaryJson) ? "{}" : basicPay.SalaryJson;
                    employee.SalaryComponents = ParseSalaryComponentMap(employee.SalaryJson);
                    if (employee.SalaryComponents.Count == 0 && !basicPay.IsBulkSalaryInput && !templatePolicies.ContainsKey(employee.Id))
                        employee.SalaryComponents = salaryRows.GetValueOrDefault(employee.Id) ?? [];
                }
            }
            if (templatePolicies.TryGetValue(employee.Id, out var policy) && !string.IsNullOrWhiteSpace(policy))
            {
                if (employeesWithOtherSalaryPeriods.Contains(employee.Id))
                {
                    // Apply the rule's defaults without borrowing another month's salary.
                    employee.AnnualCtc = 0;
                    employee.SalaryJson = "{}";
                    employee.SalaryComponents = [];
                    employee.SalaryStructureId = "";
                }
                employee.SalaryInputTemplateId = employee.SalaryStructureId ?? "";
                employee.SalaryStructureId = policy;
            }
            if ((effectiveOn.HasValue || basicPay?.ActionType != "Closed Excel Salary") && recurringSalary.TryGetValue(employee.Id, out var recurring))
            {
                var recurringTemplate = EmployeeRepository.RecurringSalaryTemplate(recurring, employee.SalaryStructureId, policy);
                if (recurringTemplate != employee.SalaryStructureId)
                {
                    employee.SalaryInputTemplateId ??= employee.SalaryStructureId ?? "";
                    employee.SalaryStructureId = recurringTemplate;
                }
                employee.AnnualCtc = recurring.AnnualCtc ?? employee.AnnualCtc;
                var basis = employee.SalaryComponents.Count > 0 ? employee.SalaryComponents : ParseSalaryComponentMap(employee.SalaryJson);
                employee.SalaryComponents = EmployeeRepository.ApplyRecurringSalaryAmounts(basis, recurring);
                employee.SalaryJson = JsonSerializer.Serialize(employee.SalaryComponents);
                employee.IsBulkSalaryInput = true;
            }
        }
    }
}
