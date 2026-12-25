using System.Text.Json;
using Dapper;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using Payroll.API.Tests.Fixtures;

namespace Payroll.API.Tests.Services;

[Collection("ReviewedPayroll")]
public sealed class PayRunEmployeeRecalculationDatabaseTests : IAsyncLifetime
{
    private const int Client = 97972, One = 9797201, Two = 9797202, Template = 9797200;
    private readonly ReviewedPayrollFixture? fixture = Environment.GetEnvironmentVariable("FREVO_REVIEWED_PAYROLL_TEST_DB") is { } c ? new(c) : null;
    private ReviewedPayrollFixture F => fixture ?? throw new InvalidOperationException("Owned loopback fixture required.");
    private bool seeded;
    private sealed class IsolatedFactAttribute : FactAttribute { public IsolatedFactAttribute() { if (Environment.GetEnvironmentVariable("FREVO_REVIEWED_PAYROLL_TEST_DB") is null) Skip = "Explicit owned sentinel fixture required."; } }

    public async Task InitializeAsync()
    {
        if (fixture is null) return;
        await using var db = await F.OpenAsync();
        Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM employeepersonaldetails WHERE EmployeeId=9797202"));
        Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT (SELECT COUNT(*) FROM clients WHERE Id=97972)+(SELECT COUNT(*) FROM employees WHERE ClientId=97972)+(SELECT COUNT(*) FROM salarycomponents WHERE Id IN(9797201,9797203,979720004000))+(SELECT COUNT(*) FROM salarystructures WHERE Id=9797200)+(SELECT COUNT(*) FROM payruns WHERE ClientId=97972)"));
        if (await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='workflowinstances'") > 0)
            Assert.Equal(0, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM workflowinstances WHERE WorkflowId=97972"));
        F.Config["Payroll:PayableOnlyAttendanceEnabled"] = "true";
        seeded = true;
        var evidence = SourcePayableAttendance.Encode(new(1, Client, One, "2026-10", new string('a', 32), "synthetic-recalculation-one", new string('b', 32), new string('c', 64), 30, 20));
        await db.ExecuteAsync(@"INSERT INTO clients(Id,Code,Name,IsActive) VALUES(97972,'RECALC-ONLY','Synthetic single employee correction',TRUE);
INSERT INTO worklocations(Id,ClientId,Name,City,State) VALUES(97972,97972,'Synthetic office','Synthetic city','Synthetic state');
INSERT INTO employees(Id,ClientId,EmployeeCode,FirstName,LastName,DateOfJoining,AnnualCtc,SalaryStructureId,SalaryJson,PersonalJson,PaymentJson,WorkLocationId,PortalAccess,IsActive) VALUES
(9797201,97972,'RECALC-ONE','Synthetic','One','2026-01-01',240000,'9797200',JSON_OBJECT('9797201',10000),JSON_OBJECT(),JSON_OBJECT(),97972,FALSE,TRUE),
(9797202,97972,'RECALC-TWO','Synthetic','Two','2026-01-01',240000,'9797200',JSON_OBJECT('9797201',20000),JSON_OBJECT(),JSON_OBJECT(),97972,FALSE,TRUE);
INSERT INTO employeesalarycomponents(EmployeeId,ComponentId,Amount) VALUES(9797201,'9797201',10000),(9797202,'9797201',20000);
INSERT INTO salarycomponents(Id,Code,Name,Category,ComponentRole,StatutoryType,CalculationType,ValueText,Formula,BaseComponent,ProRata,Taxable,Priority,PayType,Active)
VALUES(9797201,'RECALC_BASIC','Basic','Earning','Other Earning','None','Manual / Variable','0','','',TRUE,TRUE,1,'Monthly',TRUE),
(9797203,'RECALC_EXTRA','Extra pay','Earning','Other Earning','None','Manual / Variable','0','','',FALSE,TRUE,2,'Monthly',TRUE),
(979720004000,'RECALC_RECOVERY','Recovery','Deduction','Recovery','None','Manual / Variable','0','','',FALSE,FALSE,3,'Monthly',TRUE);
INSERT INTO salarystructures(Id,ClientId,ClientRef,Name,AnnualCtc,Active) VALUES(9797200,97972,'97972','Synthetic correction template',240000,TRUE);
INSERT INTO salarystructurelines(StructureId,ComponentId,ValueText,CalculationType,Formula,BaseComponent,ProRataOverride,RoundingMode,SortOrder) VALUES(9797200,9797201,'0','Manual / Variable','','','true','',1);
INSERT INTO attendance_groups(id,client_id,name,policy_batch_id,attendance_mode,work_location_id,work_week,attendance_cycle_start_day,attendance_cycle_end_day,payroll_report_generation_day,is_active)
VALUES(97972,97972,'Synthetic Monthly','synthetic-recalc-97972','Monthly',0,'Sunday off',1,31,28,TRUE);
INSERT INTO attendance_group_employees(attendance_group_id,employee_id) VALUES(97972,9797201),(97972,9797202);
INSERT INTO tax_client_settings(client_id,financial_year,enabled,project_monthly_tds,active) VALUES(97972,'2026-27',FALSE,FALSE,TRUE);
INSERT INTO employee_monthly_attendance(client_id,employee_id,attendance_month,working_days,present_days,payable_days,lop_days,source_type,remarks) VALUES
(97972,9797201,'2026-10',30,NULL,20,10,'ExcelPayableOnly',@Evidence),(97972,9797202,'2026-10',30,30,30,0,'Monthly','Independent synthetic attendance');", new { Evidence = evidence });
    }

    public async Task DisposeAsync()
    {
        if (!seeded) return;
        await using var db = await F.OpenAsync();
        if (await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='workflowinstances'") > 0)
            await db.ExecuteAsync("DELETE FROM workflowinstances WHERE WorkflowId=97972 AND ResourceType='PayRun'");
        await db.ExecuteAsync(@"DROP TRIGGER IF EXISTS codex_recalc_97972_fail;
DELETE l FROM payrunemployeelines l JOIN payruns r ON r.Id=l.PayRunId WHERE r.ClientId=97972;
DELETE l FROM payroll_calculation_traces l JOIN payruns r ON r.Id=l.PayRunId WHERE r.ClientId=97972;
DELETE l FROM payroll_reconciliation_results l JOIN payruns r ON r.Id=l.PayRunId WHERE r.ClientId=97972;
DELETE l FROM payroll_validation_issues l JOIN payruns r ON r.Id=l.PayRunId WHERE r.ClientId=97972;
DELETE l FROM payrun_step_logs l JOIN payruns r ON r.Id=l.PayRunId WHERE r.ClientId=97972;
DELETE FROM tax_computation_snapshots WHERE client_id=97972; DELETE FROM payrunemployees WHERE ClientId=97972; DELETE FROM payruns WHERE ClientId=97972;
DELETE FROM payrolladjustments WHERE ClientId=97972; DELETE FROM dropdownmasters WHERE ClientId=97972; DELETE FROM tax_client_settings WHERE client_id=97972;
DELETE FROM modulesettings WHERE client_id=97972;
DELETE FROM attendance_group_employees WHERE employee_id IN(9797201,9797202);DELETE FROM attendance_groups WHERE client_id=97972;
DELETE FROM attendance_shifts WHERE client_id=97972 AND shift_code='SYN-OT-8';
DELETE FROM employee_monthly_attendance WHERE client_id=97972; DELETE FROM employeesalarycomponents WHERE EmployeeId IN(9797201,9797202);
DELETE FROM employeepersonaldetails WHERE EmployeeId=9797202;
DELETE FROM employees WHERE ClientId=97972; DELETE FROM worklocations WHERE ClientId=97972; DELETE FROM clients WHERE Id=97972;
DELETE FROM salarystructurelines WHERE StructureId=9797200; DELETE FROM salarystructures WHERE Id=9797200; DELETE FROM salarycomponents WHERE Id IN(9797201,9797203,979720004000);");
    }

    [IsolatedFact]
    public async Task MonthlyOvertimeIsSavedAndUsedByPreviewRegularRunAndCorrectPay()
    {
        const string month = "2026-10";
        var attendance = new LeaveAttendanceRepository(F.Config);
        await using var db = await F.OpenAsync();
        await db.ExecuteAsync("""
UPDATE salarycomponents SET CalculationType='Formula',Formula='OT_HOURS * SHIFT_HOURS * 10' WHERE Id=9797203;
INSERT INTO salarystructurelines(StructureId,ComponentId,ValueText,CalculationType,Formula,ProRataOverride,RoundingMode,SortOrder)
VALUES(9797200,9797203,'0','Formula','OT_HOURS * SHIFT_HOURS * 10','true','',2);
INSERT INTO attendance_shifts(client_id,shift_code,shift_name,shift_type,start_time,end_time,effective_from)
VALUES(97972,'SYN-OT-8','Synthetic 8-hour shift','Fixed','08:00:00','16:00:00','2026-01-01');
UPDATE attendance_groups SET shift_id=LAST_INSERT_ID() WHERE id=97972;
""");
        await attendance.SaveMonthlyOvertimeAsync(new(Client, month, true, null, null, null));
        var saved = await attendance.SaveMonthlyOvertimeAsync(new(Client, month, null, Two, 2.5m, 0));
        Assert.Equal(2.5m, saved.Hours[Two]);
        var attendanceRow = Assert.Single(await attendance.GetMonthlyAttendanceAsync(Client, month, includePresentCalculation: true, includePolicyTiming: true), row => row.EmployeeId == Two);
        Assert.True(attendanceRow.OvertimeEnabled);
        Assert.Equal(2.5m, attendanceRow.ApprovedOvertimeHours);
        Assert.Equal(8, attendanceRow.OvertimeShiftHours);
        await Assert.ThrowsAsync<InvalidOperationException>(() => attendance.SaveMonthlyOvertimeAsync(new(Client, month, null, Two, 3, 0)));
        var request = new PayrollSimulationRequest { Mode = "Employee", ClientId = Client, EmployeeId = Two, PayPeriod = month };
        var simulation = await F.Runs.SimulateEmployeeAsync(request, default);
        Assert.True(simulation.Complete, string.Join(" | ", simulation.Issues.Select(issue => issue.Message)));
        var shift = Assert.Single(simulation.Inputs, input => input.Name == "SHIFT_HOURS");
        Assert.Equal(8, shift.Value);
        const decimal expected = 200;
        Assert.Equal(expected, Assert.Single(simulation.Lines, line => line.Code == "RECALC_EXTRA").Earned);
        var basic = new PayrollReviewComponent("9797201", "RECALC_BASIC", "Earning", "Other Earning", "None", "Manual / Variable", "0", "", "", true, true, true, 1, "Monthly");
        var ot = basic with { Id = "9797203", Code = "RECALC_EXTRA", CalculationType = "Formula", Formula = "OT_HOURS * SHIFT_HOURS * 10", Priority = 2 };
        var snapshot = new PayrollReviewSnapshot("Template", Client, "", 240000, [basic, ot], [new(basic.Id), new(ot.Id)]);
        var basicPay = await F.Runs.SimulateInteractiveTemplateAsync(new() { Mode = "Template", ClientId = Client, TemplateId = Template.ToString(),
            PayPeriod = month, AnnualCtc = 240000, PayrollDays = 31, PayableDays = 30, Snapshot = snapshot,
            AmountOverrides = new() { [basic.Id] = 20000 } }, default, basicPayEmployeeId: Two, basicPayPreview: true);
        Assert.True(basicPay.Complete, string.Join(" | ", basicPay.Issues.Select(issue => issue.Message)));
        Assert.Equal(expected, Assert.Single(basicPay.Lines, line => line.Code == "RECALC_EXTRA").Earned);
        await attendance.SaveMonthlyOvertimeAsync(new(Client, month, false, null, null, null));
        var disabled = await F.Runs.SimulateEmployeeAsync(request, default);
        Assert.Equal(0, Assert.Single(disabled.Lines, line => line.Code == "RECALC_EXTRA").Earned);
        await attendance.SaveMonthlyOvertimeAsync(new(Client, month, true, null, null, null));
        var run = await F.Runs.QueueAsync(new() { ClientId = Client, PayPeriod = month, PayDate = new(2026, 11, 1),
            TotalWorkingDays = 31, AttendanceGroupId = Client, IncludedEmployeeIds = [Two] }, "Synthetic overtime test", processLocally: true);
        Assert.True(run?.Status == "Draft", run?.ProcessingError);
        Assert.Equal(simulation.Net, Assert.Single(run!.Employees).NetPay);
        var preview = await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, Two);
        Assert.True(preview!.CanApply, string.Join(" | ", preview.Blockers));
        Assert.Equal(simulation.Net, preview.After!.Net);
        await Assert.ThrowsAsync<InvalidOperationException>(() => attendance.SaveMonthlyOvertimeAsync(new(Client, month, null, Two, null, 2.5m)));
    }

    [IsolatedFact]
    public async Task BirthdayEligibilityFollowsPayrollMonthAcrossPreviewsRevisionAndDraft()
    {
        const string month = "2026-10", formula = "IF(BIRTHDAY_MONTH_ELIGIBLE, 500, 0)";
        await using var db = await F.OpenAsync();
        await db.ExecuteAsync("""
UPDATE employees SET Gender='Female' WHERE Id=9797202;
INSERT INTO employeepersonaldetails(EmployeeId,DateOfBirth) VALUES(9797202,'1991-10-31');
INSERT INTO worklocations(Id,ClientId,Name,City,State) VALUES(9797202,97972,'Second office','Synthetic city','Synthetic state');
UPDATE employee_monthly_attendance SET working_days=31,present_days=31,payable_days=31,lop_days=0,source_type='Monthly',remarks='' WHERE client_id=97972;
INSERT INTO employee_monthly_attendance(client_id,employee_id,attendance_month,working_days,present_days,payable_days,lop_days,source_type)
VALUES(97972,9797202,'2026-11',30,30,30,0,'Monthly');
UPDATE salarycomponents SET CalculationType='Formula',Formula=@formula WHERE Id=9797203;
INSERT INTO salarystructurelines(StructureId,ComponentId,ValueText,CalculationType,Formula,ProRataOverride,RoundingMode,SortOrder)
VALUES(9797200,9797203,'0','Formula',@formula,'false','',2);
""", new { formula });

        static void Check(PayrollSimulationResult result, decimal eligible)
        {
            Assert.True(result.Complete, string.Join(" | ", result.Issues.Select(issue => issue.Message)));
            Assert.Equal(eligible, Assert.Single(result.Inputs, input => input.Name == "BIRTHDAY_MONTH_ELIGIBLE").Value);
            Assert.Equal(500m * eligible, Assert.Single(result.Lines, line => line.Code == "RECALC_EXTRA").Earned);
        }
        var employee = new PayrollSimulationRequest { Mode = "Employee", ClientId = Client, EmployeeId = Two, PayPeriod = month };
        var preview = await F.Runs.SimulateEmployeeAsync(employee, default);
        Check(preview, 1);
        employee.PresentDays = employee.PayableDays = 15;
        Check(await F.Runs.SimulateEmployeeAsync(employee, default), 1);
        employee.PresentDays = employee.PayableDays = null;
        employee.PayPeriod = "2026-11";
        Check(await F.Runs.SimulateEmployeeAsync(employee, default), 0);
        var workbook = await F.Runs.FormulaWorkbookAsync(new(Client, month, [One, Two])
            { AttendancePolicyBatchId = "synthetic-recalc-97972", AttendanceGroupIds = [Client] }, default);
        Check(workbook.Single(row => row.EmployeeId == One).Calculation, 0);
        var excel = workbook.Single(row => row.EmployeeId == Two).Calculation;
        Check(excel, 1);
        Assert.Equal(preview.Net, excel.Net);

        var basic = new PayrollReviewComponent("9797201", "RECALC_BASIC", "Earning", "Other Earning", "None", "Manual / Variable", "0", "", "", true, true, true, 1, "Monthly");
        var allowance = basic with { Id = "9797203", Code = "RECALC_EXTRA", CalculationType = "Formula", Formula = formula, ProRata = false, Priority = 2 };
        var snapshot = new PayrollReviewSnapshot("Template", Client, "", 240000, [basic, allowance], [new(basic.Id), new(allowance.Id)]);
        var whatIf = await F.Runs.SimulateEmployeeTemplateAsync(new() { Mode = "EmployeeTemplate", ClientId = Client, EmployeeId = Two,
            TemplateId = Template.ToString(), PayPeriod = month, Snapshot = snapshot }, default);
        Check(whatIf, 1);
        Assert.Equal(preview.Net, whatIf.Net);
        var request = new PayrollSimulationRequest { Mode = "Template", ClientId = Client, TemplateId = Template.ToString(),
            PayPeriod = month, AnnualCtc = 240000, PayrollDays = 31, PayableDays = 31, AmountOverrides = new() { [basic.Id] = 20000 },
            Snapshot = snapshot };
        var basicPay = await F.Runs.SimulateInteractiveTemplateAsync(request, default, basicPayEmployeeId: Two, basicPayPreview: true);
        Check(basicPay, 1);
        Assert.Equal(preview.Net, basicPay.Net);
        request.WorkLocationId = Client;
        request.LocationInputs = [new(Client, 15, 15), new(Two, 16, 16)];
        var split = await F.Runs.SimulateTemplateWithLocationsAsync(request, default, basicPayEmployeeId: Two, basicPayPreview: true);
        Check(split, 1);
        Assert.Equal(preview.Net, split.Net);
        await using (var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, isReadOnly: true))
        {
            var current = new SalaryTemplateCreateRequest { Lines = [new() { ComponentId = basic.Id, CalculationType = basic.CalculationType }] };
            var proposed = new SalaryTemplateCreateRequest { Lines = [.. current.Lines, new() { ComponentId = allowance.Id, CalculationType = "Formula", Formula = formula }] };
            var impact = await PayRunRepository.CalculateSalaryTemplateCtcImpactAsync(db, tx, Client, Template, month, current, proposed);
            Assert.Equal(2, impact.Count);
            Assert.All(impact, row => Assert.Equal(row.EmployeeId == Two ? 500m : 0m, row.NewNet - row.OldNet));
        }

        var run = (await F.Runs.QueueAsync(new() { ClientId = Client, PayPeriod = month, PayDate = new(2026, 11, 1),
            TotalWorkingDays = 31, AttendanceGroupId = Client, IncludedEmployeeIds = [One, Two] }, "Synthetic birthday", processLocally: true))!;
        Assert.True(run.Status == "Draft", run.ProcessingError);
        Assert.Equal(20500m, preview.Net);
        Assert.Equal(preview.Net, run.Employees.Single(row => row.EmployeeId == Two).NetPay);
        Assert.Equal(10000m, run.Employees.Single(row => row.EmployeeId == One).NetPay);
        var warning = Assert.Single((await F.Runs.GetDiagnosticsAsync(run.Id))!.ValidationIssues, row => row.IssueType == "MissingPersonalData");
        Assert.Equal(One, warning.EmployeeId);
        Assert.Equal("Warning", warning.Severity);
        Assert.False(warning.IsBlocking);
        Assert.Contains("Gender and date of birth", warning.Message);
        var correction = (await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, Two))!;
        Assert.True(correction.CanApply, string.Join(" | ", correction.Blockers));
        Assert.Equal(preview.Net, correction.After!.Net);
    }

    [IsolatedFact]
    public async Task LocalRegularRunRetriesOnlyTheOriginalFailedSelection()
    {
        await using var db = await F.OpenAsync();
        await db.ExecuteAsync("""
DELETE FROM attendance_group_employees WHERE employee_id IN(9797201,9797202);
UPDATE salarystructurelines SET CalculationType='Formula', Formula='UNKNOWN_SHIFT_HOURS' WHERE StructureId=9797200;
""");
        var request = new CreatePayRunRequest { ClientId = Client, PayPeriod = "2026-10", PayDate = new(2026, 11, 1),
            TotalWorkingDays = 30, AttendancePolicyBatchId = DefaultPayrollAttendanceScope.Key(Client), IncludedEmployeeIds = [Two] };
        var failed = (await F.Runs.QueueAsync(request, "Local API", processLocally: true))!;
        Assert.Equal("Failed", failed.Status);
        Assert.Contains("UNKNOWN_SHIFT_HOURS", failed.ProcessingError);
        var again = (await F.Runs.RetryFailedAsync(failed.Id, Client, "Local API", processLocally: true))!;
        Assert.Equal("Failed", again.Status);
        Assert.Equal(failed.Id, again.Id);
        await db.ExecuteAsync("UPDATE salarystructurelines SET CalculationType='Manual / Variable', Formula='' WHERE StructureId=9797200");
        var draft = (await F.Runs.RetryFailedAsync(failed.Id, Client, "Local API", processLocally: true))!;
        Assert.True(draft.Status == "Draft", draft.ProcessingError);
        Assert.Equal(failed.Id, draft.Id);
        Assert.Equal(failed.RequestJson, draft.RequestJson);
        Assert.Equal(Two, Assert.Single(draft.Employees).EmployeeId);
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM payruns WHERE ClientId=97972"));
        Assert.Equal(0, await F.Runs.ProcessQueuedAsync());
    }

    [IsolatedFact]
    public async Task Default_policy_draft_applies_component_earnings_and_recovery_only_to_reviewed_employee()
    {
        await using var db = await F.OpenAsync();
        await db.ExecuteAsync("DELETE FROM attendance_group_employees WHERE employee_id IN(9797201,9797202)");
        var run = await F.Runs.CreateAsync(new() { ClientId = Client, PayPeriod = "2026-10", PayDate = new(2026, 11, 1),
            TotalWorkingDays = 30, AttendancePolicyBatchId = DefaultPayrollAttendanceScope.Key(Client), IncludedEmployeeIds = [One, Two] }, "Synthetic correction");
        Assert.NotNull(run);
        Assert.Equal("Draft", run!.Status);
        var original = Assert.Single(run.Employees, row => row.EmployeeId == One);
        var other = await SavedAsync(run.Id, Two);
        var originalRun = await SavedAsync(run.Id);
        var extra = new PayRunEmployeeAdjustmentInput("9797203", 1000m);
        var preview = (await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One, extra))!;
        Assert.True(preview.CanApply, string.Join(" ", preview.Blockers));
        Assert.Equal(preview.Before!.Gross + 1000m, preview.After!.Gross);
        Assert.Equal(original.NetPay + 1000m, preview.After.Net);
        Assert.Null(preview.After.PresentDays);
        Assert.Equal(originalRun, await SavedAsync(run.Id));
        var request = new RecalculatePayRunEmployeeRequest(preview.ExpectedFingerprint, true, "Synthetic component adjustment", extra);
        await Assert.ThrowsAsync<InvalidOperationException>(() => F.Runs.RecalculateEmployeeAsync(run.Id, One,
            request with { Adjustment = extra with { Amount = 1001m } }, "Synthetic correction"));
        var withExtra = (await F.Runs.RecalculateEmployeeAsync(run.Id, One, request, "Synthetic correction"))!;
        await Assert.ThrowsAsync<InvalidOperationException>(() => F.Runs.RecalculateEmployeeAsync(run.Id, One, request, "Synthetic correction"));
        Assert.Equal(run.Id, withExtra.Id);
        Assert.Equal(run.PayrollCost + 1000m, withExtra.PayrollCost);
        Assert.Equal(original.Id, Assert.Single(withExtra.Employees, row => row.EmployeeId == One).Id);
        Assert.Equal(other, await SavedAsync(run.Id, Two));
        await db.ExecuteAsync(@"INSERT INTO dropdownmasters (ClientId,Type,Value,IsActive) VALUES
(97972,'Adjustment Reason','Diwali Advance Recovery',TRUE),(97972,'Adjustment Reason','Transportation Deduction',TRUE);");
        var recovery = new PayRunEmployeeAdjustmentInput("979720004000", 200m, "TRANSPORTATION_DEDUCTION");
        preview = (await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One, recovery))!;
        Assert.True(preview.CanApply, string.Join(" ", preview.Blockers));
        Assert.Equal(preview.Before!.Gross, preview.After!.Gross);
        Assert.Equal(200m, preview.After.Deductions - preview.Before.Deductions);
        Assert.Equal("TRANSPORTATION_DEDUCTION", preview.AdjustmentReasonCode);
        var recoveryRequest = request with { ExpectedFingerprint = preview.ExpectedFingerprint, Adjustment = recovery };
        await Assert.ThrowsAsync<InvalidOperationException>(() => F.Runs.RecalculateEmployeeAsync(run.Id, One,
            recoveryRequest with { Adjustment = recovery with { ReasonCode = "DIWALI_ADVANCE_RECOVERY" } }, "Synthetic correction"));
        var final = (await F.Runs.RecalculateEmployeeAsync(run.Id, One, recoveryRequest, "Synthetic correction"))!;
        Assert.Equal(withExtra.NetPay - 200m, final.NetPay);
        Assert.Equal(other, await SavedAsync(run.Id, Two));
        Assert.Equal(new[] { "RECALC_EXTRA", "RECALC_RECOVERY" }, await db.QueryAsync<string>(
            "SELECT ComponentCode FROM payrolladjustments WHERE PayRunId=@Id AND EmployeeId=9797201 AND Status='Applied' ORDER BY Id", new { run.Id }));
        Assert.Equal(new[] { "Arrears", "TRANSPORTATION_DEDUCTION" }, await db.QueryAsync<string>(
            "SELECT ReasonCode FROM payrolladjustments WHERE PayRunId=@Id AND EmployeeId=9797201 AND Status='Applied' ORDER BY Id", new { run.Id }));
    }

    private async Task<string> SavedAsync(int runId, int? employeeId = null)
    {
        await using var db = await F.OpenAsync();
        var key = new { RunId = runId, EmployeeId = employeeId };
        return JsonSerializer.Serialize(new {
            Rows = await db.QueryAsync("SELECT * FROM payrunemployees WHERE PayRunId=@RunId AND (@EmployeeId IS NULL OR EmployeeId=@EmployeeId) ORDER BY Id", key),
            Lines = await db.QueryAsync("SELECT * FROM payrunemployeelines WHERE PayRunId=@RunId AND (@EmployeeId IS NULL OR EmployeeId=@EmployeeId) ORDER BY Id", key),
            Traces = await db.QueryAsync("SELECT * FROM payroll_calculation_traces WHERE PayRunId=@RunId AND (@EmployeeId IS NULL OR EmployeeId=@EmployeeId) ORDER BY Id", key),
            Tax = await db.QueryAsync("SELECT * FROM tax_computation_snapshots WHERE pay_run_id=@RunId AND (@EmployeeId IS NULL OR employee_id=@EmployeeId) ORDER BY id", key)
        });
    }

    [IsolatedFact]
    public async Task Native_target_only_recalculation_preserves_other_employee_unknown_presence_and_rejects_stale_paid_policy_and_ambiguous_tax()
    {
        var run = await F.Runs.CreateAsync(new() { ClientId = Client, PayPeriod = "2026-10", PayDate = new(2026, 11, 1), TotalWorkingDays = 30, AttendanceGroupId = Client, IncludedEmployeeIds = [One, Two] }, "Synthetic recalculation owner");
        Assert.NotNull(run); Assert.Equal("Draft", run!.Status); Assert.Equal(2, run.Employees.Count);
        var original = Assert.Single(run.Employees, row => row.EmployeeId == One); Assert.Null(original.PresentDays);
        var otherBefore = await SavedAsync(run.Id, Two); var allBefore = await SavedAsync(run.Id);
        var preview = await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One); Assert.NotNull(preview); Assert.True(preview!.CanApply, string.Join(" ", preview.Blockers));
        Assert.Equal(allBefore, await SavedAsync(run.Id));
        await using var db = await F.OpenAsync();
        await db.ExecuteAsync("UPDATE employeesalarycomponents SET Amount=12000 WHERE EmployeeId=9797201 AND ComponentId='9797201'");
        await Assert.ThrowsAsync<InvalidOperationException>(() => F.Runs.RecalculateEmployeeAsync(run.Id, One, new(preview.ExpectedFingerprint, true, "Old preview cannot apply"), "Synthetic owner"));
        Assert.Equal(allBefore, await SavedAsync(run.Id));
        preview = await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One); Assert.True(preview!.CanApply, string.Join(" ", preview.Blockers));
        Assert.Null(preview.After!.PresentDays); Assert.Equal(8000m, preview.After.Net); Assert.Single(preview.Changes);
        var changed = await F.Runs.RecalculateEmployeeAsync(run.Id, One, new(preview.ExpectedFingerprint, true, "Synthetic monthly salary input corrected"), "Synthetic owner");
        Assert.NotNull(changed); Assert.Equal(run.Id, changed!.Id); Assert.Equal("Draft", changed.Status); Assert.Equal(2, changed.Employees.Count);
        var saved = Assert.Single(changed.Employees, row => row.EmployeeId == One); Assert.Equal(original.Id, saved.Id); Assert.Null(saved.PresentDays); Assert.Equal(8000m, saved.NetPay);
        Assert.Equal(otherBefore, await SavedAsync(run.Id, Two)); Assert.Equal(changed.Employees.Sum(row => row.NetPay), changed.NetPay);
        Assert.Equal(1, await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM payrun_step_logs WHERE PayRunId=@Id AND EmployeeId=9797201 AND StepName='Reviewed single employee recalculation'", new { Id = run.Id }));
        var archived = await db.ExecuteScalarAsync<string>("SELECT CAST(OldValueJson AS CHAR) FROM payrun_step_logs WHERE PayRunId=@Id AND StepName='Reviewed single employee recalculation'", new { Id = run.Id });
        Assert.NotNull(archived);
        using (var receipt = JsonDocument.Parse(archived))
        {
            Assert.Equal(original.Id, receipt.RootElement.GetProperty("Before").GetProperty("Id").GetInt32());
            Assert.Equal(JsonValueKind.Null, receipt.RootElement.GetProperty("Before").GetProperty("PresentDays").ValueKind);
            Assert.Contains(original.EmployeeCode, receipt.RootElement.GetProperty("OldTracesJson").GetString());
        }
        await db.ExecuteAsync("UPDATE payruns SET Status='Approved' WHERE Id=@Id", new { Id = run.Id });
        Assert.False((await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One))!.CanApply);
        await Assert.ThrowsAsync<InvalidOperationException>(() => F.Runs.RecalculateEmployeeAsync(run.Id, One, new(preview.ExpectedFingerprint, true, "Cannot bypass approval"), "Synthetic owner"));
        await db.ExecuteAsync("UPDATE payruns SET Status='Draft' WHERE Id=@Id;UPDATE payrunemployees SET PaymentStatus='Paid' WHERE PayRunId=@Id AND EmployeeId=9797201", new { Id = run.Id });
        Assert.False((await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One))!.CanApply);
        await db.ExecuteAsync("UPDATE payrunemployees SET PaymentStatus='Pending',ManualTds=100 WHERE PayRunId=@Id AND EmployeeId=9797201", new { Id = run.Id });
        Assert.Contains((await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One))!.Blockers, value => value.Contains("positive saved TDS"));
        await db.ExecuteAsync("UPDATE payrunemployees SET ManualTds=0 WHERE PayRunId=@Id AND EmployeeId=9797201", new { Id = run.Id });
        if (await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='workflowinstances'") > 0)
        {
            var pendingId = await db.ExecuteScalarAsync<long>("INSERT INTO workflowinstances(WorkflowId,ResourceType,ResourceId,RequestorUserId,PayloadJson,Status) VALUES(97972,'PayRun',@ResourceId,97972,JSON_OBJECT(),'Pending');SELECT LAST_INSERT_ID();", new { ResourceId = run.Id.ToString() });
            Assert.Contains((await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One))!.Blockers, value => value.Contains("open approval workflow"));
            await db.ExecuteAsync("DELETE FROM workflowinstances WHERE Id=@Id AND WorkflowId=97972", new { Id = pendingId });
        }
        var detailsBefore = await db.ExecuteScalarAsync<string>("SELECT CAST(DetailsJson AS CHAR) FROM payrunemployees WHERE PayRunId=@Id AND EmployeeId=9797201", new { Id = run.Id });
        await db.ExecuteAsync("UPDATE payrunemployees SET DetailsJson=JSON_OBJECT() WHERE PayRunId=@Id AND EmployeeId=9797201", new { Id = run.Id });
        Assert.Contains((await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One))!.Blockers, value => value.Contains("details are invalid"));
        await db.ExecuteAsync("UPDATE payrunemployees SET DetailsJson=CAST(@Details AS JSON) WHERE PayRunId=@Id AND EmployeeId=9797201", new { Id = run.Id, Details = detailsBefore });
        await db.ExecuteAsync("DELETE FROM attendance_group_employees WHERE employee_id=9797201");
        Assert.Contains((await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One))!.Blockers, value => value.Contains("policy"));
        await db.ExecuteAsync("INSERT INTO attendance_group_employees(attendance_group_id,employee_id) VALUES(97972,9797201)");
        // Fail after the row/lines/traces/totals replacement and prove transaction rollback.
        await db.ExecuteAsync("UPDATE employeesalarycomponents SET Amount=14000 WHERE EmployeeId=9797201 AND ComponentId='9797201'");
        preview = await F.Runs.PreviewEmployeeRecalculationAsync(run.Id, One); Assert.True(preview!.CanApply, string.Join(" ", preview.Blockers));
        var beforeFailure = await SavedAsync(run.Id); var net = await db.ExecuteScalarAsync<decimal>("SELECT NetPay FROM payruns WHERE Id=@Id", new { Id = run.Id });
        await db.ExecuteAsync("CREATE TRIGGER codex_recalc_97972_fail BEFORE INSERT ON payrun_step_logs FOR EACH ROW BEGIN IF NEW.StepName='Reviewed single employee recalculation' AND NEW.PerformedBy='Synthetic injected rollback' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Synthetic final receipt failure'; END IF; END");
        await Assert.ThrowsAnyAsync<Exception>(() => F.Runs.RecalculateEmployeeAsync(run.Id, One, new(preview.ExpectedFingerprint, true, "Synthetic rollback verification"), "Synthetic injected rollback"));
        Assert.Equal(beforeFailure, await SavedAsync(run.Id)); Assert.Equal(net, await db.ExecuteScalarAsync<decimal>("SELECT NetPay FROM payruns WHERE Id=@Id", new { Id = run.Id }));
        await db.ExecuteAsync("DROP TRIGGER codex_recalc_97972_fail");
    }
}
