using System.Data;
using System.Globalization;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    public async Task<PayrollSimulationEmployeeRoster> SimulationClientEmployeesAsync(int clientId, string? search, CancellationToken token)
    {
        if (clientId <= 0) throw new InvalidOperationException("Select a permitted client.");
        await using var db = CreateConnection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, token);
        // A what-if roster is the client's Master, not a payroll-eligible or assigned roster.
        // Count independently of search so an empty search result is not an empty Master.
        var total = await db.ExecuteScalarAsync<int>(new CommandDefinition(
            "SELECT COUNT(*) FROM employees WHERE ClientId=@ClientId", new { ClientId = clientId }, tx, cancellationToken: token));
        var text = search?.Trim() ?? "";
        var rows = (await db.QueryAsync<PayrollSimulationEmployeeOption>(new CommandDefinition(@"
SELECT Id,EmployeeCode Code,TRIM(CONCAT(FirstName,' ',LastName)) Name,IsActive
FROM employees
WHERE ClientId=@ClientId AND (@Search='' OR EmployeeCode LIKE @Pattern OR CONCAT(FirstName,' ',LastName) LIKE @Pattern)
ORDER BY EmployeeCode,Id", new { ClientId = clientId, Search = text, Pattern = "%" + text + "%" }, tx, cancellationToken: token))).ToList();
        await tx.RollbackAsync(token);
        return new(rows, total);
    }

    // Calculate the draft and applicable PF and PT rules with temporary employee inputs.
    // The actual salary assignment, projected taxes and adjustments are separate.
    public async Task<PayrollSimulationResult> SimulateEmployeeTemplateAsync(PayrollSimulationRequest request, CancellationToken token)
    {
        if (request.Mode != "EmployeeTemplate") throw new InvalidOperationException("Select employee template what-if mode.");
        if(request.Snapshot is not {Components:not null,Lines:not null})throw new InvalidOperationException("Provide the selected client's template draft.");
        await using var db = CreateConnection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, token);
        var locationRules=SimulationLocationRules(await LocationSalaryRulesRepository.ReadAsync(db,tx,request.ClientId),request);
        request.LocationOperandTokens=await LocationSalaryRulesRepository.ReadDeclaredOperandsAsync(db,tx,request.ClientId,
            request.Snapshot?.Components.Select(c=>new PayrollCatalogueComponent(c.Id,c.Code,c.Code,c.Active)).ToArray()??[]);
        var employee = await db.QuerySingleOrDefaultAsync<EmployeeTemplateMaster>(new CommandDefinition(@"
SELECT e.Id,e.ClientId,e.EmployeeCode,e.FirstName,e.LastName,e.IsActive,e.WorkLocationId,p.DateOfBirth,e.Gender,e.Designation,
       e.AnnualCtc,e.SalaryStructureId,CAST(e.PersonalJson AS CHAR) PersonalJson,CAST(e.SalaryJson AS CHAR) SalaryJson,COALESCE(w.Name,'') WorkLocationName
FROM employees e LEFT JOIN worklocations w ON w.Id=e.WorkLocationId AND w.ClientId=e.ClientId
LEFT JOIN employeepersonaldetails p ON p.EmployeeId=e.Id
WHERE e.Id=@EmployeeId AND e.ClientId=@ClientId", new { request.EmployeeId, request.ClientId }, tx, cancellationToken: token));
        if (employee is null) throw new InvalidOperationException("This employee does not belong to the selected client.");
        var excludePf = EmployeePfCoverage.IsExcluded(employee.PersonalJson);
        var setupJson = await PayrollDataTableStore.GetSetupJsonAsync(db, tx, request.ClientId, request.PayPeriod);
        var savedSetup = ReadPayrollSetup(setupJson);
        var managedEsic = savedSetup.Esic is { Enabled: true };
        ValidateManagedSimulationRequest(request, locationRules, preliminary: true, excludePf: excludePf, managedEsic: managedEsic);
        var profiles = await PreviewProfilesAsync(db, tx, request, employee.Id, setupJson);
        var start = PayPeriodStart(request.PayPeriod);
        var history = profiles is not null ? profiles.Profiles.FirstOrDefault(row => row.SalaryStructureId == request.TemplateId) ?? profiles.Profiles.FirstOrDefault() : await db.QuerySingleOrDefaultAsync<EmployeeBasicPayInfotypeRow>(new CommandDefinition($@"
SELECT Id,EmployeeId,SalaryStructureId,AnnualCtc,ActionType,CAST(SalaryJson AS CHAR) SalaryJson, {EmployeeRepository.IsBulkSalaryInputSql} IsBulkSalaryInput
FROM employee_it0008_basic_pay h
WHERE EmployeeId=@EmployeeId AND ClientId=@ClientId AND EffectiveFrom<=@PeriodEnd
AND (EffectiveTo IS NULL OR (EffectiveTo>=EffectiveFrom AND EffectiveTo>=@PeriodStart))
ORDER BY EffectiveFrom DESC,Id DESC LIMIT 1", new { EmployeeId = employee.Id, request.ClientId, PeriodStart = start, PeriodEnd = start.AddMonths(1).AddDays(-1) }, tx, cancellationToken: token));
        var policy = (await EmployeeRepository.ReadTemplatePoliciesAsync(db, request.ClientId, [employee.Id], tx)).GetValueOrDefault(employee.Id);
        var hasPolicy = policy is not null;
        var recurringSalary = profiles is not null || history?.ActionType == "Closed Excel Salary" ? null :
            (await EmployeeRepository.ReadRecurringSalaryAsync(db, tx, request.ClientId, [employee.Id])).GetValueOrDefault(employee.Id);
        var otherSalaryPeriod = hasPolicy && history is null && await db.ExecuteScalarAsync<bool>(new CommandDefinition(
            "SELECT EXISTS(SELECT 1 FROM employee_it0008_basic_pay WHERE EmployeeId=@Id)", new { employee.Id }, tx, cancellationToken: token));
        var salary = history is null ? new Dictionary<string, decimal>() : ParseSalaryComponentMap(history.SalaryJson);
        var usedCurrentSalary = history is null;
        var salarySource = history is null ? "Current Employee Master amount (temporary scenario)" : "Effective Basic Pay amount (temporary scenario)";
        if (profiles is null && salary.Count == 0 && history?.IsBulkSalaryInput != true && !otherSalaryPeriod && (!hasPolicy || history is null))
        {
            usedCurrentSalary = true;
            var rows = await db.QueryAsync<EmployeeSalaryTableRow>(new CommandDefinition(
                "SELECT EmployeeId,ComponentId,Amount FROM employeesalarycomponents WHERE EmployeeId=@EmployeeId", new { EmployeeId = employee.Id }, tx, cancellationToken: token));
            // Retain presence, including explicit zero, and do not guess conflicting aliases.
            salary = rows.GroupBy(row => row.ComponentId, StringComparer.OrdinalIgnoreCase)
                .Where(group => group.Select(row => row.Amount).Distinct().Count() == 1)
                .ToDictionary(group => group.Key, group => group.First().Amount, StringComparer.OrdinalIgnoreCase);
            if (salary.Count == 0) salary = ParseSalaryComponentMap(employee.SalaryJson);
            salarySource = "Current Employee Master amount (temporary scenario)";
        }
        if (recurringSalary is not null)
        {
            salary = EmployeeRepository.ApplyRecurringSalaryAmounts(salary, recurringSalary);
            salarySource = "Employee recurring salary inputs (temporary scenario)";
        }

        PayRunAttendance? attendance = null;
        string attendanceError = "";
        try
        {
            attendance = (await GetPayRunAttendanceAsync(db, tx, request.ClientId, request.PayPeriod, employee.Id,
                includeApprovalState: false, usePolicyDivisor: !request.PayrollDays.HasValue, includeOvertime: true)).SingleOrDefault();
            attendanceError = attendance?.PolicyError ?? "";
        }
        catch (InvalidOperationException e)
        {
            // Invalid old source evidence must not be reused as trusted new-template attendance.
            // The user can still enter temporary days without repairing or saving any payroll.
            attendanceError = e.Message;
        }
        var usableAttendance = string.IsNullOrWhiteSpace(attendanceError) ? attendance : null;
        var (divisor, divisorSource, cycleDays) = await ResolveInteractiveEmployeeDivisorAsync(db, tx, request, employee.Id, attendance);

        var annual = request.ClearAnnualCtc ? null : request.AnnualCtc ?? recurringSalary?.AnnualCtc
            ?? (history is not null ? history.AnnualCtc > 0 || history.IsBulkSalaryInput || hasPolicy ? history.AnnualCtc : (decimal?)null
                : !otherSalaryPeriod && (employee.AnnualCtc > 0 || hasPolicy) ? employee.AnnualCtc : null);
        var annualSource = request.ClearAnnualCtc ? "Cleared temporary input" : request.AnnualCtc.HasValue ? "Temporary what-if input"
            : recurringSalary?.AnnualCtc.HasValue == true ? "Employee recurring annual CTC (temporary scenario)"
            : annual.HasValue ? history is null ? "Current Employee Master annual CTC (temporary scenario)" : "Effective Basic Pay annual CTC (temporary scenario)" : "Not supplied";
        var savedComponents = savedSetup.Components;
        var sourceTemplateId = usedCurrentSalary ? employee.SalaryStructureId : history!.SalaryStructureId;
        if (recurringSalary is not null)
            sourceTemplateId = EmployeeRepository.RecurringSalaryTemplate(recurringSalary, policy ?? sourceTemplateId, policy);
        var sourceStructure = savedSetup.Structures.FirstOrDefault(s => s.Id == sourceTemplateId
            && (s.ClientId.Split([';', ',', '|']).Any(value => value.Split(':')[0].Trim() == request.ClientId.ToString(CultureInfo.InvariantCulture))
                || (recurringSalary is not null || profiles is not null) && IsSharedSalaryTemplate(s)));
        // A stored daily rate and a stored monthly amount have different units.
        // Confirm that unit against the persisted master before using an exact alias
        // in a draft whose calculation style may have been edited temporarily.
        var salaryWithMatchingBasis = new Dictionary<string, decimal>(salary);
        var (draftComponents, draftStructure) = SimulationSetup(request.Snapshot!, request.TemplateId);
        foreach (var line in draftStructure.Lines)
        {
            var component = draftComponents.Single(c => c.Id == line.ComponentId);
            var source = savedComponents.FirstOrDefault(c => c.Id == component.Id && c.Code.Equals(component.Code, StringComparison.OrdinalIgnoreCase));
            var sourceLine = sourceStructure?.Lines.FirstOrDefault(l => l.ComponentId == source?.Id);
            var draftDaily = NormalizeCalculationType(FirstText(line.CalculationType, component.CalculationType)) == "Daily Rate";
            var sourceDaily = NormalizeCalculationType(FirstText(sourceLine?.CalculationType ?? "", source?.CalculationType ?? "")) == "Daily Rate";
            if (source is not null && (NormalizeCalculationType(source.CalculationType) == "Daily Rate") == draftDaily && sourceDaily == draftDaily) continue;
            // Monthly values for unsaved non-daily components can still match their
            // stable code. A daily draft needs affirmative saved daily-rate evidence.
            if (source is null && !draftDaily && !savedComponents.Any(c => c.Code.Equals(component.Code, StringComparison.OrdinalIgnoreCase) && NormalizeCalculationType(c.CalculationType) == "Daily Rate")) continue;
            foreach (var key in salaryWithMatchingBasis.Keys.Where(key => key.Equals(component.Id, StringComparison.OrdinalIgnoreCase) || key.Equals(component.Code, StringComparison.OrdinalIgnoreCase)).ToList())
                salaryWithMatchingBasis.Remove(key);
        }
        var componentInputs = ResolveEmployeeTemplateComponentInputs(request, salaryWithMatchingBasis, salarySource, excludePf, managedEsic);
        ManualLocationAttendanceDocument? manualLocationDocument=null;
        var manualLocationError="";
        if(request.LocationInputs is null)
        {
            try
            {
                manualLocationDocument=await ManualLocationAttendance.ReadForPayrollAsync(db,tx,request.ClientId,request.PayPeriod,[employee.Id]);
            }
            catch(InvalidOperationException error)
            {
                // Keep only the known location identities available for temporary
                // what-if inputs. Stale attendance units and divisor are not a basis.
                manualLocationError=error.Message;
                manualLocationDocument=await ManualLocationAttendance.ReadAsync(db,tx,request.ClientId,request.PayPeriod);
                ManualLocationAttendance.SelectPayrollEmployees(manualLocationDocument,[employee.Id]);
                usableAttendance=null;
                (divisor, divisorSource, cycleDays) = await ResolveInteractiveEmployeeDivisorAsync(db, tx, request, employee.Id, null);
            }
        }
        manualLocationDocument ??= await ManualLocationAttendance.ReadAsync(db,tx,request.ClientId,request.PayPeriod);
        var split = manualLocationDocument.MonthlySplits.GetValueOrDefault(employee.Id);
        if (split is not null)
        {
            request.LocationInputs = split.Inputs();
            divisor = split.PayrollDays;
            divisorSource = "Monthly split attendance";
        }
        var manualRows=manualLocationDocument.Rows.Where(row=>row.EmployeeId==employee.Id).ToList();
        var selectedLocations = request.LocationInputs?.Select(row => row.WorkLocationId).ToArray()
            ?? (manualRows.Count > 0 ? manualRows.Select(row => row.WorkLocationId).ToArray()
                : request.WorkLocationId is > 0 ? [request.WorkLocationId.Value] : employee.WorkLocationId > 0 ? [employee.WorkLocationId] : []);
        var templateComponentIds = request.Snapshot!.Lines.Select(line => line.ComponentId).ToArray();
        var locationComponentIds = LocationSalaryRules.LegacyComponentIds(locationRules, request.TemplateId, templateComponentIds, selectedLocations);
        var fullyAutomaticIds = LocationSalaryRules.AutomaticComponentIds(locationRules, templateComponentIds, selectedLocations, templateId: request.TemplateId);
        var hasAutomatic = LocationSalaryRules.AutomaticComponentIds(locationRules, templateComponentIds, selectedLocations, requireAllLocations: false, templateId: request.TemplateId).Count > 0;
        var locationStates=ManagedSimulationLocationStates(request.PayPeriod,manualRows,manualLocationError.Length==0);
        var manualComplete=manualLocationError.Length==0&&(manualRows.Count==0||ManualLocationAttendance.Validate(request.PayPeriod,manualRows).Single().Complete);
        if(request.PayrollDays is null&&manualRows.Count>0&&manualLocationError.Length==0){divisor=manualRows[0].PayrollDivisor;divisorSource="Saved manual location attendance divisor";}
        var temporary = new PayrollSimulationRequest
        {
            Mode = "Template", ClientId = request.ClientId, TemplateId = request.TemplateId, Snapshot = request.Snapshot,
            SalaryProfiles = profiles is not null && !request.ClearAnnualCtc && (profiles.Profiles.Count == 0 || profiles.Profiles.Any(r => r.SalaryStructureId == request.TemplateId))
                ? OverrideProfileInputs(profiles with { Attendance = usableAttendance?.PolicySnapshot }, request, savedSetup) : null,
            Overtime = usableAttendance?.Overtime,
            AllowPayableAbovePayrollDays = request.AllowPayableAbovePayrollDays,
            DateOfBirth = employee.DateOfBirth,
            Designation = employee.Designation,
            SkillCategory = JsonValue(employee.PersonalJson, "skillCategory"),
            EmploymentType = JsonValue(employee.PersonalJson, "employmentType"),
            PayPeriod = request.PayPeriod, PayrollDays = divisor,
            PresentDays = split?.Rows.Sum(r => r.PayableDays) ?? request.PresentDays ?? usableAttendance?.PresentDays,
            PayableDays = split?.Rows.Sum(r => r.PayableDays) ?? request.PayableDays ?? usableAttendance?.PayableDays, AnnualCtc = annual,
            PfPayableDaysBeforeChange = request.PfPayableDaysBeforeChange,
            AmountOverrides = componentInputs.Values.Where(input => input.Value.HasValue && input.Source != TemplateInputDefault)
                .ToDictionary(input => input.Name, input => input.Value!.Value),
            NamedInputs = request.NamedInputs,LocationOperandTokens=request.LocationOperandTokens,
            WorkLocationId=request.WorkLocationId??(employee.WorkLocationId>0?employee.WorkLocationId:null),
            LocationInputs=request.LocationInputs??(manualComplete&&manualRows.Count>0?locationStates.Select(row=>new PayrollSimulationLocationInput(row.WorkLocationId,row.PresentDays!.Value,row.PayableDays!.Value)).ToList():null)
        };
        var missing = componentInputs.Values.Where(input => !input.Value.HasValue&&!locationComponentIds.Contains(input.Name)&&!fullyAutomaticIds.Contains(input.Name)).ToList();
        // Never calculate plausible zero totals from missing Master input amounts.
        var managed=locationComponentIds.Count>0||hasAutomatic||temporary.LocationInputs is not null||manualRows.Count>0||manualLocationError.Length>0;
        var result=new PayrollSimulationResult();
        if(missing.Count==0&&(!managed||manualComplete||request.LocationInputs is not null))
        {
            try
            {
                var pfEmployee = new PayRunSourceEmployee
                {
                    Id = employee.Id, ClientId = employee.ClientId, EmployeeCode = employee.EmployeeCode,
                    PersonalJson = employee.PersonalJson,
                    WorkLocationId = employee.WorkLocationId,
                    SalaryStructureId = request.TemplateId, PayableOnlyAttendance = usableAttendance?.PayableOnlyEvidence,
                    ManagedLocationMonth = request.PayPeriod,
                    ManagedLocationContext = new() { Rules = locationRules, Locations = [], SavedRows = manualRows }
                };
                var previewHardship = HasHardshipInput(temporary) && locationRules.HardshipRates.Count > 0;
                var temporaryLocation = request.LocationInputs is not null || request.WorkLocationId.HasValue;
                if (locationRules.WageRates.Count > 0 || previewHardship && !temporaryLocation)
                {
                    await LoadSalaryRateContextsAsync(db, tx, locationRules, [pfEmployee], request.PayPeriod, manualRows);
                    temporary.Wages = pfEmployee.Wages;
                    if (previewHardship) temporary.Hardship = pfEmployee.Hardship;
                }
                if (previewHardship && temporaryLocation)
                {
                    var cycle = await ReadClientSimulationCycleAsync(db, tx, temporary, employee.Id);
                    temporary.Hardship = HardshipPayrollContext.ForTemplate(locationRules, request.PayPeriod,
                        temporary.WorkLocationId.GetValueOrDefault(), cycle?.Start, cycle?.End);
                }
                var scenario = savedSetup with { Components = draftComponents, Structures = [draftStructure] };
                var previewAttendance = divisor is int days && temporary.PayableDays is decimal payable
                    ? new PfSimulationAttendance(days, payable, HasTemporaryPfAttendance(request),
                        usableAttendance?.SourceType is "Monthly" or "MonthlySplit" or SalaryDivisorRules.OverrideSource)
                    : null;
                await LoadStatutoryPolicyPeriodsAsync(db, tx, [pfEmployee], request.PayPeriod, setupJson,
                    usePolicyCycle: true, scenarioSetup: scenario, previewAttendance: previewAttendance);
                var pfPeriod = pfEmployee.PfPolicyPeriod;
                temporary.PfFormulaCeiling = pfEmployee.PfInputs.Ceiling;
                if (managed)
                {
                    var locations = (await db.QueryAsync<WorkLocation>("SELECT Id,ClientId,Name,State,City,IsActive FROM worklocations WHERE ClientId=@ClientId AND IsActive=TRUE",
                        new { request.ClientId }, tx)).ToDictionary(row => row.Id);
                    result = SimulateManagedTemplate(temporary, locationRules, locations, pfPeriod, presentLimit: cycleDays,
                        excludePf: pfEmployee.PfExcluded, personalJson: employee.PersonalJson, statutoryBonusId: savedSetup.StatutoryBonusId,
                        esicPolicy: savedSetup.Esic, esicCoveredEarlier: pfEmployee.EsicCoveredEarlier,
                        splitSetupJson: split is null ? null : setupJson, splitGender: employee.Gender);
                }
                else result = SimulateTemplate(temporary, pfPeriod: pfPeriod, presentLimit: cycleDays,
                    excludePf: pfEmployee.PfExcluded, personalJson: employee.PersonalJson, statutoryBonusId: savedSetup.StatutoryBonusId,
                    esicPolicy: savedSetup.Esic, esicCoveredEarlier: pfEmployee.EsicCoveredEarlier);
            }
            catch (InvalidOperationException error)
            {
                result.Issues.Add(new("Error", "Payroll calculation", error.Message, "Review the effective policies, posting and attendance for this month."));
            }
        }
        if(!manualComplete&&request.LocationInputs is null)result.Issues.Add(new("Error","Location attendance",
            manualLocationError.Length>0?"Saved location days need review: "+manualLocationError:"Some saved location days are pending, not zero.",
            "Enter temporary days for every location in this simulator, or review and save the attendance grid."));
        foreach (var input in missing)
        {
            var component = request.Snapshot!.Components.Single(c => c.Id == input.Name);
            result.Issues.Add(new("Error", component.Code, input.Source, "Enter a temporary employee amount, including zero when intended."));
        }
        result.AllowPayableAbovePayrollDays = temporary.AllowPayableAbovePayrollDays;
        if (missing.Count > 0) CheckDays(result, temporary.PayrollDays, temporary.PresentDays, temporary.PayableDays, extraDutyUnits: temporary.AllowPayableAbovePayrollDays, presentLimit: cycleDays);
        if (!string.IsNullOrWhiteSpace(attendanceError))
            result.Issues.Add(new("Warning", "Attendance", "Saved present and payable days could not be used: " + attendanceError, "Enter reviewed temporary present and payable days for this what-if. Actual saved payroll remains unchanged."));
        result.Mode = "EmployeeTemplate";
        result.AttendanceCycleDays = cycleDays;
        result.ClientId = request.ClientId;
        result.EmployeeId = employee.Id;
        result.TemplateId = request.TemplateId;
        result.PayPeriod = request.PayPeriod;
        result.EmployeeCode = employee.EmployeeCode;
        result.EmployeeName = $"{employee.FirstName} {employee.LastName}".Trim();
        result.Employee = $"{result.EmployeeCode} - {result.EmployeeName}";
        if(result.LocationAllocations is null)SetSimulationLocations(result, [new(employee.WorkLocationId, employee.WorkLocationName, request.TemplateId)]);
        if(result.LocationInputs.Count==0)result.LocationInputs=locationStates;
        result.LocationComponentIds=locationComponentIds.ToList();
        result.ComponentInputs = componentInputs.ToDictionary(input => input.Key, input => input.Value.Value);
        result.Inputs =
        [
            new("PAYROLL_DAYS", divisor, divisorSource, "Days"),
            new("PRESENT_DAYS", temporary.PresentDays, request.PresentDays.HasValue ? "Temporary what-if input" : usableAttendance?.PresentDays is not null ? "Saved attendance" : "Not supplied", "Days"),
            new("PAYABLE_DAYS", temporary.PayableDays, request.PayableDays.HasValue ? "Temporary what-if input" : usableAttendance is not null ? "Saved attendance" : "Not supplied", "Days"),
            new("ANNUAL_CTC", annual, annualSource, "Amount")
        ];
        result.Inputs.AddRange(componentInputs.Values);
        ResolvePayrollMonths(ReadBirthDate(employee.DateOfBirth, employee.PersonalJson), request.PayPeriod, employee.PersonalJson).AddInputs(result.Inputs);
        new PfFormulaInputs(excludePf, temporary.PfFormulaCeiling).AddInputs(result.Inputs);
        if (temporary.Overtime is not null) result.Inputs.AddRange(OvertimeSimulationInputs(temporary.Overtime));
        result.AttendanceEvidence = DescribeAttendanceInput(usableAttendance, request) with
        {
            PolicyValidationError = attendanceError,
            Explanation = "Selected-template what-if only. " + DescribeAttendanceInput(usableAttendance, request).Explanation
        };
        await AddSimulationProfessionalTaxAsync(db, tx, result, request, employee.Id, setupJson);
        result.Coverage = "Selected salary template, effective-dated PF and Professional Tax calculated with temporary inputs. Projected TDS and approved adjustments require Saved employee payroll.";
        if (!employee.IsActive) result.Issues.Add(new("Info", "Employee", "This Employee Master record is inactive; it is available for a temporary what-if only.", "Actual payroll retains its employment eligibility checks."));
        await tx.RollbackAsync(token);
        return result;
    }

    private const string TemplateInputDefault = "Component / template default";

    internal static Dictionary<string, PayrollSimulationInput> ResolveEmployeeTemplateComponentInputs(PayrollSimulationRequest request, IReadOnlyDictionary<string, decimal> salary, string salarySource,
        bool excludePf = false, bool managedEsic = false)
    {
        var (components, structure) = SimulationSetup(request.Snapshot!, request.TemplateId);
        ValidateOverrides(structure, request.AmountOverrides);
        var editable = structure.Lines.Select(line => (Line: line, Component: components.Single(c => c.Id == line.ComponentId)))
            .Where(item => IsEmployeeTemplateManualInput(item.Line, item.Component)).ToList();
        var editableIds = editable.Select(item => item.Component.Id).ToHashSet(StringComparer.Ordinal);
        var cleared = request.ClearedComponentIds?.ToHashSet(StringComparer.Ordinal) ?? [];
        if (cleared.Any(id => !editableIds.Contains(id)) || request.AmountOverrides.Keys.Any(id => !editableIds.Contains(id))
            || cleared.Any(request.AmountOverrides.ContainsKey))
            throw new InvalidOperationException("Only manual inputs from this selected salary template can be entered or cleared. Formula results remain calculated.");
        var output = new Dictionary<string, PayrollSimulationInput>();
        foreach (var (line, component) in editable)
        {
            if (excludePf && IsPfContribution(component) || managedEsic && IsEsicContribution(component)) continue;
            decimal? value = null;
            string source;
            if (request.AmountOverrides.TryGetValue(component.Id, out var entered)) { value = entered; source = "Temporary what-if input"; }
            else if (cleared.Contains(component.Id)) source = "Cleared temporary input";
            else if (TryReadEmployeeTemplateAmount(salary, component.Id, component.Code, out value))
                source = value.HasValue ? salarySource : "Conflicting saved employee amounts";
            else if (NormalizeCalculationType(FirstText(line.CalculationType, component.CalculationType)) == "Manual / Variable")
            {
                value = 0; source = TemplateInputDefault;
            }
            else if (decimal.TryParse(ComponentFormula(line, component), NumberStyles.Number, CultureInfo.InvariantCulture, out var configured))
            {
                value = configured; source = TemplateInputDefault;
            }
            else source = "Employee amount and template default are both missing";
            if (value is < 0 or > 1000000000m) { value = null; source = "Amount outside the supported range"; }
            output[component.Id] = new(component.Id, value, source, "Amount");
        }
        return output;
    }

    private static bool IsEmployeeTemplateManualInput(SalaryStructureLine line, PayrollComponent component)
    {
        return !IsCalculatedSalaryTotal(component.Code) && IsEditableTemplateInput(FirstText(line.CalculationType, component.CalculationType), ComponentFormula(line, component));
    }

    internal static bool IsEditableTemplateInput(string calculationType, string formula)
    {
        if (calculationType.Equals("Percentage of CTC", StringComparison.OrdinalIgnoreCase)
            || calculationType.Equals("Percentage of Component", StringComparison.OrdinalIgnoreCase)) return false;
        var method = NormalizeCalculationType(calculationType);
        return method is "Fixed Amount" or "Daily Rate" or "Manual / Variable"
            || method == "Formula" && decimal.TryParse(formula.StartsWith('=') ? formula[1..].Trim() : formula, NumberStyles.Number, CultureInfo.InvariantCulture, out _);
    }

    private static bool TryReadEmployeeTemplateAmount(IReadOnlyDictionary<string, decimal> salary, string id, string code, out decimal? amount)
    {
        var matches = salary.Where(input => input.Key.Equals(id, StringComparison.OrdinalIgnoreCase) || input.Key.Equals(code, StringComparison.OrdinalIgnoreCase))
            .Select(input => input.Value).Distinct().Take(2).ToList();
        amount = matches.Count == 1 ? matches[0] : null;
        return matches.Count > 0;
    }

    private sealed class EmployeeTemplateMaster : Employee
    {
        public string? DateOfBirth { get; set; }
        public string WorkLocationName { get; set; } = "";
    }
}
