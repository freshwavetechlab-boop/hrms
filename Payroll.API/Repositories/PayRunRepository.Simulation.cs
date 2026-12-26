using System.Data;
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository
{
    public static void ValidateSimulationRequest(PayrollSimulationRequest request, bool excludePf = false, bool managedEsic = false)
    {
        ValidateLocationSimulationInputs(request);
        if (request.EmploymentType is { Length: > 255 } || request.EmploymentType is not null && request.Mode != "Template")
            throw new InvalidOperationException("Select an employee type in template mode. Employee calculations use the saved Employee Master type.");
        if (request.Designation is { Length: > 255 } || request.Designation is not null && request.Mode != "Template")
            throw new InvalidOperationException("Select a designation in template mode. Employee calculations use the saved Employee Master designation.");
        if (request.SkillCategory is { Length: > 255 } || request.SkillCategory is not null && request.Mode != "Template")
            throw new InvalidOperationException("Select a category in template mode. Employee calculations use the saved Employee Master category.");
        if (request.Mode is not ("Template" or "Employee" or "EmployeeTemplate") || request.ClientId <= 0 || request.TemplateId is null || request.TemplateId.Length > 40
            || request.AnnualCtc is < 0 or > 1000000000m || request.PayrollDays is < 1 or > 31
            || request.PayableDays is < 0 or > SalaryDivisorRules.MaximumPayableUnits || request.PresentDays is < 0 or > 31
            || request.AmountOverrides is null || request.AmountOverrides.Count > 100 || request.AmountOverrides.Any(p => p.Key.Length > 40 || p.Value < 0 || p.Value > 1000000000m))
            throw new InvalidOperationException("Select a client and valid non-negative simulation inputs. Payroll days must be 1-31.");
        if ((request.Mode is "Employee" or "EmployeeTemplate") && (request.EmployeeId is not > 0 || !DateTime.TryParseExact(request.PayPeriod + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out _)))
            throw new InvalidOperationException("Select an employee and a valid payroll month (YYYY-MM).");
        if (request.Mode is "Template" or "EmployeeTemplate")
        {
            if (request.Snapshot is null || request.Snapshot.Mode != "Template" || request.Snapshot.ClientId != request.ClientId) throw new InvalidOperationException("Provide the selected client's template draft.");
            var snapshot = request.Snapshot;
            if ((excludePf || managedEsic) && snapshot.Components is not null && snapshot.Lines is not null
                && snapshot.Components.All(component => component is not null) && snapshot.Lines.All(line => line is not null))
            {
                var systemIds = snapshot.Components.Where(c => excludePf && IsPfContribution(c.Code, c.Category, c.StatutoryType)
                    || managedEsic && IsEsicContribution(c.Code, c.Category, c.StatutoryType))
                    .Select(c => c.Id).ToHashSet(StringComparer.Ordinal);
                snapshot = snapshot with
                {
                    Components = snapshot.Components.Select(c => systemIds.Contains(c.Id) ? c with { Formula = "", Value = "0" } : c).ToList(),
                    Lines = snapshot.Lines.Select(line => systemIds.Contains(line.ComponentId) ? line with { Formula = "", Value = "0" } : line).ToList()
                };
            }
            PayrollAdvisorService.Validate(snapshot, request.LocationOperandTokens);
        }
        if (request.ClearedComponentIds is { Count: > 100 } || request.ClearedComponentIds?.Any(id => string.IsNullOrWhiteSpace(id) || id.Length > 40) == true
            || request.ClearedComponentIds is { } cleared && cleared.Distinct(StringComparer.Ordinal).Count() != cleared.Count
            || request.Mode != "EmployeeTemplate" && (request.ClearAnnualCtc || request.ClearedComponentIds is { Count: > 0 })
            || request.ClearAnnualCtc && request.AnnualCtc.HasValue)
            throw new InvalidOperationException("Clear inputs only within an employee template what-if, without supplying the same annual input.");
        if (request.PfPayableDaysBeforeChange is decimal before
            && (before < 0 || before > 31 || decimal.Round(before, 2) != before))
            throw new InvalidOperationException("Enter payable days before the PF change from 0 to 31, with up to two decimals.");
    }

    private static (List<PayrollComponent> Components, SalaryStructureSetup Structure) SimulationSetup(PayrollReviewSnapshot snapshot, string id)
    {
        var components = snapshot.Components.Select(c => new PayrollComponent(c.Id, c.Code, c.Code, c.Category, c.ComponentRole, c.StatutoryType,
            c.CalculationType, c.Value, c.Formula, c.BaseComponent, c.ProRata, c.Active, c.Priority, c.PayType, c.Taxable)).ToList();
        var structure = new SalaryStructureSetup(id, snapshot.ClientId.ToString(CultureInfo.InvariantCulture), snapshot.AnnualCtc.ToString(CultureInfo.InvariantCulture),
            snapshot.Lines.Select(l => new SalaryStructureLine(l.ComponentId, l.Value, l.CalculationType, l.Formula, l.BaseComponent, l.ProRataOverride, l.RoundingMode ?? "")).ToList(), true, snapshot.PfCappingEnabled);
        return (components, structure);
    }

    internal static (int? Days, string Source) InteractiveSimulationDivisor(PayrollSimulationRequest request, PayRunAttendance? attendance = null, int? policyDivisor = null)
    {
        if (request.PayrollDays is int manual) return (manual, "Temporary what-if input");
        if (attendance?.EffectivePolicyDivisor is int effective) return (effective, "Effective attendance cycle");
        if (policyDivisor.HasValue && (attendance is null || MonthlyPayrollCalendar.UsesCalendarDivisor(attendance.SourceType)))
            return (policyDivisor, "Effective attendance cycle");
        if (attendance is { FromMonthlySnapshot: true, WorkingDays: >= 1 and <= 31 }
            && attendance.WorkingDays == decimal.Truncate(attendance.WorkingDays))
            return ((int)attendance.WorkingDays, "Saved monthly attendance divisor");
        if (DateTime.TryParseExact(request.PayPeriod + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var month))
            return (DateTime.DaysInMonth(month.Year, month.Month), "Calendar month");
        return (null, "Select a pay month");
    }

    public static PayrollSimulationResult SimulateTemplate(PayrollSimulationRequest request, bool interactive = false, int? policyDivisor = null,
        PfPolicyPeriod? pfPeriod = null, int? presentLimit = null, bool excludePf = false, string? personalJson = null, string? statutoryBonusId = null,
        EsicPolicy? esicPolicy = null, bool esicCoveredEarlier = false)
    {
        excludePf |= EmployeePfCoverage.IsExcluded(personalJson);
        var managedEsic = esicPolicy is { Enabled: true };
        ValidateSimulationRequest(request, excludePf, managedEsic);
        // The initial request is validated before loading policy. Enforce the normal limit once it is resolved.
        if (request.PayableDays > 31 && !request.ReviewedExtraDutyUnits && !request.AllowPayableAbovePayrollDays)
            throw new InvalidOperationException("Payable days cannot exceed payroll days for this attendance policy.");
        if (excludePf) pfPeriod = null;
        var result = new PayrollSimulationResult { Mode = "Template", ClientId = request.ClientId, PayPeriod = request.PayPeriod, TemplateId = request.TemplateId, AttendanceCycleDays = presentLimit, Coverage = "Template arithmetic with applicable PF and ESIC policies. Choose a PT state and gender to preview Professional Tax. Saved employee amounts, approved adjustments and projected TDS are available in employee payroll simulation." };
        var (components, structure) = SimulationSetup(request.Snapshot!, request.TemplateId);
        structure = EmployeeEarnings(structure, components, personalJson, request.PayPeriod, statutoryBonusId);
        result.PfCappingStatus = PfCappingStatus(components, [structure], personalJson);
        var assignedIds = structure.Lines.Select(line => line.ComponentId).ToHashSet(StringComparer.Ordinal);
        var excludedStatutoryIds = ExcludedStatutoryIds(components.Where(component => assignedIds.Contains(component.Id)).ToArray(), personalJson);
        var (divisor, divisorSource) = interactive ? InteractiveSimulationDivisor(request, policyDivisor: policyDivisor) : (request.PayrollDays, "What-if input");
        result.Inputs = [new("PAYROLL_DAYS", divisor, divisorSource, "Days"), new("PRESENT_DAYS", request.PresentDays, "What-if input", "Days"), new("PAYABLE_DAYS", request.PayableDays, "What-if input", "Days"), new("ANNUAL_CTC", request.AnnualCtc, "Template / what-if input", "Amount")];
        var birthday = BirthdayEligibility(ReadBirthDate(request.DateOfBirth, personalJson), request.PayPeriod, personalJson);
        result.Inputs.Add(BirthdayInput(birthday));
        if (request.Overtime is not null) result.Inputs.AddRange(OvertimeSimulationInputs(request.Overtime));
        if (OvertimeTemplateIssue(structure, components, request.Overtime) is { } overtimeIssue)
        {
            result.Issues.Add(new("Error", "Overtime", overtimeIssue, "Review monthly attendance and the salary template."));
            return result;
        }
        result.AllowPayableAbovePayrollDays = request.AllowPayableAbovePayrollDays;
        if (!CheckDays(result, divisor, request.PresentDays, request.PayableDays, extraDutyUnits: request.ReviewedExtraDutyUnits || request.AllowPayableAbovePayrollDays, presentLimit: presentLimit)) return result;
        var usesCtc = structure.Lines.Any(l => {
            var c = components.First(x => x.Id == l.ComponentId);
            if (excludePf && IsPfContribution(c) || managedEsic && IsEsicContribution(c) || excludedStatutoryIds.Contains(c.Id) || c.Id == statutoryBonusId) return false;
            return FormulaReferences(ComponentFormula(l, c)).Any(t => t is "CTC" or "MONTHLY_CTC" or "ANNUAL_CTC")
                || NormalizeCalculationType(FirstText(l.CalculationType, c.CalculationType)) == "Residual / Balancing" && FirstText(l.BaseComponent, c.BaseComponent, "MONTHLY_CTC").ToUpperInvariant() is "CTC" or "MONTHLY_CTC" or "ANNUAL_CTC";
        });
        if (usesCtc && request.AnnualCtc is null) result.Issues.Add(new("Error", "CTC", "Annual CTC is missing, not zero.", "Supply an explicit annual CTC, including zero if that is intentional."));
        ValidateOverrides(structure, request.AmountOverrides);
        result.Issues.AddRange(InspectTemplate(components, structure, request.AmountOverrides, request.NamedInputs, excludePf: excludePf,
            excludedStatutoryIds: excludedStatutoryIds, statutoryBonusId: statutoryBonusId, managedEsic: managedEsic));
        if (!result.Complete) return result;
        try
        {
            pfPeriod = ApplyPfPreviewAttendance(result, pfPeriod, divisor!.Value, request.PayableDays!.Value, request.PfPayableDaysBeforeChange);
            pfPeriod = BindRuntimePfMappings(components, structure, pfPeriod, personalJson);
            if (request.SalaryProfiles is { } profiles)
            {
                var employee = new PayRunSourceEmployee
                {
                    ClientId = request.ClientId, SalaryStructureId = request.TemplateId, SalaryProfiles = profiles,
                    AllowPayableAbovePayrollDays = request.AllowPayableAbovePayrollDays,
                    PersonalJson = personalJson ?? "{}", DateOfBirth = request.DateOfBirth, Overtime = request.Overtime,
                    PfPolicyPeriod = pfPeriod, PfExcluded = excludePf, EsicCoveredEarlier = esicCoveredEarlier,
                    Designation = request.Designation ?? "",
                    PersonalDetails = new() { SkillCategory = request.SkillCategory ?? "", EmploymentType = request.EmploymentType ?? "" },
                    Wages = request.Wages, Hardship = request.Hardship, HardshipWhatIf = true
                };
                var setup = ProfilePreviewSetup(new(components, [structure], new(false, "", "Monthly", []), statutoryBonusId, esicPolicy), profiles);
                result.PfCappingStatus = ProfileCappingStatus(setup, profiles, structure, personalJson);
                CalculateConfiguredSalary(employee, setup, request.PayPeriod, divisor.Value, request.PresentDays, request.PayableDays.Value, result.Lines);
            }
            else CalculateStructureLines(components, structure, decimal.Round((request.AnnualCtc ?? 0) / 12m, 2), divisor!.Value, request.PresentDays!.Value, request.PayableDays!.Value,
                pfPeriod, overrides: request.AmountOverrides, trace: result.Lines, reviewedExtraDutyUnits: request.ReviewedExtraDutyUnits || request.AllowPayableAbovePayrollDays,namedInputs:request.NamedInputs,
                hardship: request.Hardship?.ForLocation(null, request.PayableDays.Value, estimate: true), employeeCategory: request.SkillCategory, employeeDesignation: request.Designation, employmentType: request.EmploymentType,
                excludePf: excludePf, statutoryBonusId: statutoryBonusId, excludedStatutoryIds: excludedStatutoryIds,
                esicPolicy: esicPolicy, esicCoveredEarlier: esicCoveredEarlier, overtime: request.Overtime, birthday: birthday, wages: request.Wages);
            AddHardshipPreviewIssue(result);
            result.Gross = result.Lines.Where(l => IsPayableEarningCategory(l.Category)).Sum(l => l.Earned);
            result.Deductions = result.Lines.Where(l => IsDeductionCategory(l.Category)).Sum(l => l.Earned);
            result.Benefits = result.Lines.Where(l => l.Category == "Benefit").Sum(l => l.Earned);
            result.Net = Math.Max(0, result.Gross.Value - result.Deductions.Value);
        }
        catch (Exception e) when (e is InvalidOperationException or OverflowException or FormatException) { result.Lines.Clear(); result.Issues.Add(new("Error", "Calculation", e.Message, "Correct the indicated component or add its dependency, then simulate again.")); }
        return result;
    }

    public async Task<PayrollSimulationResult> SimulateInteractiveTemplateAsync(PayrollSimulationRequest request, CancellationToken token,
        int? basicPayEmployeeId = null, bool basicPayPreview = false)
    {
        if (HasHardshipInput(request) || UsesWageRate(request))
            return await SimulateTemplateWithLocationsAsync(request, token, basicPayEmployeeId, basicPayPreview);
        await using var db = CreateConnection();
        await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, token);
        var setupJson = await PayrollDataTableStore.GetSetupJsonAsync(db, tx, request.ClientId, basicPayPreview ? request.PayPeriod : null);
        if (basicPayPreview)
        {
            UseEffectiveBasicPayTemplate(request, setupJson);
            if (HasHardshipInput(request) || UsesWageRate(request) || !request.PreviewSingleProfile && basicPayEmployeeId is int splitId
                && MonthlyPayrollCalendar.TryGetDays(request.PayPeriod, out _)
                && (await ManualLocationAttendance.ReadAsync(db, tx, request.ClientId, request.PayPeriod)).MonthlySplits.ContainsKey(splitId))
                return await SimulateTemplateWithLocationsAsync(request, token, basicPayEmployeeId, basicPayPreview);
        }
        var policies = SettingsRepository.PoliciesFromSetup(setupJson);
        var statutoryBonusId = policies.BonusComponentId?.ToString(CultureInfo.InvariantCulture);
        var personalJson = await ReadBasicPayPersonalJsonAsync(db, tx, request, basicPayEmployeeId);
        var excludePf = EmployeePfCoverage.IsExcluded(personalJson);
        if (basicPayPreview && basicPayEmployeeId is int profileId)
            request.SalaryProfiles = await PreviewProfilesAsync(db, tx, request, profileId, setupJson);
        if (!MonthlyPayrollCalendar.TryGetDays(request.PayPeriod, out _)) return SimulateTemplate(request, interactive: true,
            excludePf: excludePf, personalJson: personalJson, statutoryBonusId: statutoryBonusId, esicPolicy: policies.Esic);
        var cycle = await ReadClientSimulationCycleAsync(db, tx, request, basicPayEmployeeId);
        ValidateSimulationRequest(request, excludePf, policies.Esic is { Enabled: true });
        // A template can use a saved daily amount instead of a WAGE_RATE token.
        if (policies.Esic is { Enabled: true } && !string.IsNullOrWhiteSpace(request.SkillCategory)
            && request.Snapshot?.Components.Any(c => IsEsicContribution(c.Code, c.Category, c.StatutoryType)) == true)
        {
            var rules = await LocationSalaryRulesRepository.ReadAsync(db, tx, request.ClientId);
            request.Wages = CategoryWages.ForPeriod(rules, request.ClientId, request.SkillCategory, request.PayPeriod, cycle?.Start, cycle?.End);
        }
        var pfPeriod = excludePf ? null : await ReadTemplateSimulationPfPeriodAsync(db, tx, request, cycle);
        var basis = basicPayPreview
            ? await ApplyBasicPaySalaryDivisorAsync(db, tx, request, cycle, basicPayEmployeeId)
            : await ReadSimulationSalaryDivisorAsync(db, tx, request, cycle);
        var esicCoverage = basicPayEmployeeId is int employeeId
            && (await ReadEsicCoverageAsync(db, tx, policies.Esic, request.ClientId, request.PayPeriod, [employeeId])).Contains(employeeId);
        var result = SimulateTemplate(request, interactive: true, policyDivisor: basis?.Days ?? SimulationCycleDivisor(cycle),
            pfPeriod: pfPeriod, presentLimit: basis?.CycleDays, excludePf: excludePf, personalJson: personalJson, statutoryBonusId: statutoryBonusId,
            esicPolicy: policies.Esic, esicCoveredEarlier: esicCoverage);
        if (basicPayPreview) await AddBasicPayPfWageAsync(db, tx, result, request, pfPeriod);
        await AddSimulationProfessionalTaxAsync(db, tx, result, request, basicPayEmployeeId, personalJson: personalJson);
        return result;
    }

    private static bool UsesWageRate(PayrollSimulationRequest request) =>
        request.Snapshot?.Lines?.Any(l => l is not null && ReferencesWageRate(l.Formula + " " + l.Value)) == true
        || request.Snapshot?.Components?.Any(c => c is not null && ReferencesWageRate(c.Formula + " " + c.Value)) == true;

    private static PayrollSimulationInput BirthdayInput(decimal eligible) =>
        new(PayrollValueCatalogue.BirthdayMonth, eligible, "Employee Master / payroll month", "Flag");

    private static async Task<string?> ReadBasicPayPersonalJsonAsync(MySqlConnection db, MySqlTransaction tx,
        PayrollSimulationRequest request, int? employeeId)
    {
        var employee = employeeId is int id ? await db.QuerySingleOrDefaultAsync<PayRunSourceEmployee>("""
            SELECT CAST(e.PersonalJson AS CHAR) PersonalJson, p.DateOfBirth, e.Gender, e.Designation
            FROM employees e LEFT JOIN employeepersonaldetails p ON p.EmployeeId=e.Id
            WHERE e.Id=@id AND e.ClientId=@ClientId
            """, new { id, request.ClientId }, tx) : null;
        request.DateOfBirth = employee?.DateOfBirth;
        request.SplitGender = employee?.Gender;
        request.Designation ??= employee?.Designation;
        request.EmploymentType ??= employee?.PayrollEmploymentType;
        request.SkillCategory ??= employee?.PayrollSkillCategory;
        var saved = employee?.PersonalJson;
        if (request.PreviewProRataChanges is not { Count: > 0 } && request.PreviewPfApplicable is null && request.PreviewPfCappingChange is null && request.PreviewDeductionChanges is not { Count: > 0 }) return saved;
        var preview = new Employee { PersonalJson = saved ?? "{}" };
        PayrollDataTableStore.SetEmployeeStatutoryCoverage(preview, saved, request.PreviewPfApplicable, request.PreviewDeductionChanges, request.PreviewPfCappingChange, request.PreviewProRataChanges);
        return preview.PersonalJson;
    }

    private static async Task AddBasicPayPfWageAsync(MySqlConnection db, MySqlTransaction tx,
        PayrollSimulationResult result, PayrollSimulationRequest request, PfPolicyPeriod? period)
    {
        if (!result.Complete) return;
        var wageBase = period?.Versions.LastOrDefault()?.BaseComponentCode;
        if (string.IsNullOrWhiteSpace(wageBase))
        {
            var (components, structure) = SimulationSetup(request.Snapshot!, request.TemplateId);
            var deduction = components.FirstOrDefault(component => IsDeductionCategory(component.Category) && IsPfContribution(component)
                && structure.Lines.Any(line => line.ComponentId == component.Id));
            if (deduction is not null)
                wageBase = ReadGlobalPfFormula(ComponentFormula(structure.Lines.Single(line => line.ComponentId == deduction.Id), deduction))?.WageBase;
        }
        if (string.IsNullOrWhiteSpace(wageBase)) return;
        var wages = wageBase.Split('+').Select(code => result.Lines.FirstOrDefault(line => line.Code.Equals(code, StringComparison.OrdinalIgnoreCase))).ToArray();
        if (wages.Any(line => line is null)) return;
        result.Inputs.Add(new("PF_MONTHLY_WAGE", wages.Sum(line => line!.Monthly), "Salary template PF wage base", "Amount"));
        var cutoff = DateOnly.FromDateTime(PayPeriodStart(request.PayPeriod).AddMonths(1));
        var ceiling = (await PfPolicyRepository.ReadGlobalCeilingsAsync(db, tx))
            .Where(version => version.EffectiveFrom < cutoff).MaxBy(version => version.EffectiveFrom);
        if (ceiling is not null)
            result.Inputs.Add(new("PF_MONTHLY_CEILING", ceiling.MonthlyWageCeiling, "Global PF wage ceiling", "Amount"));
    }

    private static bool HasHardshipInput(PayrollSimulationRequest request) =>
        request.Snapshot?.Components?.Any(c => c is not null && string.Equals(c.Code, "HARDSHIP_RATE", StringComparison.OrdinalIgnoreCase)
            && request.Snapshot.Lines?.Any(line => line?.ComponentId == c.Id) == true) == true;

    private static void AddHardshipPreviewIssue(PayrollSimulationResult result)
    {
        if (result.Lines.Any(line => line.Source.StartsWith("Estimate:", StringComparison.Ordinal)
            && line.Source.Contains("hardship rate", StringComparison.OrdinalIgnoreCase)))
            result.Issues.Add(new("Warning", "Hardship allowance", "The hardship rate is estimated from calendar days.",
                "Record payable days by date for the exact amount when a posting or rate changes during the cycle."));
    }

    private static async Task<AttendanceCycleRange?> ReadClientSimulationCycleAsync(MySqlConnection db, MySqlTransaction tx, PayrollSimulationRequest request, int? employeeId = null)
    {
        if (!MonthlyPayrollCalendar.TryGetDays(request.PayPeriod, out _)) return null;
        if (employeeId is > 0)
        {
            var settingsForClient = await AttendanceIntegrationRepository.ReadAsync(db, tx, request.ClientId);
            if (SalaryDivisorRules.Cycle(settingsForClient.EmployeeCycles.GetValueOrDefault(employeeId.Value), request.PayPeriod)
                is { StartDay: int start, EndDay: int end })
                return CycleRangeFor(request.PayPeriod, start, end);
        }
        var settings = await db.QueryFirstOrDefaultAsync<AttendanceCycleDivisorRow>(@"SELECT attendance_cycle_start_day StartDay,attendance_cycle_end_day EndDay
FROM leave_attendance_preferences WHERE client_id=@ClientId AND COALESCE(work_location_id,0) IN (0,@WorkLocationId)
ORDER BY COALESCE(work_location_id,0) DESC,id DESC LIMIT 1", new { request.ClientId, WorkLocationId = request.WorkLocationId.GetValueOrDefault() }, tx);
        return CycleRangeFor(request.PayPeriod, settings?.StartDay ?? 1, settings?.EndDay ?? 31);
    }

    private static int? SimulationCycleDivisor(AttendanceCycleRange? range)
    {
        if (range is null) return null;
        var days = (range.End - range.Start).Days + 1;
        return days is >= 1 and <= 31 ? days : null;
    }

    private static async Task<AttendanceSalaryDivisor?> ReadSimulationSalaryDivisorAsync(MySqlConnection db, MySqlTransaction tx,
        PayrollSimulationRequest request, AttendanceCycleRange? cycle)
    {
        if (cycle is null) return null;
        var basis = await WeeklyOffAttendanceService.ReadTemplateSalaryDivisorAsync(db, tx, request.ClientId, request.PayPeriod,
            request.SkillCategory, request.WorkLocationId.GetValueOrDefault(), cycle.Start, cycle.End);
        request.AllowPayableAbovePayrollDays = basis?.AllowPayableAbovePayrollDays == true;
        return request.PayrollDays.HasValue ? null : basis;
    }

    private static async Task<AttendanceSalaryDivisor?> ApplyBasicPaySalaryDivisorAsync(MySqlConnection db, MySqlTransaction tx,
        PayrollSimulationRequest request, AttendanceCycleRange? cycle, int? employeeId)
    {
        AttendanceSalaryDivisor? basis = null;
        if (employeeId is int id)
        {
            var overtimeInput = new PayRunAttendance { EmployeeId = id };
            await LoadPayrollOvertimeAsync(db, tx, request.ClientId, request.PayPeriod, [overtimeInput]);
            request.Overtime = overtimeInput.Overtime;
            var bases = await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, request.ClientId, request.PayPeriod, [id], includeDefaults: true);
            basis = bases.GetValueOrDefault(id);
            var manual = await db.ExecuteScalarAsync<int?>("""
                SELECT CAST(working_days AS SIGNED) FROM employee_monthly_attendance
                WHERE client_id=@ClientId AND employee_id=@id AND attendance_month=@PayPeriod AND source_type=@Source
                """, new { request.ClientId, id, request.PayPeriod, Source = SalaryDivisorRules.OverrideSource }, tx);
            if (manual is int days)
            {
                var cycles = await ReadAttendanceCycleDivisorsAsync(db, tx, request.ClientId, request.PayPeriod, [id]);
                basis = new(cycles.GetValueOrDefault(id, days), days, SalaryDivisorRules.Fixed)
                    { AllowPayableAbovePayrollDays = basis?.AllowPayableAbovePayrollDays == true };
            }
        }
        else if (cycle is not null)
            basis = await WeeklyOffAttendanceService.ReadTemplateSalaryDivisorAsync(db, tx, request.ClientId, request.PayPeriod,
                request.SkillCategory, request.WorkLocationId.GetValueOrDefault(), cycle.Start, cycle.End);
        if (basis is { Issue.Length: > 0 }) throw new InvalidOperationException(basis.Issue);
        request.PayrollDays = basis?.Days ?? request.PayrollDays;
        request.AllowPayableAbovePayrollDays = basis?.AllowPayableAbovePayrollDays == true;
        request.PayableDays ??= request.PayrollDays;
        request.PresentDays = Math.Min(request.PayableDays.GetValueOrDefault(), basis?.CycleDays ?? 31);
        return basis;
    }

    private static async Task<PfPolicyPeriod?> ReadTemplateSimulationPfPeriodAsync(MySqlConnection db, MySqlTransaction tx,
        PayrollSimulationRequest request, AttendanceCycleRange? cycle)
    {
        if (cycle is null) return null;
        var start = DateOnly.FromDateTime(cycle.Start);
        var end = DateOnly.FromDateTime(cycle.End);
        var (components, structure) = SimulationSetup(request.Snapshot!, request.TemplateId);
        var policies = await PfPolicyRepository.ReadVersionsAsync(db, tx, request.ClientId);
        var versions = PfPolicyCalculator.ApplicableVersions(policies, structure.Id, start, end);
        if (versions.Count == 0)
        {
            var ceilings = await PfPolicyRepository.ReadGlobalCeilingsAsync(db, tx);
            versions = ApplicableGlobalPfVersions(new(components, [structure], new(false, "", "Monthly", [])), structure, ceilings, start, end);
        }
        return versions.Count == 0 ? null : new(start, end, versions, []);
    }

    private sealed record PfSimulationAttendance(int PayrollDays, decimal PayableDays, bool Temporary, bool Monthly)
    {
        public bool UsesScenario(PfPolicyPeriod period) =>
            Temporary || Monthly && IsDeterministicPayable(period, PayrollDays, PayableDays);
    }

    private static bool IsDeterministicPayable(PfPolicyPeriod period, int payrollDays, decimal payable) =>
        payable == 0 || payable == payrollDays && payrollDays == period.End.DayNumber - period.Start.DayNumber + 1;

    private static bool HasTemporaryPfAttendance(PayrollSimulationRequest request) =>
        request.PayrollDays.HasValue || request.PresentDays.HasValue || request.PayableDays.HasValue
        || request.LocationInputs is not null || request.PfPayableDaysBeforeChange.HasValue;

    internal static PfPolicyPeriod? ApplyPfPreviewAttendance(PayrollSimulationResult result, PfPolicyPeriod? period,
        int payrollDays, decimal payable, decimal? beforeChange)
    {
        if (period is null || period.Versions.Count <= 1) return period;
        var calendarDays = period.End.DayNumber - period.Start.DayNumber + 1;
        if (period.Versions.Count == 2)
        {
            var date = period.Versions[1].EffectiveFrom;
            var beforeDays = date.DayNumber - period.Start.DayNumber;
            result.PfPreviewSplit = new(date, beforeDays, calendarDays - beforeDays);
        }
        if (beforeChange is null && period.Days.Count > 0) return period;

        IReadOnlyList<decimal> splitPayable;
        if (IsDeterministicPayable(period, payrollDays, payable))
        {
            splitPayable = Enumerable.Range(0, period.Versions.Count).Select(index =>
            {
                var (from, to) = PfPolicyCalculator.SegmentDates(period, index);
                return payable == 0 ? 0m : to.DayNumber - from.DayNumber + 1;
            }).ToArray();
        }
        else if (result.PfPreviewSplit is { } split && beforeChange is decimal before)
        {
            var after = payable - before;
            if (before < 0 || before > split.BeforeDays || after < 0 || after > split.AfterDays
                || decimal.Round(before, 2) != before || decimal.Round(after, 2) != after)
                throw new InvalidOperationException($"For this preview, enter 0–{split.BeforeDays} payable days before the PF change and leave 0–{split.AfterDays} payable days after it.");
            splitPayable = [before, after];
        }
        else
        {
            throw new InvalidOperationException(result.PfPreviewSplit is null
                ? "This cycle has multiple PF changes. Preview using saved daily attendance to resolve each cutoff."
                : "Use saved daily attendance or enter the payable days before the PF change in Salary Template Simulator.");
        }
        result.Issues.Add(new("Info", "PF policy", "This preview uses scenario payable days for each PF period.", "Run payroll using verified attendance."));
        return period with { Days = [], PreviewPayableByVersion = splitPayable };
    }

    private static async Task<(int? Days, string Source, int? CycleDays)> ResolveInteractiveEmployeeDivisorAsync(MySqlConnection db, MySqlTransaction tx,
        PayrollSimulationRequest request, int employeeId, PayRunAttendance? attendance)
    {
        int? policyDivisor = null;
        request.AllowPayableAbovePayrollDays = attendance?.AllowPayableAbovePayrollDays == true;
        if (request.PayrollDays.HasValue && (MonthlyPayrollCalendar.UsesCalendarDivisor(attendance?.SourceType)
            || attendance?.SourceType == SalaryDivisorRules.OverrideSource))
        {
            var manualBases = await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, request.ClientId, request.PayPeriod, [employeeId]);
            request.AllowPayableAbovePayrollDays = manualBases.GetValueOrDefault(employeeId)?.AllowPayableAbovePayrollDays == true;
        }
        if (!request.PayrollDays.HasValue && attendance?.EffectivePolicyDivisor is null
            && MonthlyPayrollCalendar.UsesCalendarDivisor(attendance?.SourceType))
        {
            var bases = await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, request.ClientId, request.PayPeriod, [employeeId]);
            if (bases.TryGetValue(employeeId, out var basis))
            {
                if (basis.Issue.Length > 0) throw new InvalidOperationException(basis.Issue);
                request.AllowPayableAbovePayrollDays = basis.AllowPayableAbovePayrollDays;
                return (basis.Days, "Effective salary divisor policy", basis.CycleDays);
            }
            var divisors = await ReadAttendanceCycleDivisorsAsync(db, tx, request.ClientId, request.PayPeriod, [employeeId]);
            if (divisors.TryGetValue(employeeId, out var days)) policyDivisor = days;
        }
        var (value, source) = InteractiveSimulationDivisor(request, attendance, policyDivisor);
        return (value, source, attendance?.ActualCycleDays);
    }

    private static bool CheckDays(PayrollSimulationResult result, int? days, decimal? present, decimal? payable,
        bool allowUnknownPresent = false, bool extraDutyUnits = false, int? presentLimit = null)
    {
        if (days is null || present is null&&!allowUnknownPresent || payable is null) result.Issues.Add(new("Error", "Attendance", "Payroll, present or payable days are missing. Missing attendance cannot mean zero or a full month.", "Supply reviewed attendance for the selected period. Unknown presence is supported only by an explicit reviewed payable-only source import."));
        else if (days is < 1 or > 31 || present < 0 || payable < 0 || present > (presentLimit ?? days) || payable > (extraDutyUnits ? 999.99m : days))
            result.Issues.Add(new("Error", "Attendance", $"Present must be between 0 and {presentLimit ?? days}, and Payable between 0 and {(extraDutyUnits ? 999.99m : days)}.", "Correct the attendance inputs. Fractions such as 22.5 are allowed."));
        return result.Complete;
    }

    private static void ValidateOverrides(SalaryStructureSetup structure, Dictionary<string, decimal> overrides)
    {
        if (overrides.Keys.Any(id => !structure.Lines.Any(l => l.ComponentId == id))) throw new InvalidOperationException("A what-if amount references a component outside this template.");
    }

    private static List<PayrollSimulationIssue> InspectTemplate(List<PayrollComponent> components, SalaryStructureSetup structure, Dictionary<string, decimal> overrides,NamedFormulaInputContext? namedInputs=null,IReadOnlyDictionary<string,decimal>? locationOperands=null,IReadOnlySet<string>? locationFormulaIds=null, bool excludePf = false,
        IReadOnlySet<string>? excludedStatutoryIds = null, string? statutoryBonusId = null, bool managedEsic = false)
    {
        if(namedInputs is not null)
        {
            if (namedInputs.ReportedPeriodProof is { } proof)
                ReportedPeriodCalculationContext.Validate(namedInputs,components.SelectMany(c=>new[]{c.Id,c.Code}),proof.Bound.PayrollDivisor,proof.Bound.PayableDays);
            else ReviewedNamedFormulaInputs.ValidateContext(namedInputs,components.SelectMany(c=>new[]{c.Id,c.Code}));
        }
        var issues = new List<PayrollSimulationIssue>();
        foreach (var line in structure.Lines)
        {
            var c = components.FirstOrDefault(c => c.Id == line.ComponentId);
            if (c is null || !c.Active) { issues.Add(new("Error", c?.Code ?? line.ComponentId, "Component is missing or inactive.", "Choose an active component.")); continue; }
            if (excludePf && IsPfContribution(c) || managedEsic && IsEsicContribution(c) || excludedStatutoryIds?.Contains(c.Id) == true || c.Id == statutoryBonusId) continue;
            var type = NormalizeCalculationType(FirstText(line.CalculationType, c.CalculationType));
            var formula = ComponentFormula(line, c);
            if (type is "Fixed Amount" or "Daily Rate" && !overrides.ContainsKey(c.Id) && !overrides.ContainsKey(c.Code) && !decimal.TryParse(formula, NumberStyles.Number, CultureInfo.InvariantCulture, out _) && locationFormulaIds?.Contains(c.Id) != true) issues.Add(new("Error", c.Code, "Required amount or daily rate is missing or not numeric.", "Enter a component/template amount or supply an employee amount. An explicit zero is different from blank."));
            if (type == "Manual / Variable") issues.Add(new("Info", c.Code, "This component calculates zero; approved period adjustments are separate payroll lines.", "Review Employee mode for approved adjustments. No formula token for transaction units is currently supported."));
            if (type == "Formula" && (NullableBool(line.ProRataOverride) ?? c.ProRata) && Regex.IsMatch(formula, @"_EARNED\b|\b(PAYABLE_DAYS|PRESENT_DAYS|LOP_DAYS|GROSS_EARNED|EARNED_EARNINGS_BEFORE_THIS)\b", RegexOptions.IgnoreCase)) issues.Add(new("Warning", c.Code, "Formula uses earned/attendance values and applies attendance again.", "Review the pro-rata setting to avoid reducing the amount twice."));
            if (type == "Formula" || type == "Daily Rate" && locationFormulaIds?.Contains(c.Id) == true) foreach (var token in FormulaReferences(formula).Distinct())
            {
                var definition = PayrollValueCatalogue.SystemValues.FirstOrDefault(d => d.Token == token);
                if (definition?.Legacy == true) issues.Add(new("Warning", c.Code, $"{token}: {definition.Meaning}", "Keep existing semantics or explicitly choose the clearer token after review."));
                if (definition is not null || EmployeeSkillFormula.IsToken(token) || namedInputs?.Values.ContainsKey(token)==true || locationOperands?.ContainsKey(token)==true) continue;
                var dependency = components.FirstOrDefault(d => d.Code.Equals(BaseComponentToken(token), StringComparison.OrdinalIgnoreCase) || d.Id == BaseComponentToken(token));
                if (dependency is null || !structure.Lines.Any(l => l.ComponentId == dependency.Id)) issues.Add(new("Error", c.Code, $"Required value {token} has no component in this template.", $"Add {dependency?.Code ?? BaseComponentToken(token)} to the template, or correct the formula."));
            }
        }
        return issues;
    }

    private static PayrollSimulationLine CreateSimulationTrace(PayrollComponent c, string formula, decimal raw, decimal monthly, decimal earned, decimal? rate, decimal payable, bool policy, bool overridden, Dictionary<string, decimal> values)
    {
        var source = policy ? "Effective-dated PF policy" : overridden ? "Employee / what-if amount override" : "Component / template default";
        var normalized = Regex.Replace(formula, @"SUM\s*\(\s*(FIXED\s+)?EARNINGS(_BEFORE_THIS)?\s*\)", m => m.Groups[1].Success ? "FIXED_EARNINGS_BEFORE_THIS" : "EARNINGS_BEFORE_THIS", RegexOptions.IgnoreCase);
        var refs = FormulaReferences(normalized).Distinct(StringComparer.OrdinalIgnoreCase).Where(values.ContainsKey).ToDictionary(t => t, t => values[t]);
        var substituted = Regex.Replace(normalized, @"\b[A-Z_][A-Z0-9_]*\b", m => values.TryGetValue(m.Value, out var v) ? v.ToString(CultureInfo.InvariantCulture) : m.Value, RegexOptions.IgnoreCase);
        if (rate.HasValue) substituted = $"{rate.Value.ToString(CultureInfo.InvariantCulture)} x {payable.ToString(CultureInfo.InvariantCulture)} payable days";
        else if (policy) substituted = $"PF on payable wages: {raw.ToString(CultureInfo.InvariantCulture)}";
        else if (overridden) substituted = $"Resolved amount {raw.ToString(CultureInfo.InvariantCulture)}; configured formula not used for this amount";
        if (NormalizeCalculationType(c.CalculationType) == "Residual / Balancing") substituted = $"Target {c.BaseComponent} less earlier earnings {values.GetValueOrDefault("EARNINGS_BEFORE_THIS")}";
        if (NormalizeCalculationType(c.CalculationType) == "Slab Based") substituted = $"Select range for earlier earned earnings {values.GetValueOrDefault("GROSS_EARNED")}";
        return new(c.Code, c.Name, c.Category, formula, substituted, raw, monthly, earned, c.ProRata, source, "Engine: amounts to 2 decimals, midpoint-to-even, minimum zero. Formula ROUND functions and dated policies retain their own rounding.", refs)
        { ComponentId=c.Id,CalculationType=NormalizeCalculationType(c.CalculationType),BaseComponent=c.BaseComponent,PayType=c.PayType,DailyRate=rate,AmountOverride=overridden,MonthlyTarget=values.GetValueOrDefault("MONTHLY_CTC") };
    }

    internal static PayrollAttendanceInputEvidence DescribeAttendanceInput(PayRunAttendance? attendance, PayrollSimulationRequest request)
    {
        var overridden = request.PayrollDays.HasValue || request.PresentDays.HasValue || request.PayableDays.HasValue;
        if (attendance is null) return new("Missing native attendance", request.PayPeriod, null, null, null, null, null,
            null, null, overridden, "", "No native attendance row was resolved. Any supplied days are temporary what-if inputs, not recorded attendance or leave entitlement.");
        var explanation = attendance.InputSource switch
        {
            "Reviewed source payable-only" => "Reviewed saved-source payable days and salary divisor were supplied. Actual present/worked days were not supplied and remain unknown; no zero, paid leave, weekly off or calendar-day entitlement is inferred. Only salary formulas independent of actual presence may calculate.",
            "Monthly snapshot" => "The regular engine selected the stored monthly working/present/payable totals. This does not establish who originally entered/imported them or infer CL. Daily weekly-off/holiday units were not loaded in this branch and remain unknown.",
            "Legacy daily attendance" => "The regular calendar-month daily aggregate was used. Each stored WO/H row contributes one payable day in this legacy branch; present units come from Present rows. This is not proof of approved leave entitlement.",
            "Dated daily attendance" => "The regular dated weekly-off resolver supplied this cycle's units. Policy validation errors must be resolved before relying on a payroll result.",
            "Monthly snapshot validated against dated attendance" => "Stored monthly totals were checked against the regular dated attendance resolver. A validation error blocks payroll; the observation does not rewrite monthly attendance.",
            _ => "Native day totals were resolved, but their input branch was not identified by this runtime. Refresh against the updated API; no source or CL allocation is guessed."
        };
        return new(attendance.InputSource, request.PayPeriod, attendance.WorkingDays, attendance.PresentDays, attendance.PayableDays,
            attendance.WeeklyOffPayableUnits, attendance.HolidayPayableUnits,
            attendance.PolicySnapshot?.PeriodStart.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            attendance.PolicySnapshot?.PeriodEnd.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), overridden,
            attendance.PolicyError, explanation);
    }

    public async Task<IReadOnlyList<object>> SimulationEmployeesAsync(int clientId, string? search, CancellationToken token)
    {
        await using var db = CreateConnection(); await db.OpenAsync(token);
        var rows = await db.QueryAsync(new CommandDefinition("SELECT Id,EmployeeCode,CONCAT(FirstName,' ',LastName) Name FROM employees WHERE ClientId=@ClientId AND IsActive=TRUE AND (@Search='' OR EmployeeCode LIKE @Pattern OR CONCAT(FirstName,' ',LastName) LIKE @Pattern) ORDER BY EmployeeCode LIMIT 50", new { ClientId = clientId, Search = search?.Trim() ?? "", Pattern = "%" + (search?.Trim() ?? "") + "%" }, cancellationToken: token));
        return rows.Select(r => (object)new { id = (int)r.Id, code = (string)r.EmployeeCode, name = (string)r.Name }).ToList();
    }

    public async Task<PayrollSimulationResult> SimulateEmployeeAsync(PayrollSimulationRequest request, CancellationToken token)
    {
        ValidateSimulationRequest(request);
        await using var db = CreateConnection(); await db.OpenAsync(token);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, token);
        var result=await SimulateEmployeeInTransactionAsync(db,tx,request,token,interactive:true);
        await tx.RollbackAsync(token);
        return result;
    }

    private sealed record EmployeeSimulationEvidence(object Employee, string SetupJson, object Attendance,
        IReadOnlyList<PayrollAdjustment> Adjustments, IReadOnlyList<object> TaxInputs, string DetailsJson,object PolicyInputs);

    internal async Task<HistoricalSalarySimulationResult> SimulateHistoricalSalaryInTransactionAsync(MySqlConnection db,
        MySqlTransaction tx, PayrollSimulationRequest request, HistoricalSalarySimulationAssignment? assignment, CancellationToken token = default,
        HistoricalSimulationContext? context=null)
    {
        if (request.Mode != "Employee" || request.PayrollDays.HasValue || request.PresentDays.HasValue || request.PayableDays.HasValue || request.PfPayableDaysBeforeChange.HasValue
            || request.AnnualCtc.HasValue || request.AmountOverrides.Count > 0 || tx.Connection != db)
            throw new InvalidOperationException("Historical salary proof uses saved Employee attendance/policies in one caller-owned transaction; temporary day or amount overrides are not accepted.");
        EmployeeSimulationEvidence? evidence = null;
        var result = await SimulateEmployeeInTransactionAsync(db, tx, request, token, value => evidence = value, historicalAssignment: assignment,historicalContext:context);
        var pt=assignment?.ProfessionalTax?.Evidence;
        var hash = evidence is null ? "" : Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(pt is null?JsonSerializer.Serialize(evidence):JsonSerializer.Serialize(new{Version=1,Evidence=evidence,ProfessionalTax=pt}))));
        return new(result, hash,pt);
    }

    // One calculation body for public read-only simulation and the held source
    // witness. The caller owns its transaction, locks and no-save boundary.
    private async Task<PayrollSimulationResult> SimulateEmployeeInTransactionAsync(MySqlConnection db, MySqlTransaction tx,
        PayrollSimulationRequest request, CancellationToken token, Action<EmployeeSimulationEvidence>? capture=null, FormulaWorkbookContext? workbook=null,
        HistoricalSalarySimulationAssignment? historicalAssignment=null,HistoricalSimulationContext? historicalContext=null,bool interactive=false)
    {
        ValidateSimulationRequest(request);
        var historicalData=historicalContext is null?null:UseHistoricalSimulationContext(db,tx,request,historicalAssignment,historicalContext);
        var shared=historicalData??workbook;
        var result = new PayrollSimulationResult { Mode = "Employee", ClientId=request.ClientId,EmployeeId=request.EmployeeId,PayPeriod=request.PayPeriod,
            Coverage = "Saved salary assignment, attendance, eligible approved regular-period adjustments, dated PF, professional tax and projected TDS. What-if inputs are temporary; no payrun or tax snapshot is saved. Already-applied adjustments are excluded." };
        var employee = shared is not null ? shared.Employees.GetValueOrDefault(request.EmployeeId!.Value) : await db.QuerySingleOrDefaultAsync<PayRunSourceEmployee>(new CommandDefinition("SELECT e.*, c.Name ClientName,COALESCE(w.State,'') WorkState FROM employees e JOIN clients c ON c.Id=e.ClientId LEFT JOIN worklocations w ON w.Id=e.WorkLocationId WHERE e.Id=@EmployeeId AND e.ClientId=@ClientId AND " + EmployeeEmploymentRules.EligibleInMonth("e", "@PayPeriod"), new { request.EmployeeId, request.ClientId, request.PayPeriod }, tx, cancellationToken: token));
        if (employee is null)
            throw new InvalidOperationException(await BeforeJoiningEmployeeErrorAsync(db, tx, request.ClientId, request.EmployeeId!.Value, request.PayPeriod)
                ?? "No active employee belongs to this client with the selected ID.");
        result.Employee = $"{employee.EmployeeCode} - {employee.FirstName} {employee.LastName}".Trim();
        if(shared is null) await LoadEmployeeTablesAsync(db, tx, [employee], request.PayPeriod, loadReviewedProfessionalTax: historicalAssignment is null, applyTemplatePolicy: historicalAssignment is null);
        employee.PfExcluded = EmployeePfCoverage.IsExcluded(employee.PersonalJson);
        if (employee.PfExcluded) employee.PfPolicyPeriod = null;
        employee.HardshipWhatIf = interactive;
        employee.HardshipSite = request.WorkLocationId;
        if(historicalData is not null&&historicalContext!.PreparationErrors.TryGetValue(employee.Id,out var preparationError))preparationError.Throw();
        if(historicalData is not null&&historicalContext!.DeferredPt.Contains(employee.Id))await LoadReviewedProfessionalTaxAsync(db,tx,[employee],request.PayPeriod);
        if (historicalAssignment is not null)
        {
            if (workbook is not null || historicalAssignment.ClientId != request.ClientId || historicalAssignment.EmployeeId != employee.Id
                || historicalAssignment.PayPeriod != request.PayPeriod || string.IsNullOrWhiteSpace(historicalAssignment.TemplateId)
                || historicalAssignment.AnnualSalaryTarget <= 0 || historicalAssignment.AnnualSalaryTarget > 1_000_000_000m
                || historicalAssignment.SalaryInputs.Any(input => input.Value < 0 || input.Value > 1_000_000_000m) || employee.LocationParts is not null)
                throw new InvalidOperationException("Historical salary proof needs an exact existing employee/period, bounded annual target and source inputs without location allocations.");
            employee.SalaryStructureId = historicalAssignment.TemplateId;
            employee.AnnualCtc = historicalAssignment.AnnualSalaryTarget;
            employee.SalaryComponents = historicalAssignment.SalaryInputs.ToDictionary(input => input.Key, input => input.Value, StringComparer.OrdinalIgnoreCase);
            employee.SalaryJson = JsonSerializer.Serialize(employee.SalaryComponents);
            employee.NamedInputs=historicalAssignment.NamedInputs;
            employee.ReportedPendingSeed=historicalAssignment.ReportedAttendanceSeed;
            if(historicalAssignment.ProfessionalTax is { } pt)
            {
                if(historicalData is null)pt.Evidence=await PrepareHistoricalConditionalPtAsync(db,tx,employee,await PayrollDataTableStore.GetSetupJsonAsync(db,tx,request.ClientId,request.PayPeriod),request.PayPeriod,pt);
                result.Coverage+=" Proposed-basis conditional historical PT what-if; it is not a saved Employee result.";
            }
            else if(historicalData is null)await LoadReviewedProfessionalTaxAsync(db, tx, [employee], request.PayPeriod);
        }
        ValidateTemplatePolicyLocations(employee);
        result.LocationAllocations=employee.LocationParts;
        if(employee.ManagedLocationContext is {} managedLocation)
        {
            result.LocationInputs=ManagedSimulationLocationStates(request.PayPeriod,managedLocation.SavedRows);
            if(result.LocationInputs.Count==0&&employee.WorkLocationId>0)result.LocationInputs=[new(employee.WorkLocationId,null,null)];
        }
        result.EmployeeCode = employee.EmployeeCode;
        result.EmployeeName = $"{employee.FirstName} {employee.LastName}".Trim();
        if (interactive)
            result.EmployeeMaster = new(employee.Department, employee.Designation, employee.Grade, employee.DateOfJoining);
        // IDs come from the same effective employee / reviewed parts used below
        // by the native calculator. Never display a current-Master substitute.
        var simulationLocations = employee.LocationParts is { Parts.Count: > 0 }
            ? employee.LocationParts.Parts.Select(part => (part.WorkLocationId, TemplateId: part.SalaryStructureId)).Distinct().ToArray()
            : employee.ManagedLocationContext is not null&&result.LocationInputs.Count>0
                ?result.LocationInputs.Select(part=>(part.WorkLocationId,TemplateId:employee.SalaryStructureId)).ToArray()
                : [(employee.WorkLocationId, TemplateId: employee.SalaryStructureId)];
        var locationNames = new Dictionary<int, string>();
        // Bulk/workbook contexts already carry their own location metadata. Keep
        // this UI-only name lookup out of their employee loop.
        if (shared is null)
        {
            var locationIds = simulationLocations.Select(item => item.WorkLocationId).Where(id => id > 0).Distinct().ToArray();
            if (locationIds.Length > 0)
                locationNames = (await db.QueryAsync<(int Id, string Name)>(new CommandDefinition(
                    "SELECT Id,Name FROM worklocations WHERE ClientId=@ClientId AND Id IN @Ids", new { request.ClientId, Ids = locationIds }, tx, cancellationToken: token)))
                    .ToDictionary(item => item.Id, item => item.Name);
        }
        SetSimulationLocations(result, simulationLocations.Select(item => new PayrollSimulationLocation(item.WorkLocationId,
            locationNames.GetValueOrDefault(item.WorkLocationId, ""), item.TemplateId)).ToList());
        if(employee.LocationParts is {ManagedRules:false} && (request.PayrollDays.HasValue||request.PresentDays.HasValue||request.PayableDays.HasValue||request.PfPayableDaysBeforeChange.HasValue||request.AnnualCtc.HasValue||request.AmountOverrides.Count>0))
        {
            result.Issues.Add(new("Error","Location allocation","Aggregate what-if overrides cannot redistribute reviewed location attendance/rate inputs.","Review the per-location assignment and allocation inputs, then simulate their saved native totals."));
            return result;
        }
        var json = shared?.SetupJson ?? await PayrollDataTableStore.GetSetupJsonAsync(db, tx, request.ClientId, request.PayPeriod); var setup = ReadPayrollSetup(json);
        var structure = setup.Structures.FirstOrDefault(s => s.Active && s.Id == employee.SalaryStructureId &&
            (s.ClientId.Split([';', ',', '|']).Any(v => v.Split(':')[0].Trim() == request.ClientId.ToString(CultureInfo.InvariantCulture))
             || employee.UsesExplicitTemplateInputs && IsSharedSalaryTemplate(s)));
        if (structure is null && employee.LocationParts is null) { result.Issues.Add(new("Error", "Salary assignment", "Employee has no explicit active salary template for this client.", "Assign the intended salary template in Employee Master. Simulation will not guess a template.")); return result; }
        if (historicalAssignment is not null && structure is not null)
        {
            var usesRate = structure.Lines.Any(line => setup.Components.FirstOrDefault(c => c.Id == line.ComponentId)
                is { } component && ReferencesWageRate(ComponentFormula(line, component)));
            if (usesRate || setup.Esic is { Enabled: true } && !string.IsNullOrWhiteSpace(employee.PayrollSkillCategory)
                && structure.Lines.Any(line => setup.Components.Any(c => c.Id == line.ComponentId && IsEsicContribution(c))))
            {
                var rules = await LocationSalaryRulesRepository.ReadAsync(db, tx, employee.ClientId);
                await LoadSalaryRateContextsAsync(db, tx, rules, [employee], request.PayPeriod, [], wageProjection: !usesRate);
            }
        }
        if (employee.ManagedLocationContext is null && employee.LocationParts is null && structure is not null
            && (request.LocationInputs is not null || request.WorkLocationId is > 0))
        {
            var rules = await LocationSalaryRulesRepository.ReadAsync(db, tx, employee.ClientId);
            var ids = structure.Lines.Select(line => line.ComponentId).ToArray();
            var locations = request.LocationInputs?.Select(row => row.WorkLocationId).ToArray() ?? [request.WorkLocationId!.Value];
            if (request.LocationInputs is not null || LocationSalaryRules.AutomaticComponentIds(rules, ids, locations, requireAllLocations: false, templateId: structure.Id).Count > 0
                || LocationSalaryRules.LegacyComponentIds(rules, structure.Id, ids, locations).Count > 0)
                employee.ManagedLocationContext = new() { Rules = rules, TemporaryRows = request.LocationInputs,
                    ReferenceLocationId = request.WorkLocationId ?? employee.WorkLocationId,
                    Locations = (await db.QueryAsync<WorkLocation>("SELECT Id,ClientId,Name,State,City,IsActive FROM worklocations WHERE ClientId=@ClientId AND IsActive=TRUE", new { employee.ClientId }, tx)).ToDictionary(location => location.Id) };
        }
        var allocationTemplateIds=employee.LocationParts?.Parts.Select(part=>part.SalaryStructureId).Distinct().ToArray();
        result.TemplateId = allocationTemplateIds is null ? structure!.Id : string.Join(";",allocationTemplateIds);
        result.PfCappingStatus = allocationTemplateIds is null
            ? ProfileCappingStatus(setup, employee.SalaryProfiles, structure!, employee.PersonalJson)
            : PfCappingStatus(setup.Components, setup.Structures.Where(s => allocationTemplateIds.Contains(s.Id)), employee.PersonalJson);
        if (!string.IsNullOrWhiteSpace(request.TemplateId) && (allocationTemplateIds is null ? request.TemplateId!=structure!.Id : !allocationTemplateIds.Contains(request.TemplateId))) { result.Issues.Add(new("Error", "Salary assignment", "This employee is assigned to a different salary template for this period.", "Select an employee assigned to this template, or simulate their assigned template.")); return result; }
        if(employee.LocationParts is null)ValidateOverrides(structure!, request.AmountOverrides);
        var attendance = shared is not null ? shared.Attendance.GetValueOrDefault(employee.Id) : (await GetPayRunAttendanceAsync(db, tx, request.ClientId, request.PayPeriod, employee.Id,
            includeApprovalState: false, usePolicyDivisor: interactive && !request.PayrollDays.HasValue, includeOvertime: historicalAssignment is null)).FirstOrDefault(a => a.EmployeeId == employee.Id);
        if(historicalAssignment?.ReportedAttendanceSeed is { } reportedSeed)
        {
            if(shared is not null&&(historicalData is null||historicalContext!.Mode!="Proposed"||attendance is not null)
                || reportedSeed.ClientId!=request.ClientId || reportedSeed.EmployeeId!=employee.Id
                || reportedSeed.PayPeriod!=request.PayPeriod || reportedSeed.TemplateId!=employee.SalaryStructureId
                || reportedSeed.PendingNativeInput.ProofKind!=ExcelPayrollSetupRepository.HistoricalPayableSeedPendingKind)
                throw new InvalidOperationException("A proposed closed-source attendance seed requires its exact isolated hypothetical Employee assignment.");
            attendance=new PayRunAttendance { EmployeeId=employee.Id,WorkingDays=reportedSeed.BoundInputs.PayrollDivisor,PresentDays=null,
                PayableDays=reportedSeed.BoundInputs.PayableDays,InputSource="Proposed closed-source payable seed (not saved)",SourceType="ProposedClosedReportedSourceSeed" };
            result.Coverage+=" Proposed reviewed payable-only monthly seed; this preview does not claim a saved monthly attendance row or receipt.";
        }
        result.AttendanceEvidence = DescribeAttendanceInput(attendance, request);
        if(employee.NamedInputs?.ReportedPeriodProof?.NativeAttendance is { } reportedNative && result.AttendanceEvidence is { } reportedDescription)
            result.AttendanceEvidence=reportedDescription with { CycleStart=reportedNative.CycleStart,CycleEnd=reportedNative.CycleEnd };
        // Workbook and historical proof callers retain their exact native payroll inputs.
        var (period, divisorSource, cycleDays) = interactive ? await ResolveInteractiveEmployeeDivisorAsync(db, tx, request, employee.Id, attendance)
            : (request.PayrollDays ?? (attendance?.WorkingDays > 0 ? (int?)Math.Ceiling(attendance.WorkingDays) : null), request.PayrollDays.HasValue ? "What-if" : "Attendance / policy", attendance?.ActualCycleDays);
        result.AttendanceCycleDays = cycleDays;
        result.AllowPayableAbovePayrollDays = request.AllowPayableAbovePayrollDays || attendance?.AllowPayableAbovePayrollDays == true;
        employee.AllowPayableAbovePayrollDays = result.AllowPayableAbovePayrollDays;
        var present = request.PresentDays ?? attendance?.PresentDays; var payable = request.PayableDays ?? attendance?.PayableDays;
        result.Inputs = [new("PAYROLL_DAYS", period, divisorSource, "Days"), new("PRESENT_DAYS", present, request.PresentDays.HasValue ? "What-if" : present.HasValue ? "Attendance result" : "Actual presence not supplied", "Days"), new("PAYABLE_DAYS", payable, request.PayableDays.HasValue ? "What-if" : "Attendance result", "Days"), new("ANNUAL_CTC", request.AnnualCtc ?? employee.AnnualCtc, request.AnnualCtc.HasValue ? "What-if" : "Effective employee salary (engine may fall back to salary/template target)", "Amount")];
        if (!CheckDays(result, period, present, payable,attendance?.PayableOnlyEvidence is not null||historicalAssignment?.ReportedAttendanceSeed is not null,
            result.AllowPayableAbovePayrollDays || attendance?.PayableOnlyEvidence?.ReviewedExtraDutyUnits == true, cycleDays)) return result;
        // Workbook context already validated this exact roster/attendance in the same read-only transaction.
        var employmentError = workbook is null ? await EmployeeAttendanceEligibility.ValidateMonthlyWithOptionalPresenceAsync(db, tx, request.ClientId, request.PayPeriod,
            [(employee.Id, present, payable!.Value)], lockEmployees: false, allowBeforeJoiningDate: request.AllowBeforeJoiningDate) : null;
        if (employmentError is not null) { result.Issues.Add(new("Error", "Employment dates", employmentError, "Use attendance within the last working / rehire dates.")); return result; }
        if (!string.IsNullOrWhiteSpace(attendance?.PolicyError)) { result.Issues.Add(new("Error", "Attendance policy", attendance.PolicyError, "Resolve attendance policy errors before relying on payroll.")); return result; }
        if (attendance is null) result.Issues.Add(new("Warning", "Attendance", "Using hypothetical days: no attendance record exists for this period.", "Record attendance before running actual payroll."));
        employee.SimulationAnnualCtc = request.AnnualCtc;
        if (employee.SalaryProfiles is not null && (request.AnnualCtc.HasValue || request.AmountOverrides.Count > 0))
            employee.SalaryProfiles = OverrideProfileInputs(employee.SalaryProfiles, request, setup);
        foreach (var item in request.AmountOverrides)
        {
            if (employee.UsesExplicitTemplateInputs && setup.Components.FirstOrDefault(c => c.Id == item.Key) is { } component)
                employee.SalaryComponents.Remove(component.Code);
            employee.SalaryComponents[item.Key] = item.Value;
        }
        if (employee.ManagedLocationContext is not null)
            result.ComponentInputs = ManagedMainInputs(setup.Components, structure!, employee.SalaryComponents.Count > 0 ? employee.SalaryComponents : ParseSalaryComponentMap(employee.SalaryJson),
                employee.PfExcluded, setup.Esic is { Enabled: true });
        if(employee.ManagedLocationContext is {} managed)
        {
            employee.ManagedLocationMonth = request.PayPeriod;
            employee.ManagedLocationContext=new() {Rules=managed.Rules,Locations=managed.Locations,SavedRows=managed.SavedRows,
                TemporaryRows=managed.SplitByDays && !request.MonthlySplitPreview ? managed.TemporaryRows : request.LocationInputs,
                SplitByDays=managed.SplitByDays || request.MonthlySplitPreview,
                ReferenceLocationId=managed.SplitByDays || request.MonthlySplitPreview ? null : request.WorkLocationId??managed.ReferenceLocationId};
            try { employee.LocationParts=BuildManagedLocationParts(employee,setup,period!.Value,present,payable!.Value); }
            catch(InvalidOperationException error){result.Issues.Add(new("Error","Location attendance / rules",error.Message,"Review location rules or enter explicit temporary location days."));return result;}
            result.LocationAllocations=employee.LocationParts;
            result.LocationInputs=employee.LocationParts.Parts.Select(p=>new PayrollSimulationLocationState(p.WorkLocationId,p.PresentDays,p.PayableDays)).ToList();
            result.LocationComponentIds=LocationSalaryRules.LegacyComponentIds(managed.Rules, employee.SalaryStructureId, structure!.Lines.Select(line=>line.ComponentId).ToArray(),employee.LocationParts.Parts.Select(part=>part.WorkLocationId).ToArray()).ToList();
            SetSimulationLocations(result,employee.LocationParts.Parts.Select(p=>new PayrollSimulationLocation(p.WorkLocationId,managed.Locations[p.WorkLocationId].Name,p.SalaryStructureId)).ToList());
        }
        if(employee.LocationParts is null)result.Issues.AddRange(InspectTemplate(setup.Components, structure!, employee.SalaryComponents,employee.NamedInputs, excludePf: employee.PfExcluded,
            excludedStatutoryIds: ExcludedStatutoryIds(setup.Components, employee.PersonalJson), statutoryBonusId: setup.StatutoryBonusId, managedEsic: setup.Esic is { Enabled: true }));
        else foreach(var part in employee.LocationParts.Parts)
        {
            var effectiveSetup=employee.LocationParts.ManagedRules?ManagedFormulaSetup(setup,part.SalaryStructureId,part.LocationFormulas,employee.PfExcluded):setup;
            var assigned=effectiveSetup.Structures.SingleOrDefault(item=>item.Id==part.SalaryStructureId&&item.Active);
            if(assigned is null)result.Issues.Add(new("Error","Location assignment","A reviewed location salary template is missing or inactive.","Review the saved Settings template before simulation."));
            else result.Issues.AddRange(InspectTemplate(effectiveSetup.Components,assigned,part.SalaryInputs,part.NamedInputs,part.LocationOperands,part.LocationFormulas.Keys.ToHashSet(StringComparer.Ordinal), excludePf: employee.PfExcluded,
                excludedStatutoryIds: ExcludedStatutoryIds(effectiveSetup.Components, employee.PersonalJson), statutoryBonusId: effectiveSetup.StatutoryBonusId, managedEsic: effectiveSetup.Esic is { Enabled: true }));
        }
        if (!result.Complete) return result;
        try
        {
            employee.PayableOnlyAttendance = attendance?.PayableOnlyEvidence;
            var previewAttendance = interactive ? new PfSimulationAttendance(period!.Value, payable!.Value,
                HasTemporaryPfAttendance(request), attendance?.SourceType is "Monthly" or "MonthlySplit" or SalaryDivisorRules.OverrideSource) : null;
            if (shared is null || historicalData is not null && historicalContext!.DeferredPf.Contains(employee.Id))
                await LoadStatutoryPolicyPeriodsAsync(db, tx, [employee], request.PayPeriod, json, usePolicyCycle: interactive, previewAttendance: previewAttendance);
            if (interactive)
                employee.PfPolicyPeriod = ApplyPfPreviewAttendance(result, employee.PfPolicyPeriod, period!.Value, payable!.Value, request.PfPayableDaysBeforeChange);
            employee.AttendancePolicySnapshot = attendance?.PolicySnapshot;
            employee.Overtime = historicalAssignment is null ? attendance?.Overtime : null;
            if (employee.Overtime is not null) result.Inputs.AddRange(OvertimeSimulationInputs(employee.Overtime));
            employee.PayableOnlyAttendance = attendance?.PayableOnlyEvidence;
            var adjustments = shared is not null ? shared.Adjustments.Where(row=>row.EmployeeId==employee.Id).ToList() : await GetApplicableAdjustmentsAsync(db, tx, request.ClientId, request.PayPeriod, "Regular", [], employee.Id);
            var row = BuildEmployee(0, employee, json, request.PayPeriod, period!.Value, present, payable!.Value, adjustments, 0, 0, -1, false);
            var taxInputs=new List<object>();
            var tds = await CalculateMonthlyTdsAsync(db, tx, employee, row, request.PayPeriod, persistSnapshot: false,
                recordInputs:capture is null ? null : taxInputs.Add,availability:request.TaxPaymentDate.HasValue ? null : shared?.TaxAvailability,setupJson:json,paymentDate:request.TaxPaymentDate);
            if (tds.Calculated) row = BuildEmployee(0, employee, json, request.PayPeriod, period.Value, present, payable.Value, adjustments, 0, 0, tds.Amount, false, tds.ComponentCode);
            row = WithSourceTdsEvidence(row, tds);
            result.Inputs.Add(BirthdayInput(BirthdayEligibility(employee.PayrollDateOfBirth, request.PayPeriod, employee.PersonalJson)));
            CalculateConfiguredSalary(employee, setup, request.PayPeriod, period.Value, present, payable.Value, result.Lines, new GrossBasis(row.GrossPay + row.OneTimeEarnings));
            result.MonthlySplit = employee.MonthlySplit;
            if (result.Lines.Count == 0 && (structure?.Lines.Count > 0 || employee.LocationParts is not null)) throw new InvalidOperationException("Employee salary target is missing. The legacy salary fallback cannot simulate the assigned template. Supply an annual target or correct the salary assignment.");
            using var details = JsonDocument.Parse(row.DetailsJson);
            var final = new List<PayrollSimulationLine>();
            foreach (var line in details.RootElement.EnumerateArray().Where(l => Text(l, "Category") != "Summary"))
            {
                var code = Text(line, "Id"); var amount = NumberFrom(Text(line, "amount")); var monthly = NumberFrom(Text(line, "monthlyAmount"));
                var trace = result.Lines.FirstOrDefault(l => l.Code == code);
                var adjustment = adjustments.Any(a => a.ComponentCode == code || string.IsNullOrWhiteSpace(a.ComponentCode) && $"ADJ_{a.ComponentId}" == code) && !line.TryGetProperty("ComponentRole", out _);
                var projectedTax = tds.Calculated && code.Equals(tds.ComponentCode, StringComparison.OrdinalIgnoreCase);
                if (trace is not null && !adjustment && !projectedTax) final.Add(trace with { Monthly = monthly, Earned = amount });
                else final.Add(new(code, Text(line, "Name"), Text(line, "Category"), "", amount.ToString(CultureInfo.InvariantCulture), amount, monthly, amount, false, projectedTax ? tds.ReviewedSource is null ? "Projected TDS (published tax rules and prior approved payroll)" : "Reviewed source-period TDS (annual tax projection retained separately)" : adjustment ? "Approved period adjustment" : "Personal deduction / configured professional-tax policy", "Resolved by the same payroll calculation path", []));
            }
            result.Lines = final; result.Gross = row.GrossPay + row.OneTimeEarnings; result.Deductions = row.StatutoryDeductions + row.OneTimeDeductions; result.Net = row.NetPay; result.Benefits = final.Where(l => l.Category == "Benefit").Sum(l => l.Earned);
            if(attendance is not null)capture?.Invoke(new(employee,json,attendance,adjustments,taxInputs,row.DetailsJson,
                employee.NamedInputs is null?(object)new{employee.PfPolicyPeriod,employee.AttendancePolicySnapshot,employee.PayableOnlyAttendance}
                    :new{Version=1,employee.PfPolicyPeriod,employee.AttendancePolicySnapshot,employee.PayableOnlyAttendance,employee.NamedInputs}));
        }
        catch (Exception e) when (e is InvalidOperationException or FormatException or OverflowException) { result.Lines.Clear(); result.Issues.Add(new("Error", "Calculation", e.Message, "Correct the indicated salary, attendance or policy input, then simulate again.")); }
        AddHardshipPreviewIssue(result);
        return result;
    }

    internal static void SetSimulationLocations(PayrollSimulationResult result, IReadOnlyList<PayrollSimulationLocation> locations)
    {
        result.Locations = locations.Distinct().ToList();
        var ids = locations.Select(location => location.WorkLocationId).Distinct().ToArray();
        result.WorkLocationId = ids.Length == 1 ? ids[0] : 0;
        result.WorkLocationName = ids.Length == 1 ? locations.Select(location => location.WorkLocationName).FirstOrDefault(name => !string.IsNullOrWhiteSpace(name)) ?? "" : "";
    }
}
