using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    // A current Main-template input path. Never writes or impersonates reviewed
    // Excel/source assignments, source batches or immutable allocation origins.
    private sealed class ManagedLocationSalaryContext
    {
        public required LocationSalaryRulesDocument Rules { get; init; }
        public required Dictionary<int, WorkLocation> Locations { get; init; }
        public List<ManualLocationAttendanceRow> SavedRows { get; init; } = [];
        public List<PayrollSimulationLocationInput>? TemporaryRows { get; init; }
        public bool SplitByDays { get; init; }
        public int? ReferenceLocationId { get; init; }
    }

    private async Task LoadManagedLocationSalaryContextAsync(MySqlConnection db, MySqlTransaction tx,
        List<PayRunSourceEmployee> employees, string month)
    {
        if (employees.Count == 0 || !await TableExistsAsync(db, tx, "modulesettings")) return;
        foreach (var client in employees.GroupBy(e => e.ClientId))
        {
            var rules = await LocationSalaryRulesRepository.ReadAsync(db, tx, client.Key);
            var priorTemplates = await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(db, tx, client.Key, month);
            foreach (var version in priorTemplates)
            {
                var key = version.TemplateId.ToString(CultureInfo.InvariantCulture);
                rules.Bindings.RemoveAll(binding => binding.TemplateId == key);
                rules.Bindings.AddRange(version.PreviousBindings);
            }
            var attendance = await ManualLocationAttendance.ReadForPayrollAsync(db, tx, client.Key, month, client.Select(e=>e.Id).ToArray());
            await LoadSalaryRateContextsAsync(db, tx, rules, client.ToList(), month, attendance.Rows);
            if (rules.Bindings.All(b => b.Source != "LocationRule") && !LocationSalaryRules.HasAutomaticRules(rules) && attendance.Rows.Count == 0 && attendance.MonthlySplits.Count == 0) continue;
            var templateIds = client.Select(employee => employee.SalaryStructureId).Where(id => !string.IsNullOrWhiteSpace(id)).Distinct().ToArray();
            var templateComponents = templateIds.Length == 0 ? new Dictionary<string, string[]>() :
                (await db.QueryAsync<(string TemplateId, string ComponentId)>("SELECT CAST(StructureId AS CHAR) TemplateId,ComponentId FROM salarystructurelines WHERE StructureId IN @Ids",
                    new { Ids = templateIds }, tx)).GroupBy(row => row.TemplateId).ToDictionary(group => group.Key, group => group.Select(row => row.ComponentId).ToArray());
            foreach (var version in priorTemplates)
                templateComponents[version.TemplateId.ToString(CultureInfo.InvariantCulture)] = version.Previous.Lines.Select(line => line.ComponentId).ToArray();
            var locations = (await db.QueryAsync<WorkLocation>("SELECT Id,ClientId,Name,City,State,IsActive FROM worklocations WHERE ClientId=@ClientId AND IsActive=TRUE",
                new { ClientId = client.Key }, tx)).ToDictionary(l => l.Id);
            foreach (var employee in client)
            {
                var savedRows = attendance.Rows.Where(r => r.EmployeeId == employee.Id).ToList();
                if (attendance.MonthlySplits.TryGetValue(employee.Id, out var split))
                {
                    if (savedRows.Count > 0 || employee.LocationParts is { ManagedRules: false })
                        throw new InvalidOperationException($"{employee.EmployeeCode}: review conflicting monthly and dated location inputs.");
                    employee.ManagedLocationContext = new() { Rules = rules, Locations = locations,
                        TemporaryRows = split.Inputs(), SplitByDays = true };
                    employee.ManagedLocationMonth = month;
                    continue;
                }
                var componentIds = templateComponents.GetValueOrDefault(employee.SalaryStructureId ?? "", []);
                var employeeLocations = savedRows.Count > 0 ? savedRows.Select(row => row.WorkLocationId).Distinct().ToArray() : [employee.WorkLocationId];
                var bound = LocationSalaryRules.LegacyComponentIds(rules, employee.SalaryStructureId ?? "", componentIds, employeeLocations).Count > 0;
                var automatic = LocationSalaryRules.AutomaticComponentIds(rules, componentIds, employeeLocations, requireAllLocations: false, templateId: employee.SalaryStructureId).Count > 0;
                if (!bound && !automatic && savedRows.Count == 0) continue;
                if (employee.LocationParts is { ManagedRules: false })
                {
                    if (!bound) continue;
                    throw new InvalidOperationException($"{employee.EmployeeCode}: assign the intended Main template before using manual location rules. Historical source parts cannot be relabelled as current inputs.");
                }
                if (!bound && savedRows.Count == 0 && (employee.NamedInputs is not null || employee.PayableOnlyAttendance is not null)) continue;
                employee.ManagedLocationContext = new() { Rules = rules, Locations = locations, SavedRows = savedRows,
                    ReferenceLocationId = employee.WorkLocationId > 0 ? employee.WorkLocationId : null };
                employee.ManagedLocationMonth = month;
            }
        }
    }

    private static PayrollLocationPartPeriod BuildManagedLocationParts(PayRunSourceEmployee employee, PayrollSetupData setup,
        int payrollDays, decimal? presentDays, decimal payableDays)
    {
        var context = employee.ManagedLocationContext!;
        if (context.Rules.ClientId != employee.ClientId) throw new InvalidOperationException("Location salary formulas belong to another client.");
        if (!presentDays.HasValue) throw new InvalidOperationException("Location payroll needs known present days for each location.");
        if (employee.NamedInputs is not null || employee.PayableOnlyAttendance is not null)
            throw new InvalidOperationException("Current location rules cannot replace a historical source-proof calculation. Use the Main template and current location attendance.");
        var structure = setup.Structures.SingleOrDefault(s => s.Active && s.Id == employee.SalaryStructureId)
            ?? throw new InvalidOperationException("Select one active Main salary template for these location inputs.");
        var bindings = context.Rules.Bindings.Where(b => b.TemplateId == structure.Id).ToDictionary(b => b.ComponentId);
        List<PayrollSimulationLocationInput> inputs;
        if (context.TemporaryRows is { } temporary) inputs = temporary;
        else if (context.SavedRows.Count > 0)
        {
            var total = ManualLocationAttendance.Validate(employee.ManagedLocationMonth, context.SavedRows).Single();
            if (!total.Complete) throw new InvalidOperationException("Location attendance is pending. Complete every expected location, or enter explicit temporary location days in the simulator.");
            if (total.PayrollDivisor != payrollDays || total.PresentDays != presentDays || total.PayableDays != payableDays)
                throw new InvalidOperationException("Saved location days do not match the monthly attendance/divisor. Review location attendance; an aggregate override cannot silently redistribute days.");
            inputs = context.SavedRows.Select(row => new PayrollSimulationLocationInput(row.WorkLocationId,
                row.Days.Keys.Sum(day => ManualLocationAttendance.Units(row, day).Present),
                row.Days.Keys.Sum(day => ManualLocationAttendance.Units(row, day).Payable))).ToList();
        }
        else inputs = [new(context.ReferenceLocationId ?? employee.WorkLocationId, presentDays.Value, payableDays)];
        var payableLimit = employee.AllowPayableAbovePayrollDays ? SalaryDivisorRules.MaximumPayableUnits : payrollDays;
        if (inputs.Count is < 1 or > 50 || payableDays > payableLimit || inputs.Any(r => r.WorkLocationId <= 0 || !context.Locations.ContainsKey(r.WorkLocationId)
                || r.PresentDays < 0 || r.PayableDays < 0 || r.PresentDays > payrollDays || r.PayableDays > payableLimit
                || decimal.Round(r.PresentDays, 4) != r.PresentDays || decimal.Round(r.PayableDays, 4) != r.PayableDays)
            || inputs.Select(r => r.WorkLocationId).Distinct().Count() != inputs.Count
            || inputs.Sum(r => r.PresentDays) != presentDays || inputs.Sum(r => r.PayableDays) != payableDays)
            throw new InvalidOperationException("Choose each client work location once. Location present/payable totals must equal this employee's monthly attendance and fit its one divisor.");
        var salary = employee.SalaryComponents.Count > 0 ? employee.SalaryComponents : ParseSalaryComponentMap(employee.SalaryJson);
        var period = new PayrollLocationPartPeriod { Origin = "MainLocationRules", LocationRulesRevision = context.Rules.Revision,
            ClientId = employee.ClientId, EmployeeId = employee.Id, PayPeriod = employee.ManagedLocationMonth };
        foreach (var input in inputs)
        {
            var location = context.Locations[input.WorkLocationId];
            if (location.ClientId != employee.ClientId || !location.IsActive) throw new InvalidOperationException("Choose an active work location belonging to this client.");
            var part = new PayrollLocationPart { PartKey = "main-location:" + location.Id, AssignmentId = "main:" + structure.Id + ":" + location.Id,
                WorkLocationId = location.Id, WorkState = location.State, SalaryStructureId = structure.Id,
                AnnualCtc = employee.SimulationAnnualCtc ?? employee.AnnualCtc, PayrollDays = payrollDays,
                PresentDays = input.PresentDays, PayableDays = input.PayableDays, UsesMainTemplateInputs = true };
            foreach (var line in structure.Lines)
            {
                var component = setup.Components.Single(c => c.Id == line.ComponentId && c.Active);
                if (employee.PfExcluded && IsPfContribution(component) || setup.Esic is { Enabled: true } && IsEsicContribution(component))
                {
                    part.ComponentScopes[component.Id] = "Monthly";
                    continue;
                }
                var type = NormalizeCalculationType(FirstText(line.CalculationType, component.CalculationType));
                var formula = ComponentFormula(line, component);
                bindings.TryGetValue(component.Id, out var binding);
                var automatic = LocationSalaryRules.ResolveAutomatic(context.Rules, component.Id, location.Id, structure.Id);
                var resolved = automatic ?? (binding?.Source == "LocationRule" ? LocationSalaryRules.Resolve(context.Rules, structure.Id, component.Id, location.Id) : null);
                var defaultMonthly = IsDeductionCategory(component.Category) || component.Category == "Benefit"
                    || !string.IsNullOrEmpty(component.StatutoryType) && component.StatutoryType != "None"
                    || type != "Daily Rate" && !(NullableBool(line.ProRataOverride) ?? component.ProRata);
                var legacyScope = automatic is null && (resolved is not null || !LocationSalaryRules.UsesFormulaRules(context.Rules));
                part.ComponentScopes[component.Id] = legacyScope && binding is not null
                    ? binding.Scope == "Monthly" ? "Monthly" : "SourceFormulaPerPart"
                    : defaultMonthly ? "Monthly" : "SourceFormulaPerPart";
                if (context.SplitByDays && IsPayableEarningCategory(component.Category))
                {
                    var expression = resolved?.Rule.Formula ?? formula;
                    // Hours belong to the employee/month, never repeat them at each site.
                    if (UsesOvertimeHours(expression)) part.ComponentScopes[component.Id] = "Monthly";
                    else if (ReferencesHardshipRate(expression)) part.ComponentScopes[component.Id] = "SourceFormulaPerPart";
                }
                if (automatic is null && IsEmployeeTemplateManualInput(line, component) && TryReadEmployeeTemplateAmount(salary, component.Id, component.Code, out var amount))
                    part.SalaryInputs[component.Id] = amount ?? throw new InvalidOperationException($"{component.Code}: conflicting employee input aliases.");
                else if (type == "Daily Rate" && LocationSalaryRules.UsesFormulaRules(context.Rules)
                    && decimal.TryParse(formula, NumberStyles.Number, CultureInfo.InvariantCulture, out var inheritedRate) && inheritedRate == 0)
                    part.SalaryInputs[component.Id] = 0;
                if (resolved is null) continue;
                if(employee.PfPolicyPeriod?.Versions.Any(v=>v.Contributions.Any(c=>c.ComponentId==component.Id))==true)
                    throw new InvalidOperationException($"{component.Code}: remove this location formula/value. The published statutory PF policy owns this contribution and uses the combined location earnings base.");
                var rule = resolved.Rule;
                if (rule.CalculationType == "Formula")
                {
                    var expression = rule.Formula?.Trim();
                    if (string.IsNullOrWhiteSpace(expression)) continue;
                    PayrollFormulaEvaluator.Validate(expression);
                    part.LocationFormulas[component.Id] = expression;
                    part.SalaryInputs.Remove(component.Id);
                    continue;
                }
                var value = rule.Value ?? throw new InvalidOperationException($"{component.Code}: location rule amount/rate is missing; zero must be explicit.");
                var token = LocationSalaryRules.OperandToken(component.Code, rule.CalculationType);
                part.LocationOperands[token] = value;
                if (rule.CalculationType == "Percent" || !IsEmployeeTemplateManualInput(line, component))
                {
                    if (!FormulaReferences(formula).Contains(token, StringComparer.OrdinalIgnoreCase))
                        throw new InvalidOperationException($"{component.Code}: use {token} in this Main template formula, or select Employee/template input. Existing formulas were retained.");
                    part.SalaryInputs.Remove(component.Id);
                }
                else
                {
                    if (rule.CalculationType == "DailyRate" != (type == "Daily Rate"))
                        throw new InvalidOperationException($"{component.Code}: the location value and Main template use different monthly/daily units.");
                    // Source selection is explicit. Zero is not a fallback request.
                    part.SalaryInputs[component.Id] = value;
                }
            }
            period.Parts.Add(part);
        }
        var reference = period.Parts.FirstOrDefault(p => p.WorkLocationId == context.ReferenceLocationId);
        period.ReferenceAssignmentId = reference?.AssignmentId ?? (period.Parts.Count == 1 ? period.Parts[0].AssignmentId : null);
        return period;
    }

    private static PayrollSetupData ManagedFormulaSetup(PayrollSetupData setup, string templateId, IReadOnlyDictionary<string, string> formulas, bool excludePf = false)
    {
        if (formulas.Count == 0) return setup;
        var structure = setup.Structures.SingleOrDefault(item => item.Id == templateId && item.Active)
            ?? throw new InvalidOperationException("The selected Main salary template is unavailable.");
        if (formulas.Keys.Any(id => !structure.Lines.Any(line => line.ComponentId == id)))
            throw new InvalidOperationException("A location formula refers to a component outside the selected Main template.");
        var lines = structure.Lines.Select(line =>
        {
            if (!formulas.TryGetValue(line.ComponentId, out var formula)) return line;
            var component = setup.Components.Single(c => c.Id == line.ComponentId && c.Active);
            if (excludePf && IsPfContribution(component) || setup.Esic is { Enabled: true } && IsEsicContribution(component)) return line;
            PayrollFormulaEvaluator.Validate(formula);
            var daily = NormalizeCalculationType(FirstText(line.CalculationType, component.CalculationType)) == "Daily Rate";
            return line with { Formula = formula, Value = "", CalculationType = daily ? "Daily Rate" : "Formula" };
        }).ToList();
        return setup with { Structures = setup.Structures.Select(item => item.Id == templateId ? structure with { Lines = lines } : item).ToList() };
    }

    private static void ValidateManagedSimulationRequest(PayrollSimulationRequest request, LocationSalaryRulesDocument rules,
        IReadOnlyCollection<int>? locationIds = null, bool preliminary = false, bool excludePf = false, bool managedEsic = false)
    {
        if (rules.ClientId != request.ClientId) throw new InvalidOperationException("Location salary formulas belong to another client.");
        var original = request.Snapshot;
        if (original?.Components is null || original.Lines is null || original.Components.Any(c => c is null) || original.Lines.Any(l => l is null))
        { ValidateSimulationRequest(request, excludePf, managedEsic); return; }
        var ids = original.Lines.Select(line => line.ComponentId).ToArray();
        var covered = preliminary
            ? rules.Rules.Where(rule => LocationSalaryRules.IsAutomaticRule(rule) && ids.Contains(rule.ComponentId)).Select(rule => rule.ComponentId).ToHashSet(StringComparer.Ordinal)
            : LocationSalaryRules.AutomaticComponentIds(rules, ids, locationIds ?? [], templateId: request.TemplateId);
        // The saved Main formula remains untouched. Only validation of a field
        // replaced at EVERY chosen location ignores its unused legacy operands.
        // Per-location engine validation still checks the actual full expression.
        request.Snapshot = original with
        {
            Components = original.Components.Select(c => covered.Contains(c.Id) ? c with { Formula = "", Value = "0" } : c).ToList(),
            Lines = original.Lines.Select(line => covered.Contains(line.ComponentId) ? line with { Formula = "0", Value = "0" } : line).ToList()
        };
        try { ValidateSimulationRequest(request, excludePf, managedEsic); }
        finally { request.Snapshot = original; }
    }

    private static Dictionary<string, decimal?> ManagedMainInputs(List<PayrollComponent> components, SalaryStructureSetup structure,
        IReadOnlyDictionary<string, decimal> salary, bool excludePf = false, bool managedEsic = false)
    {
        var inputs = new Dictionary<string, decimal?>(StringComparer.Ordinal);
        foreach (var line in structure.Lines)
        {
            var component = components.Single(c => c.Id == line.ComponentId);
            if (excludePf && IsPfContribution(component) || managedEsic && IsEsicContribution(component) || !IsEmployeeTemplateManualInput(line, component)) continue;
            if (TryReadEmployeeTemplateAmount(salary, component.Id, component.Code, out var amount)) inputs[component.Id] = amount;
            else if (decimal.TryParse(ComponentFormula(line, component), NumberStyles.Number, CultureInfo.InvariantCulture, out var literal)) inputs[component.Id] = literal;
            else if (NormalizeCalculationType(FirstText(line.CalculationType, component.CalculationType)) == "Manual / Variable") inputs[component.Id] = 0;
            else inputs[component.Id] = null;
        }
        return inputs;
    }

    private static void ValidateLocationSimulationInputs(PayrollSimulationRequest request)
    {
        if (request.WorkLocationId is <= 0 || request.LocationInputs is { Count: < 1 or > 50 }
            || request.LocationInputs?.Any(r => r is null || r.WorkLocationId <= 0 || r.PresentDays < 0 || r.PayableDays < 0
                || r.PresentDays > 31 || r.PayableDays > SalaryDivisorRules.MaximumPayableUnits) == true
            || request.LocationInputs is { } rows && rows.Select(r => r.WorkLocationId).Distinct().Count() != rows.Count
            || request.LocationBindings is { Count: > 100 }
            || request.LocationBindings?.Any(b => b is null || b.Source is not ("Template" or "LocationRule") || b.Scope is not ("PerLocation" or "Monthly")) == true
            || request.Mode == "Employee" && request.LocationBindings is not null)
            throw new InvalidOperationException("Review this client's location days and retained legacy location configuration.");
    }

    internal static List<PayrollSimulationLocationState> ManagedSimulationLocationStates(string month,IReadOnlyCollection<ManualLocationAttendanceRow> rows,bool savedProofValid=true)
    {
        if(!savedProofValid)return rows.Select(row=>row.WorkLocationId).Distinct().Select(id=>new PayrollSimulationLocationState(id,null,null)).ToList();
        var calendar=Enumerable.Range(1,ManualLocationAttendance.CalendarDays(month)).ToArray();
        var unallocated=rows.GroupBy(row=>row.EmployeeId).Where(employee=>calendar.Any(day=>
            (employee.First().ApplicableDays is null||employee.First().ApplicableDays!.Contains(day))
            &&employee.All(row=>ManualLocationAttendance.Normalize(row.Days.GetValueOrDefault(day))=="N/A"))).Select(group=>group.Key).ToHashSet();
        return rows.Select(row=>
        {
            var pending=unallocated.Contains(row.EmployeeId)||calendar.Any(day=>ManualLocationAttendance.Normalize(row.Days.GetValueOrDefault(day))==""
                ||row.ResolvedDays.TryGetValue(day,out var policy)&&policy.Pending);
            return new PayrollSimulationLocationState(row.WorkLocationId,pending?null:row.Days.Keys.Sum(day=>ManualLocationAttendance.Units(row,day).Present),
                pending?null:row.Days.Keys.Sum(day=>ManualLocationAttendance.Units(row,day).Payable));
        }).ToList();
    }

    private static IReadOnlyList<PfPolicyAttendanceDay>? ManagedPfAttendance(PayRunSourceEmployee employee,PfPolicyPeriod period)
    {
        if(employee.ManagedLocationContext is not {SavedRows.Count:>0} context)return null;
        var start=PayPeriodStart(employee.ManagedLocationMonth);var end=start.AddMonths(1).AddDays(-1);
        if(period.Start<DateOnly.FromDateTime(start)||period.End>DateOnly.FromDateTime(end))
            throw new InvalidOperationException("This date-split PF policy spans dates outside the selected location grid month. Review dated attendance for the full policy cycle before payroll.");
        if(!ManualLocationAttendance.Validate(employee.ManagedLocationMonth,context.SavedRows).Single().Complete)
            throw new InvalidOperationException("Date-split PF needs complete recorded location attendance for every applicable date.");
        return Enumerable.Range(0,period.End.DayNumber-period.Start.DayNumber+1).Select(offset=>
        {
            var date=period.Start.AddDays(offset);
            return new PfPolicyAttendanceDay(date,context.SavedRows.Sum(row=>ManualLocationAttendance.Units(row,date.Day).Payable),"ManualLocation");
        }).ToArray();
    }

    private static LocationSalaryRulesDocument SimulationLocationRules(LocationSalaryRulesDocument saved, PayrollSimulationRequest request)
    {
        if (request.LocationBindings is null) return saved;
        ValidateLocationSimulationInputs(request);
        if(request.Snapshot?.Lines is null)throw new InvalidOperationException("Provide the selected client's template draft before choosing location source mappings.");
        var components = request.Snapshot?.Lines.Select(l => l.ComponentId).ToHashSet() ?? [];
        if (request.LocationBindings.Select(b => b.ComponentId).Distinct().Count() != request.LocationBindings.Count
            || request.LocationBindings.Any(b => !components.Contains(b.ComponentId)))
            throw new InvalidOperationException("A draft location source references a component outside this salary template.");
        return new() { ClientId = saved.ClientId, Revision = saved.Revision, Locations = saved.Locations, Rules = saved.Rules,
            FormulaRulesEnabled = saved.FormulaRulesEnabled, HardshipRates = saved.HardshipRates, WageRates = saved.WageRates,
            Bindings = saved.Bindings.Where(b => b.TemplateId != request.TemplateId).Concat(request.LocationBindings.Select(b => new LocationSalaryBinding
                { TemplateId = request.TemplateId, ComponentId = b.ComponentId, Source = b.Source, Scope = b.Scope })).ToList() };
    }

    public async Task<PayrollSimulationResult> SimulateTemplateWithLocationsAsync(PayrollSimulationRequest request, CancellationToken token,
        int? basicPayEmployeeId = null, bool basicPayPreview = false)
    {
        ValidateLocationSimulationInputs(request);
        if(request.Snapshot is not {Components:not null,Lines:not null})throw new InvalidOperationException("Provide the selected client's template draft.");
        await using var db = CreateConnection(); await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, isReadOnly: true, token);
        var setupJson = await PayrollDataTableStore.GetSetupJsonAsync(db, tx, request.ClientId, basicPayPreview ? request.PayPeriod : null);
        var savedSetup = ReadPayrollSetup(setupJson);
        var rules = SimulationLocationRules(await LocationSalaryRulesRepository.ReadAsync(db, tx, request.ClientId), request);
        if (basicPayPreview)
        {
            UseEffectiveBasicPayTemplate(request, setupJson);
            var prior = (await SalaryTemplateRevisionStore.ReadPriorTemplatesAsync(db, tx, request.ClientId, request.PayPeriod))
                .FirstOrDefault(version => version.TemplateId.ToString(CultureInfo.InvariantCulture) == request.TemplateId);
            if (prior is not null)
            {
                rules.Bindings.RemoveAll(binding => binding.TemplateId == request.TemplateId);
                rules.Bindings.AddRange(prior.PreviousBindings);
            }
        }
        request.LocationOperandTokens = await LocationSalaryRulesRepository.ReadDeclaredOperandsAsync(db, tx, request.ClientId,
            request.Snapshot?.Components.Select(c=>new PayrollCatalogueComponent(c.Id,c.Code,c.Code,c.Active)).ToArray() ?? []);
        var split = !request.PreviewSingleProfile && basicPayEmployeeId is int splitId
            ? (await ManualLocationAttendance.ReadAsync(db, tx, request.ClientId, request.PayPeriod)).MonthlySplits.GetValueOrDefault(splitId) : null;
        if (split is not null) request.LocationInputs = split.Inputs();
        var selectedLocations = request.LocationInputs?.Select(row => row.WorkLocationId).ToArray() ?? (request.WorkLocationId is > 0 ? [request.WorkLocationId.Value] : []);
        var personalJson = await ReadBasicPayPersonalJsonAsync(db, tx, request, basicPayEmployeeId);
        var excludePf = EmployeePfCoverage.IsExcluded(personalJson);
        var esicCoverage = basicPayEmployeeId is int employeeId
            && (await ReadEsicCoverageAsync(db, tx, savedSetup.Esic, request.ClientId, request.PayPeriod, [employeeId])).Contains(employeeId);
        ValidateLocationSimulationInputs(request); ValidateManagedSimulationRequest(request, rules, selectedLocations, excludePf: excludePf,
            managedEsic: savedSetup.Esic is { Enabled: true });
        var templateIds = request.Snapshot!.Lines.Select(line => line.ComponentId).ToArray();
        if (basicPayPreview && basicPayEmployeeId is int profileId)
            request.SalaryProfiles = await PreviewProfilesAsync(db, tx, request, profileId, setupJson);
        var cycle = await ReadClientSimulationCycleAsync(db, tx, request, basicPayEmployeeId);
        request.Wages = CategoryWages.ForPeriod(rules, request.ClientId, request.SkillCategory, request.PayPeriod, cycle?.Start, cycle?.End);
        var basis = basicPayPreview
            ? await ApplyBasicPaySalaryDivisorAsync(db, tx, request, cycle, basicPayEmployeeId)
            : await ReadSimulationSalaryDivisorAsync(db, tx, request, cycle);
        if (split is not null && request.LocationInputs is { } splitRows)
        {
            request.PayrollDays = split.PayrollDays;
            request.PresentDays = splitRows.Sum(r => r.PresentDays);
            request.PayableDays = splitRows.Sum(r => r.PayableDays);
        }
        var policyDivisor = split?.PayrollDays ?? basis?.Days ?? SimulationCycleDivisor(cycle);
        var pfPeriod = await ReadTemplateSimulationPfPeriodAsync(db, tx, request, cycle, excludePf);
        var locations = (await db.QueryAsync<WorkLocation>("SELECT Id,ClientId,Name,State,City,IsActive FROM worklocations WHERE ClientId=@ClientId AND IsActive=TRUE",
            new { request.ClientId }, tx)).ToDictionary(l => l.Id);
        if (selectedLocations.Any(id => !locations.ContainsKey(id)))
            throw new InvalidOperationException("Select a work location belonging to the selected client.");
        var previewHardship = HasHardshipInput(request) && rules.HardshipRates.Count > 0;
        if (previewHardship)
            request.Hardship = HardshipPayrollContext.ForTemplate(rules, request.PayPeriod, request.WorkLocationId.GetValueOrDefault(), cycle?.Start, cycle?.End);
        if (basicPayEmployeeId is int rateEmployeeId && (previewHardship || rules.WageRates.Count > 0))
        {
            var employee = await db.QuerySingleOrDefaultAsync<PayRunSourceEmployee>(
                "SELECT Id,ClientId,EmployeeCode,WorkLocationId FROM employees WHERE ClientId=@ClientId AND Id=@Id",
                new { request.ClientId, Id = rateEmployeeId }, tx)
                ?? throw new InvalidOperationException("This employee does not belong to the selected client.");
            employee.PersonalDetails.SkillCategory = request.SkillCategory ?? "";
            var attendance = await ManualLocationAttendance.ReadForPayrollAsync(db, tx, request.ClientId, request.PayPeriod, [employee.Id]);
            await LoadSalaryRateContextsAsync(db, tx, rules, [employee], request.PayPeriod, attendance.Rows);
            request.Wages = employee.Wages;
            if (previewHardship && (!request.WorkLocationId.HasValue || request.WorkLocationId == employee.WorkLocationId))
                request.Hardship = employee.Hardship;
        }
        var usesManagedLocations = LocationSalaryRules.LegacyComponentIds(rules, request.TemplateId, templateIds, selectedLocations).Count > 0
            || LocationSalaryRules.AutomaticComponentIds(rules, templateIds, selectedLocations, requireAllLocations: false, templateId: request.TemplateId).Count > 0
            || request.LocationInputs is not null || LocationSalaryRules.ReferencedOperands(request.Snapshot!.Lines.Select(l => l.Formula + " " + l.Value)).Count > 0;
        var result = usesManagedLocations ? SimulateManagedTemplate(request, rules, locations, pfPeriod, policyDivisor, basis?.CycleDays, excludePf, personalJson, savedSetup.StatutoryBonusId,
                esicPolicy: savedSetup.Esic, esicCoveredEarlier: esicCoverage,
                splitSetupJson: split is null ? null : setupJson, splitGender: request.SplitGender)
            : SimulateTemplate(request, interactive: true, policyDivisor: policyDivisor, pfPeriod: pfPeriod, presentLimit: basis?.CycleDays, excludePf: excludePf,
                personalJson: personalJson, statutoryBonusId: savedSetup.StatutoryBonusId, esicPolicy: savedSetup.Esic, esicCoveredEarlier: esicCoverage);
        if (basicPayPreview) AddBasicPayPfWage(result, request, pfPeriod);
        await AddSimulationProfessionalTaxAsync(db, tx, result, request, basicPayEmployeeId, setupJson, personalJson);
        await tx.RollbackAsync(token); return result;
    }

    internal static PayrollSimulationResult SimulateManagedTemplate(PayrollSimulationRequest request, LocationSalaryRulesDocument rules,
        Dictionary<int, WorkLocation> locations, PfPolicyPeriod? pfPeriod = null, int? policyDivisor = null, int? presentLimit = null, bool excludePf = false,
        string? personalJson = null, string? statutoryBonusId = null, EsicPolicy? esicPolicy = null, bool esicCoveredEarlier = false,
        string? splitSetupJson = null, string? splitGender = null)
    {
        ValidateLocationSimulationInputs(request);
        if (rules.ClientId != request.ClientId) throw new InvalidOperationException("Location salary formulas belong to another client.");
        excludePf |= EmployeePfCoverage.IsExcluded(personalJson);
        if (excludePf)
        {
            request.PfFormulaCeiling ??= PfFormulaInputs.Resolve(true, null, pfPeriod).Ceiling;
            pfPeriod = null;
        }
        var selectedLocations = request.LocationInputs?.Select(row => row.WorkLocationId).ToArray() ?? (request.WorkLocationId is > 0 ? [request.WorkLocationId.Value] : []);
        var managedEsic = esicPolicy is { Enabled: true };
        ValidateManagedSimulationRequest(request, rules, selectedLocations, excludePf: excludePf, managedEsic: managedEsic);
        var (components, structure) = SimulationSetup(request.Snapshot!, request.TemplateId);
        var excludedStatutoryIds = ExcludedStatutoryIds(components, personalJson);
        var (divisor, source) = InteractiveSimulationDivisor(request, policyDivisor: policyDivisor);
        var result = new PayrollSimulationResult { Mode = "Template", ClientId = request.ClientId, TemplateId = request.TemplateId, AttendanceCycleDays = presentLimit,
            PayPeriod = request.PayPeriod, Coverage = "Current Main template with location rates and temporary location days. Payroll engine arithmetic; no employee, attendance, settings or payroll is saved." };
        result.Inputs = [new("PAYROLL_DAYS", divisor, source, "Days"), new("PRESENT_DAYS", request.PresentDays, "Temporary location inputs", "Days"),
            new("PAYABLE_DAYS", request.PayableDays, "Temporary location inputs", "Days"), new("ANNUAL_CTC", request.AnnualCtc, "Temporary scenario input", "Amount")];
        if (request.Overtime is not null) result.Inputs.AddRange(OvertimeSimulationInputs(request.Overtime));
        result.ComponentInputs = ManagedMainInputs(components, structure, request.AmountOverrides, excludePf, managedEsic);
        result.LocationComponentIds = LocationSalaryRules.LegacyComponentIds(rules, request.TemplateId, structure.Lines.Select(line => line.ComponentId).ToArray(), selectedLocations).ToList();
        result.AllowPayableAbovePayrollDays = request.AllowPayableAbovePayrollDays;
        if (!CheckDays(result, divisor, request.PresentDays, request.PayableDays, extraDutyUnits: request.AllowPayableAbovePayrollDays, presentLimit: presentLimit)) return result;
        if (request.AnnualCtc is null && structure.Lines.Any(line =>
            (selectedLocations.Length == 0 ? [0] : selectedLocations).Any(location =>
            {
                var component = components.Single(c => c.Id == line.ComponentId);
                if (excludePf && IsPfContribution(component) || managedEsic && IsEsicContribution(component) || excludedStatutoryIds.Contains(component.Id) || component.Id == statutoryBonusId) return false;
                var automatic = location > 0 ? LocationSalaryRules.ResolveAutomatic(rules, line.ComponentId, location, structure.Id) : null;
                var expression = automatic?.Rule.Formula ?? ComponentFormula(line, component);
                return FormulaReferences(expression).Any(token => token is "CTC" or "MONTHLY_CTC" or "ANNUAL_CTC")
                    || automatic is null && NormalizeCalculationType(FirstText(line.CalculationType, component.CalculationType)) == "Residual / Balancing"
                    && FirstText(line.BaseComponent, component.BaseComponent, "MONTHLY_CTC").ToUpperInvariant() is "CTC" or "MONTHLY_CTC" or "ANNUAL_CTC";
            })))
        { result.Issues.Add(new("Error", "CTC", "Annual CTC is missing, not zero.", "Enter an annual/monthly target for this what-if.")); return result; }
        var employee = new PayRunSourceEmployee { ClientId = request.ClientId, SalaryStructureId = request.TemplateId,
            AnnualCtc = request.AnnualCtc ?? 0, SalaryProfiles = request.SalaryProfiles, SimulationAnnualCtc = request.SalaryProfiles is null ? request.AnnualCtc : null, IsBulkSalaryInput = true,
            SalaryComponents = new(request.AmountOverrides), WorkLocationId = request.WorkLocationId ?? 0,
            AllowPayableAbovePayrollDays = request.AllowPayableAbovePayrollDays,
            PfExcluded = excludePf, PfFormulaCeiling = request.PfFormulaCeiling,
            EsicCoveredEarlier = esicCoveredEarlier,
            Overtime = request.Overtime,
            DateOfBirth = request.DateOfBirth,
            Wages = request.Wages ?? CategoryWages.ForPeriod(rules, request.ClientId, request.SkillCategory, request.PayPeriod),
            PersonalJson = personalJson ?? "{}",
            PfPolicyPeriod=pfPeriod, Hardship=request.Hardship ?? (splitSetupJson is null ? null : HardshipPayrollContext.ForTemplate(rules, request.PayPeriod, 0)), HardshipWhatIf=true,
            Gender = splitGender ?? "",
            Designation = request.Designation ?? "",
            PersonalDetails = new() { SkillCategory = request.SkillCategory ?? "", EmploymentType = request.EmploymentType ?? "" },
            ManagedLocationMonth = request.PayPeriod, ManagedLocationContext = new() { Rules = rules, Locations = locations,
                TemporaryRows = request.LocationInputs, SplitByDays = splitSetupJson is not null,
                ReferenceLocationId = splitSetupJson is null ? request.WorkLocationId : null } };
        try
        {
            if (pfPeriod is not null) pfPeriod = ResolveGlobalPfSplit(pfPeriod, EmployeePfCoverage.Capping(personalJson));
            employee.PfPolicyPeriod = ApplyPfPreviewAttendance(result, pfPeriod, divisor!.Value, request.PayableDays!.Value, request.PfPayableDaysBeforeChange);
            ResolvePayrollMonths(employee.PayrollDateOfBirth, request.PayPeriod, employee.PersonalJson).AddInputs(result.Inputs);
            employee.PfInputs.AddInputs(result.Inputs);
            var setup = ProfilePreviewSetup(new(components, [structure], new ProfessionalTaxSetup(false, "", "Monthly", []), statutoryBonusId, esicPolicy), request.SalaryProfiles);
            if (splitSetupJson is not null)
            {
                var statutory = ReadPayrollSetup(splitSetupJson);
                setup = setup with { ProfessionalTax = statutory.ProfessionalTax, Lwf = statutory.Lwf };
            }
            result.PfCappingStatus = ProfileCappingStatus(setup, request.SalaryProfiles, structure, personalJson);
            CalculateConfiguredSalary(employee, setup, request.PayPeriod, divisor!.Value,
                request.PresentDays, request.PayableDays!.Value, result.Lines);
            AddHardshipPreviewIssue(result);
            result.LocationAllocations = employee.LocationParts;
            result.MonthlySplit = employee.MonthlySplit;
            result.LocationInputs = employee.LocationParts!.Parts.Select(p=>new PayrollSimulationLocationState(p.WorkLocationId,p.PresentDays,p.PayableDays)).ToList();
            SetSimulationLocations(result, employee.LocationParts!.Parts.Select(p => new PayrollSimulationLocation(p.WorkLocationId,
                locations[p.WorkLocationId].Name, request.TemplateId)).ToList());
            result.Gross = result.Lines.Where(l => IsPayableEarningCategory(l.Category)).Sum(l => l.Earned);
            result.Deductions = result.Lines.Where(l => IsDeductionCategory(l.Category)).Sum(l => l.Earned);
            result.Benefits = result.Lines.Where(l => l.Category == "Benefit").Sum(l => l.Earned);
            result.Net = Math.Max(0, result.Gross.Value - result.Deductions.Value);
        }
        catch (Exception error) when (error is InvalidOperationException or FormatException or OverflowException)
        { result.Lines.Clear(); result.Issues.Add(new("Error", "Location formulas", error.Message, "Review this location's formula/value and the Main template's components and payroll treatment.")); }
        return result;
    }
}
