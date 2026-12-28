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
    public sealed record SalaryComponentPreview(string TemplateId, decimal AnnualCtc,
        Dictionary<string, decimal> Amounts, Dictionary<string, decimal?> Inputs, string? Error = null);

    public Task<Dictionary<int, decimal>> GetCurrentMonthlyGrossAsync(int clientId, CancellationToken token) =>
        ReadCurrentCompensationAsync(clientId, null, null, token);

    public async Task<Dictionary<int, SalaryComponentPreview>> PreviewSalaryComponentsAsync(int clientId, int[] employeeIds, CancellationToken token)
    {
        var rows = new Dictionary<int, SalaryComponentPreview>();
        await ReadCurrentCompensationAsync(clientId, employeeIds, rows, token);
        return rows;
    }

    private async Task<Dictionary<int, decimal>> ReadCurrentCompensationAsync(int clientId, int[]? employeeIds,
        Dictionary<int, SalaryComponentPreview>? previews, CancellationToken token)
    {
        var today = EmployeeEmploymentRules.Today;
        var month = today.ToString("yyyy-MM", CultureInfo.InvariantCulture);
        var start = new DateOnly(today.Year, today.Month, 1);
        var end = start.AddMonths(1).AddDays(-1);

        await using var db = CreateConnection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, token);
        var employees = (await db.QueryAsync<PayRunSourceEmployee>(new CommandDefinition("""
            SELECT Id, ClientId, EmployeeCode, WorkLocationId, Gender, Designation, AnnualCtc, SalaryStructureId,
                   (SELECT DateOfBirth FROM employeepersonaldetails WHERE EmployeeId=employees.Id) DateOfBirth,
                   CAST(SalaryJson AS CHAR) SalaryJson, CAST(PersonalJson AS CHAR) PersonalJson
            FROM employees WHERE ClientId=@clientId
            """ + (employeeIds is null ? "" : " AND IsActive=TRUE AND Id IN @employeeIds"),
            new { clientId, employeeIds }, tx, cancellationToken: token))).AsList();
        if (employees.Count == 0) return [];

        await LoadEmployeeBasicPayAsync(db, tx, employees, month, applyTemplatePolicy: true, effectiveOn: today);
        var divisors = await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, clientId, month, employees.Select(e => e.Id).ToArray(), includeDefaults: true);
        var setup = ReadPayrollSetup(await PayrollDataTableStore.GetSetupJsonAsync(db, tx, clientId, month));
        await LoadEsicCoverageAsync(db, tx, setup.Esic, employees, month);
        var rules = await LocationSalaryRulesRepository.ReadAsync(db, tx, clientId);
        if (rules.WageRates.Count > 0) await LoadSalaryRateContextsAsync(db, tx, rules, employees, month, [], wageProjection: true);
        var locations = await ReadRevisionLocationsAsync(db, tx, clientId);
        // A workbook projects the current assignment for a whole month, independent of attendance.
        var splits = previews is null ? (await ManualLocationAttendance.ReadAsync(db, tx, clientId, month)).MonthlySplits : null;
        var pfVersions = await PfPolicyRepository.ReadVersionsAsync(db, tx, clientId);
        var globalCeilings = await PfPolicyRepository.ReadGlobalCeilingsAsync(db, tx);
        var formulaCeiling = MonthlyPfCeiling(globalCeilings, month);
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
                    employee.PfFormulaCeiling = formulaCeiling;
                    employee.PfPolicyPeriod = EmployeePfCoverage.IsExcluded(employee.PersonalJson) ? null : pfPeriod.Value;
                    var days = ProjectionDays(divisors.GetValueOrDefault(employee.Id), end.Day);
                    gross[employee.Id] = CalculateRevisionCompensation(employee, setup, rules, locations, month, days,
                        splits?.GetValueOrDefault(employee.Id), previews).Gross;
                }
                catch (Exception error) when (error is InvalidOperationException or ArithmeticException or JsonException or ArgumentException)
                {
                    // An incompatible assignment or formula leaves just this employee's gross unavailable.
                    if (previews is not null)
                        previews[employee.Id] = new(group.Key, employee.AnnualCtc, [], [], error is InvalidOperationException
                            ? error.Message : "Check the salary formula and saved amounts for this employee.");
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
            SELECT Id, ClientId, EmployeeCode, FirstName, LastName, WorkLocationId, Gender, Designation, AnnualCtc, SalaryStructureId,
                   (SELECT DateOfBirth FROM employeepersonaldetails WHERE EmployeeId=employees.Id) DateOfBirth,
                   CAST(SalaryJson AS CHAR) SalaryJson, CAST(PersonalJson AS CHAR) PersonalJson
            FROM employees
            WHERE ClientId=@clientId AND IsActive=TRUE
            ORDER BY Id
            """, new { clientId }, tx)).AsList();
        await LoadEmployeeBasicPayAsync(db, tx, employees, effectiveMonth, applyTemplatePolicy: true);
        var templateKey = templateId.ToString(CultureInfo.InvariantCulture);
        // A revised template may apply only to the first part of this cycle.
        foreach (var employee in employees.Where(e => e.SalaryProfiles?.Profiles.Any(p => p.SalaryStructureId == templateKey) == true))
            employee.SalaryStructureId = templateKey;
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
        if (rules.WageRates.Count > 0) await LoadSalaryRateContextsAsync(db, tx, rules, employees, effectiveMonth, [], wageProjection: true);
        var oldRules = previousBindings is null ? rules : new LocationSalaryRulesDocument
        {
            ClientId = rules.ClientId,
            HardshipRates = rules.HardshipRates, WageRates = rules.WageRates,
            Revision = rules.Revision,
            FormulaRulesEnabled = rules.FormulaRulesEnabled,
            Locations = rules.Locations,
            Rules = rules.Rules,
            Bindings = [.. rules.Bindings.Where(binding => binding.TemplateId != templateKey), .. previousBindings]
        };
        var locations = await ReadRevisionLocationsAsync(db, tx, clientId);
        var splits = (await ManualLocationAttendance.ReadAsync(db, tx, clientId, effectiveMonth)).MonthlySplits;
        var start = DateOnly.FromDateTime(PayPeriodStart(effectiveMonth));
        var end = start.AddMonths(1).AddDays(-1);
        var divisors = await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, clientId, effectiveMonth, employees.Select(e => e.Id).ToArray(), includeDefaults: true);
        await LoadEsicCoverageAsync(db, tx, newSetup.Esic, employees, effectiveMonth);
        var needsPf = employees.Any(employee => !EmployeePfCoverage.IsExcluded(employee.PersonalJson));
        var versions = needsPf ? PfPolicyCalculator.ApplicableVersions(await PfPolicyRepository.ReadVersionsAsync(db, tx, clientId), templateKey, start, end) : [];
        var globalCeilings = await PfPolicyRepository.ReadGlobalCeilingsAsync(db, tx);
        var formulaCeiling = MonthlyPfCeiling(globalCeilings, effectiveMonth);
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
            var split = splits.GetValueOrDefault(employee.Id);
            int payrollDays;
            (decimal Ctc, decimal Net, decimal Gross) newAmount;
            try
            {
                payrollDays = ProjectionDays(divisors.GetValueOrDefault(employee.Id), end.Day);
                employee.PfFormulaCeiling = formulaCeiling;
                employee.PfPolicyPeriod = excludePf ? null : newPfPeriod;
                newAmount = CalculateRevisionCompensation(employee.HistoricalContextClone(), newSetup, rules, locations, effectiveMonth, payrollDays, split);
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
                    oldAmount = CalculateRevisionCompensation(employee.HistoricalContextClone(), oldSetup, oldRules, locations, effectiveMonth, payrollDays, split);
                }
                catch (Exception error) when (error is InvalidOperationException or ArithmeticException) { }
            }
            output.Add(new(employee.Id, employee.EmployeeCode, $"{employee.FirstName} {employee.LastName}".Trim(),
                oldAmount?.Ctc, newAmount.Ctc, oldAmount?.Net, newAmount.Net));
        }
        return output;
    }

    private static int ProjectionDays(AttendanceSalaryDivisor? basis, int fallback) =>
        basis is { Issue.Length: > 0 } ? throw new InvalidOperationException(basis.Issue) : basis?.Days ?? fallback;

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
            PfCappingEnabled = version.PfCappingEnabled,
            Lines = version.Lines.Select(line => new SalaryStructureLine(line.ComponentId, line.Value, line.CalculationType,
                line.Formula, line.BaseComponent, line.ProRataOverride, line.RoundingMode)).ToList()
        };
        return setup with { Structures = setup.Structures.Select(item => item.Id == structure.Id ? revised : item).ToList() };
    }

    private static (decimal Ctc, decimal Net, decimal Gross) CalculateRevisionCompensation(PayRunSourceEmployee employee,
        PayrollSetupData setup, LocationSalaryRulesDocument rules, Dictionary<int, WorkLocation> locations,
        string effectiveMonth, int payrollDays, MonthlyLocationSplit? split, Dictionary<int, SalaryComponentPreview>? previews = null)
    {
        var structure = setup.Structures.Single(item => item.Id == employee.SalaryStructureId);
        employee.PfExcluded = EmployeePfCoverage.IsExcluded(employee.PersonalJson);
        if (employee.PfExcluded) employee.PfPolicyPeriod = null;
        var structureIds = employee.SalaryProfiles?.Profiles.Select(p => p.SalaryStructureId).ToHashSet() ?? [structure.Id];
        var componentIds = setup.Structures.Where(s => structureIds.Contains(s.Id)).SelectMany(s => s.Lines)
            .Select(line => line.ComponentId).Distinct().ToArray();
        var employeeLocations = new[] { employee.WorkLocationId };
        employee.Hardship = HardshipPayrollContext.ForTemplate(rules, effectiveMonth, employee.WorkLocationId);
        var locationRulesApply = structureIds.Any(id => LocationSalaryRules.LegacyComponentIds(rules, id, componentIds, employeeLocations).Count > 0
            || LocationSalaryRules.AutomaticComponentIds(rules, componentIds, employeeLocations, requireAllLocations: false, templateId: id).Count > 0);
        if (split is not null || locationRulesApply)
        {
            employee.ManagedLocationContext = new() { Rules = rules, Locations = locations, SplitByDays = split is not null,
                TemporaryRows = split?.Inputs(payrollDays), ReferenceLocationId = split is null ? employee.WorkLocationId : null };
            employee.ManagedLocationMonth = effectiveMonth;
        }

        // An older salary map can contain previously calculated outputs. Only use its
        // editable inputs for this projection, just as after a recurring input update.
        if (previews is not null) employee.IsBulkSalaryInput = true;
        // Full-month salary structure, including the location mix when one was recorded.
        var salary = CalculateConfiguredSalary(employee, setup, effectiveMonth, payrollDays, payrollDays, payrollDays);
        var calculated = salary.Select(line => line.Component.Id).ToHashSet(StringComparer.Ordinal);
        if (split is null ? !calculated.SetEquals(componentIds) : !calculated.IsSupersetOf(componentIds))
            throw new InvalidOperationException(previews is null ? "Review this employee's Basic Pay inputs before applying the template revision."
                : "Check this employee’s Basic Pay. Some template components could not be calculated.");
        if (previews is not null)
        {
            var managed = LocationSalaryRules.LegacyComponentIds(rules, structure.Id, componentIds, employeeLocations);
            managed.UnionWith(LocationSalaryRules.AutomaticComponentIds(rules, componentIds, employeeLocations, templateId: structure.Id));
            var lines = structure.Lines.ToDictionary(line => line.ComponentId);
            var excluded = ExcludedStatutoryIds(salary.Select(row => row.Component).ToArray(), employee.PersonalJson);
            var amounts = new Dictionary<string, decimal>();
            var inputs = new Dictionary<string, decimal?>();
            var saved = employee.SalaryComponents.Count > 0 ? employee.SalaryComponents : ParseSalaryComponentMap(employee.SalaryJson);
            foreach (var row in salary)
            {
                var component = row.Component;
                var id = component.Id;
                amounts[id] = PayrollEarnedAmount(row, 1, payrollDays);
                if (id == setup.StatutoryBonusId || excluded.Contains(id)
                    || (employee.PfExcluded || employee.PfPolicyPeriod is not null) && IsPfContribution(component)
                    || setup.Esic is { Enabled: true } && IsEsicContribution(component)) continue;
                if (!lines.TryGetValue(id, out var line) || managed.Contains(id) || !IsEmployeeTemplateManualInput(line, component)) continue;
                // An explicit zero is a saved override, whereas a missing value inherits the template.
                var expression = ComponentFormula(line, component).Trim().TrimStart('=').Trim();
                inputs[id] = TryReadEmployeeTemplateAmount(saved, id, component.Code, out var amount)
                    ? amount : decimal.TryParse(expression, NumberStyles.Number, CultureInfo.InvariantCulture, out var literal) ? literal : null;
            }
            previews[employee.Id] = new(structure.Id, employee.AnnualCtc, amounts, inputs);
        }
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
        var cycles = applyTemplatePolicy && effectiveOn is null
            ? await ReadEmployeePayrollCyclesAsync(connection, transaction, employees[0].ClientId, employeeIds, payPeriod)
            : new Dictionary<int, EmployeeCycleRow>();
        var ranges = employees.ToDictionary(e => e.Id, e => cycles.TryGetValue(e.Id, out var cycle)
            ? CycleRangeFor(payPeriod, (int)cycle.StartDay, (int)cycle.EndDay) : new AttendanceCycleRange(periodStart, periodEnd));
        var history = (await connection.QueryAsync<EmployeeBasicPayInfotypeRow>($@"
SELECT Id, EmployeeId, EffectiveFrom, EffectiveTo, SalaryStructureId, AnnualCtc, ActionType, CAST(SalaryJson AS CHAR) SalaryJson, {EmployeeRepository.IsBulkSalaryInputSql} IsBulkSalaryInput,
EXISTS (SELECT 1 FROM employee_it0008_basic_pay p WHERE p.ClientId=h.ClientId AND p.EmployeeId=h.EmployeeId AND p.ActionType=@ProfileAction) HasDatedProfiles
FROM employee_it0008_basic_pay h
WHERE EmployeeId IN @EmployeeIds AND h.ClientId=@ClientId
  AND (EffectiveTo IS NULL OR EffectiveTo >= EffectiveFrom)
  AND EffectiveFrom <= @PeriodEnd AND (EffectiveTo IS NULL OR EffectiveTo >= @PeriodStart)
ORDER BY EmployeeId, EffectiveFrom DESC, Id DESC", new { EmployeeIds = employeeIds, ClientId = employees[0].ClientId,
            ProfileAction = EmployeeRepository.ProfileAction, PeriodStart = ranges.Values.Min(r => r.Start), PeriodEnd = ranges.Values.Max(r => r.End) }, transaction))
            .Where(row => row.EffectiveFrom <= ranges[row.EmployeeId].End && !(row.EffectiveTo < ranges[row.EmployeeId].Start))
            .ToLookup(row => row.EmployeeId);
        var basicPayRows = history.ToDictionary(group => group.Key, group => group.First());
        var missingPeriods = effectiveOn.HasValue || !applyTemplatePolicy ? [] : employeeIds.Where(id => !basicPayRows.ContainsKey(id)).ToArray();
        var otherPeriods = missingPeriods.Length == 0 ? new Dictionary<int, bool>() :
            (await connection.QueryAsync<(int EmployeeId, bool Profile)>(@"SELECT EmployeeId, MAX(ActionType=@profile)
FROM employee_it0008_basic_pay WHERE ClientId=@ClientId AND EmployeeId IN @Ids AND (EffectiveTo IS NULL OR EffectiveTo>=EffectiveFrom)
GROUP BY EmployeeId", new { employees[0].ClientId, Ids = missingPeriods, profile = EmployeeRepository.ProfileAction }, transaction))
            .ToDictionary(row => row.EmployeeId, row => row.Profile);
        foreach (var employee in employees)
        {
            employee.SalaryProfiles = null;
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
            var policy = templatePolicies.GetValueOrDefault(employee.Id);
            if (applyTemplatePolicy && effectiveOn is null && basicPay is not null && basicPay.ActionType != "Closed Excel Salary")
            {
                var range = ranges[employee.Id];
                var profiles = history[employee.Id].Where(row => row.ActionType != "Closed Excel Salary").ToList();
                if (profiles.Count > 1 || basicPay.HasDatedProfiles)
                {
                    foreach (var profile in profiles.Where(r => r.ActionType != EmployeeRepository.ProfileAction))
                    {
                        profile.SalaryStructureId = FirstText(profile.SalaryStructureId, policy ?? "");
                        if (recurringSalary.TryGetValue(employee.Id, out var prior))
                        {
                            profile.SalaryStructureId = EmployeeRepository.RecurringSalaryTemplate(prior, profile.SalaryStructureId, policy);
                            profile.AnnualCtc = prior.AnnualCtc ?? profile.AnnualCtc;
                            profile.SalaryJson = JsonSerializer.Serialize(EmployeeRepository.ApplyRecurringSalaryAmounts(ParseSalaryComponentMap(profile.SalaryJson), prior));
                        }
                    }
                    employee.SalaryProfiles = new(range.Start, range.End, profiles);
                }
            }
            if (employee.SalaryProfiles is { Profiles.Count: > 0 } && basicPay is not null)
            {
                employee.SalaryStructureId = basicPay.SalaryStructureId;
                employee.SalaryInputTemplateId = basicPay.SalaryStructureId;
                employee.AnnualCtc = basicPay.AnnualCtc;
                employee.SalaryJson = basicPay.SalaryJson;
                employee.SalaryComponents = ParseSalaryComponentMap(basicPay.SalaryJson);
                employee.IsBulkSalaryInput = true;
                continue;
            }
            if (basicPay?.ActionType == EmployeeRepository.ProfileAction) continue;
            if (otherPeriods.GetValueOrDefault(employee.Id))
            {
                employee.AnnualCtc = 0;
                employee.SalaryComponents = [];
                employee.SalaryJson = "{}";
                employee.SalaryStructureId = "";
                employee.SalaryProfiles = new(periodStart, periodEnd, []);
                continue;
            }
            if (!string.IsNullOrWhiteSpace(policy))
            {
                if (otherPeriods.ContainsKey(employee.Id))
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
        if (applyTemplatePolicy && effectiveOn is null)
            await LoadProfileAttendanceAsync(connection, transaction, employees, payPeriod);
    }
}
