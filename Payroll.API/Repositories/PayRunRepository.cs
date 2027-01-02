using System.Text.Json;
using System.Text.Json.Serialization;
using System.Globalization;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class PayRunRepository(IConfiguration configuration, TaxEngineRepository taxEngineRepository, EngineRuntimeMonitor? engineMonitor = null,
    PortableIntegrationCredentialProtector? nativeCurrencyProtector = null)
{
    private MySqlConnection CreateConnection()
    {
        var connectionString = configuration.GetConnectionString("Default")
            ?? throw new InvalidOperationException("Connection string 'Default' is not configured.");
        var builder = new MySqlConnectionStringBuilder(connectionString)
        {
            DefaultCommandTimeout = 300
        };
        if (string.IsNullOrWhiteSpace(builder.Database))
            builder.Database = "payroll";
        return new MySqlConnection(builder.ConnectionString);
    }

    public async Task InitializeAsync()
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await connection.ExecuteAsync(@"
CREATE TABLE IF NOT EXISTS payruns (
    Id INT PRIMARY KEY AUTO_INCREMENT,
    ClientId INT NOT NULL DEFAULT 0,
    ClientName VARCHAR(250),
    PayPeriod VARCHAR(7) NOT NULL,
    RunCode VARCHAR(40) NOT NULL DEFAULT 'REGULAR',
    AttendancePolicyBatchId VARCHAR(64) NOT NULL DEFAULT '',
    RunType VARCHAR(30) NOT NULL DEFAULT 'Regular',
    RunName VARCHAR(120) NOT NULL DEFAULT '',
    Reason VARCHAR(500) NOT NULL DEFAULT '',
    PayDate DATE NOT NULL,
    PlannedPaymentDate DATE NULL,
    TotalWorkingDays INT NOT NULL,
    Status VARCHAR(30) NOT NULL DEFAULT 'Draft',
    RequestJson JSON NULL,
    ProcessingStartedAt DATETIME NULL,
    ProcessingCompletedAt DATETIME NULL,
    ProcessingError VARCHAR(1000) NOT NULL DEFAULT '',
    PayrollCost DECIMAL(18,2) NOT NULL DEFAULT 0,
    NetPay DECIMAL(18,2) NOT NULL DEFAULT 0,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY UX_PayRuns_Client_Period_Code (ClientId, PayPeriod, RunCode)
);
CREATE TABLE IF NOT EXISTS payrunemployees (
    Id INT PRIMARY KEY AUTO_INCREMENT,
    PayRunId INT NOT NULL,
    EmployeeId INT NOT NULL,
    ClientId INT NOT NULL DEFAULT 0,
    ClientName VARCHAR(250),
    EmployeeCode VARCHAR(50) NOT NULL,
    EmployeeName VARCHAR(250) NOT NULL,
    Department VARCHAR(100),
    PresentDays DECIMAL(5,2) NULL,
    PayableDays DECIMAL(5,2) NOT NULL,
    MonthlyGross DECIMAL(18,2) NOT NULL DEFAULT 0,
    GrossPay DECIMAL(18,2) NOT NULL DEFAULT 0,
    StatutoryDeductions DECIMAL(18,2) NOT NULL DEFAULT 0,
    OneTimeEarnings DECIMAL(18,2) NOT NULL DEFAULT 0,
    OneTimeDeductions DECIMAL(18,2) NOT NULL DEFAULT 0,
    NetPay DECIMAL(18,2) NOT NULL DEFAULT 0,
    IsSkipped BOOLEAN NOT NULL DEFAULT FALSE,
    PaymentStatus VARCHAR(30) NOT NULL DEFAULT 'Pending',
    DetailsJson JSON NOT NULL,
    UNIQUE KEY UX_PayRunEmployees_Run_Employee (PayRunId, EmployeeId)
);
CREATE TABLE IF NOT EXISTS payrolladjustments (
    Id INT PRIMARY KEY AUTO_INCREMENT,
    ClientId INT NOT NULL,
    EmployeeId INT NOT NULL,
    EmployeeName VARCHAR(250) NOT NULL DEFAULT '',
    EmployeeCode VARCHAR(50) NOT NULL DEFAULT '',
    ComponentId INT NOT NULL DEFAULT 0,
    ComponentCode VARCHAR(50) NOT NULL DEFAULT '',
    ComponentName VARCHAR(150) NOT NULL,
    AdjustmentType VARCHAR(30) NOT NULL,
    Amount DECIMAL(18,2) NOT NULL,
    PayPeriod VARCHAR(7) NOT NULL,
    PayRunType VARCHAR(30) NOT NULL DEFAULT 'Regular',
    ReasonCode VARCHAR(80) NOT NULL DEFAULT '',
    TravelAdvanceId BIGINT NULL,
    Notes VARCHAR(500) NOT NULL DEFAULT '',
    Taxable BOOLEAN NOT NULL DEFAULT TRUE,
    Status VARCHAR(30) NOT NULL DEFAULT 'Approved',
    PayRunId INT NULL,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX IX_PayrollAdjustments_Client_Period_Status (ClientId, PayPeriod, Status)
);
CREATE TABLE IF NOT EXISTS payrun_step_logs (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PayRunId INT NOT NULL,
    EmployeeId INT NULL,
    StepNumber INT NOT NULL,
    StepName VARCHAR(160) NOT NULL,
    StartTime DATETIME NOT NULL,
    EndTime DATETIME NULL,
    DurationMs INT NOT NULL DEFAULT 0,
    InputJson JSON NULL,
    RuleJson JSON NULL,
    FormulaJson JSON NULL,
    OldValueJson JSON NULL,
    NewValueJson JSON NULL,
    OutputJson JSON NULL,
    Status VARCHAR(30) NOT NULL DEFAULT 'Success',
    Warning VARCHAR(1000) NOT NULL DEFAULT '',
    ErrorMessage VARCHAR(1000) NOT NULL DEFAULT '',
    PerformedBy VARCHAR(190) NOT NULL DEFAULT '',
    MachineName VARCHAR(190) NOT NULL DEFAULT '',
    Version VARCHAR(40) NOT NULL DEFAULT '1.0',
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_PayRunStepLogs_Run_Step (PayRunId, StepNumber),
    INDEX IX_PayRunStepLogs_Run_Employee (PayRunId, EmployeeId)
);
CREATE TABLE IF NOT EXISTS payroll_validation_issues (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PayRunId INT NOT NULL,
    EmployeeId INT NULL,
    EmployeeCode VARCHAR(50) NOT NULL DEFAULT '',
    Scope VARCHAR(40) NOT NULL DEFAULT 'Employee',
    IssueType VARCHAR(40) NOT NULL DEFAULT 'Validation',
    Severity VARCHAR(20) NOT NULL DEFAULT 'Warning',
    StepName VARCHAR(160) NOT NULL DEFAULT '',
    Message VARCHAR(1000) NOT NULL,
    DataJson JSON NULL,
    IsBlocking BOOLEAN NOT NULL DEFAULT FALSE,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_PayrollValidation_Run_Blocking (PayRunId, IsBlocking),
    INDEX IX_PayrollValidation_Run_Employee (PayRunId, EmployeeId)
);
CREATE TABLE IF NOT EXISTS payroll_calculation_traces (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PayRunId INT NOT NULL,
    EmployeeId INT NOT NULL,
    EmployeeCode VARCHAR(50) NOT NULL DEFAULT '',
    ComponentCode VARCHAR(80) NOT NULL,
    ComponentName VARCHAR(180) NOT NULL,
    ParentComponentCode VARCHAR(80) NOT NULL DEFAULT '',
    TraceOrder INT NOT NULL,
    RuleUsed VARCHAR(250) NOT NULL DEFAULT '',
    FormulaUsed VARCHAR(500) NOT NULL DEFAULT '',
    BaseAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
    Factor DECIMAL(18,6) NOT NULL DEFAULT 0,
    CalculatedAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
    InputJson JSON NULL,
    OutputJson JSON NULL,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_PayrollTrace_Run_Employee (PayRunId, EmployeeId, TraceOrder),
    INDEX IX_PayrollTrace_Run_Component (PayRunId, ComponentCode)
);
CREATE TABLE IF NOT EXISTS payroll_reconciliation_results (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    PayRunId INT NOT NULL,
    CheckName VARCHAR(160) NOT NULL,
    ExpectedAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
    ActualAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
    DifferenceAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
    Status VARCHAR(30) NOT NULL DEFAULT 'Passed',
    DetailsJson JSON NULL,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX IX_PayrollRecon_Run_Status (PayRunId, Status)
);" );
        await EnsureForeignKeyAsync(connection, "payrunemployees", "FK_PayRunEmployees_PayRuns", "FOREIGN KEY (PayRunId) REFERENCES payruns(Id) ON DELETE CASCADE");
        await EnsureColumnAsync(connection, "payrolladjustments", "TravelAdvanceId", "BIGINT NULL");
        await EnsureForeignKeyAsync(connection, "payrolladjustments", "FK_PayrollAdjustments_Employees", "FOREIGN KEY (EmployeeId) REFERENCES employees(Id)");
        await EnsureForeignKeyAsync(connection, "payrolladjustments", "FK_PayrollAdjustments_PayRuns", "FOREIGN KEY (PayRunId) REFERENCES payruns(Id) ON DELETE SET NULL");
        await EnsureColumnAsync(connection, "payrunemployees", "PaymentDate", "DATE NULL");
        await EnsureColumnAsync(connection, "payrunemployees", "ClientId", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(connection, "payrunemployees", "ClientName", "VARCHAR(250) NULL");
        await EnsureColumnAsync(connection, "payrunemployees", "ManualTds", "DECIMAL(18,2) NOT NULL DEFAULT 0");
        // Existing actual-presence nullability belongs to the explicit reviewed
        // migration. Startup must neither widen it implicitly nor coerce a later
        // reviewed NULL value back to NOT NULL/zero.
        await connection.ExecuteAsync("ALTER TABLE payrunemployees MODIFY PayableDays DECIMAL(5,2) NOT NULL;");
        await EnsureColumnAsync(connection, "payruns", "ClientId", "INT NOT NULL DEFAULT 0");
        await EnsureColumnAsync(connection, "payruns", "ClientName", "VARCHAR(250) NULL");
        await EnsureColumnAsync(connection, "payruns", "RunCode", "VARCHAR(40) NOT NULL DEFAULT 'REGULAR'");
        await EnsureColumnAsync(connection, "payruns", "AttendancePolicyBatchId", "VARCHAR(64) NOT NULL DEFAULT '' AFTER RunCode");
        await EnsureColumnAsync(connection, "payruns", "RunType", "VARCHAR(30) NOT NULL DEFAULT 'Regular'");
        await EnsureColumnAsync(connection, "payruns", "RunName", "VARCHAR(120) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(connection, "payruns", "Reason", "VARCHAR(500) NOT NULL DEFAULT ''");
        await EnsureColumnAsync(connection, "payruns", "PlannedPaymentDate", "DATE NULL");
        await EnsureColumnAsync(connection, "payruns", "RequestJson", "JSON NULL");
        await EnsureColumnAsync(connection, "payruns", "ProcessingStartedAt", "DATETIME NULL");
        await EnsureColumnAsync(connection, "payruns", "ProcessingCompletedAt", "DATETIME NULL");
        await EnsureColumnAsync(connection, "payruns", "ProcessingError", "VARCHAR(1000) NOT NULL DEFAULT ''");
        await EnsurePayRunIndexAsync(connection);
        await CleanupObsoletePayRunValidationIssuesAsync(connection);
        await PayrollDataTableStore.EnsureAsync(connection);
        await connection.ExecuteAsync(@"UPDATE payrunemployees p JOIN employees e ON e.Id = p.EmployeeId LEFT JOIN clients c ON c.Id = e.ClientId SET p.ClientId = e.ClientId, p.ClientName = c.Name WHERE p.ClientId = 0 OR p.ClientName IS NULL;");
    }

    public async Task<IEnumerable<PayRun>> GetAllAsync(int? clientId = null)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        return await connection.QueryAsync<PayRun>(@"
SELECT r.*, COUNT(e.Id) AS EmployeeCount
FROM payruns r
LEFT JOIN payrunemployees e ON e.PayRunId = r.Id AND e.IsSkipped = FALSE
WHERE (@ClientId IS NULL OR r.ClientId=@ClientId)
GROUP BY r.Id
ORDER BY r.PayPeriod DESC, r.Id DESC;", new { ClientId = clientId });
    }

    public async Task<PayRun?> GetAsync(int id)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        using var results = await connection.QueryMultipleAsync(@"
SELECT r.*, COUNT(e.Id) AS EmployeeCount
FROM payruns r LEFT JOIN payrunemployees e ON e.PayRunId = r.Id AND e.IsSkipped = FALSE
WHERE r.Id = @Id GROUP BY r.Id;
SELECT * FROM payrunemployees WHERE PayRunId = @Id ORDER BY EmployeeName;", new { Id = id });
        var payRun = await results.ReadFirstOrDefaultAsync<PayRun>();
        if (payRun is not null)
        {
            payRun.Employees = (await results.ReadAsync<PayRunEmployee>()).ToList();
            await LoadReviewLocationsAsync(connection, payRun);
            await ApplyLeaveBreakdownAsync(connection, payRun);
            await ApplyPreviousRunComparisonAsync(connection, payRun);
        }
        return payRun;
    }

    public async Task<PayRunDiagnostics?> GetDiagnosticsAsync(int id)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, isReadOnly: true);
        var run = await connection.QuerySingleOrDefaultAsync<PayRun>("SELECT Id,ClientId,PayPeriod,TotalWorkingDays FROM payruns WHERE Id=@Id", new { Id = id }, transaction);
        if (run is null) return null;
        var diagnostics = new PayRunDiagnostics { PayRunId = id };
        diagnostics.StepLogs = (await connection.QueryAsync<PayRunStepLog>("SELECT * FROM payrun_step_logs WHERE PayRunId=@Id ORDER BY StepNumber, EmployeeId, Id", new { Id = id }, transaction)).ToList();
        var issues = (await connection.QueryAsync<PayrollValidationIssue>("SELECT * FROM payroll_validation_issues WHERE PayRunId=@Id ORDER BY IsBlocking DESC, Severity, EmployeeCode, Id", new { Id = id }, transaction)).ToList();
        diagnostics.ValidationIssues = issues.Where(issue => !issue.IssueType.Equals("Exception", StringComparison.OrdinalIgnoreCase)).ToList();
        diagnostics.Exceptions = issues.Where(issue => issue.IssueType.Equals("Exception", StringComparison.OrdinalIgnoreCase)).ToList();
        diagnostics.CalculationTraces = (await connection.QueryAsync<PayrollCalculationTrace>("SELECT * FROM payroll_calculation_traces WHERE PayRunId=@Id ORDER BY EmployeeCode, TraceOrder, Id", new { Id = id }, transaction)).ToList();
        diagnostics.ReconciliationResults = (await connection.QueryAsync<PayrollReconciliationResult>("SELECT * FROM payroll_reconciliation_results WHERE PayRunId=@Id ORDER BY Status DESC, CheckName", new { Id = id }, transaction)).ToList();
        await AddSavedReconciliationAttributionAsync(connection, transaction, run, diagnostics.ReconciliationResults);
        return diagnostics;
    }

    public Task<PayRun?> QueueAsync(CreatePayRunRequest request, string performedBy = "System", bool processLocally = false) =>
        QueueCoreAsync(request, performedBy, null, processLocally);

    private async Task<PayRun?> QueueCoreAsync(CreatePayRunRequest request, string performedBy,
        Func<MySqlConnection, MySqlTransaction, Task<List<int>>>? selectScheduledEmployees, bool processLocally = false)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var client = await connection.QueryFirstOrDefaultAsync<Client>("SELECT * FROM clients WHERE Id = @Id AND IsActive = TRUE FOR UPDATE", new { Id = request.ClientId }, transaction);
        if (client is null) return null;
        var runType = string.Equals(request.RunType, "Off Cycle", StringComparison.OrdinalIgnoreCase) ? "Off Cycle" : "Regular";
        var statutorySetup = await PayrollDataTableStore.GetSetupJsonAsync(connection, transaction);
        var statutoryPolicies = SettingsRepository.PoliciesFromSetup(statutorySetup);
        request.StatutoryBonusSnapshot = new(statutoryPolicies.BonusComponentId, statutoryPolicies.Bonus);
        if (request.BonusComponentId.HasValue)
            ValidateRequestedStatutoryBonus(request.BonusComponentId.Value, runType, statutorySetup);
        request.AttendancePolicyBatchId = await ResolveAttendancePolicyBatchIdAsync(connection, transaction, request);
        var runName = string.IsNullOrWhiteSpace(request.RunName) ? (runType == "Regular" ? "Regular payroll" : "Off-cycle payroll") : request.RunName.Trim();
        if (runType == "Regular")
        {
            var running = await FindRunningRegularRunAsync(connection, transaction, request);
            if (running is not null)
            {
                await transaction.RollbackAsync();
                throw new PayRunAttemptConflictException(running.Id, running.Status);
            }
            if (selectScheduledEmployees is not null)
            {
                request.IncludedEmployeeIds = await selectScheduledEmployees(connection, transaction);
                if (request.IncludedEmployeeIds.Count == 0) return null;
            }
            var employees = (await connection.QueryAsync<PayRunSourceEmployee>("SELECT e.Id FROM employees e WHERE " + EmployeeEmploymentRules.EligibleInPolicyCycle("e", "@PayPeriod") + " AND e.ClientId=@ClientId ORDER BY e.FirstName,e.LastName FOR UPDATE", new { request.ClientId, request.PayPeriod }, transaction)).ToList();
            var scopedEmployeeIds = await NormalizeRegularEmployeeScopeAsync(connection, transaction, request, employees);
            await AttendanceApprovalStore.RequireApprovedAsync(connection, transaction, request.ClientId, request.PayPeriod, scopedEmployeeIds);
            if (scopedEmployeeIds.Count == 0)
            {
                if (selectScheduledEmployees is not null) return null;
                await transaction.RollbackAsync();
                throw new InvalidOperationException("No eligible employees remain. Select active employees with a positive CTC who are not covered by another payroll run for this month.");
            }
        }
        else
        {
            var adjustments = await GetApplicableAdjustmentsAsync(connection, transaction, request.ClientId, request.PayPeriod, runType, request.AdjustmentIds.ToArray());
            var candidates = request.IncludedEmployeeIds.Concat(adjustments.Select(item => item.EmployeeId)).Distinct().ToArray();
            var eligible = await ReadPayrollEligibleIdsAsync(connection, transaction, request, candidates, offCycle: true);
            if (eligible.Count == 0) throw new InvalidOperationException("Off-cycle payroll needs an active employee with a positive CTC.");
            request.IncludedEmployeeIds = eligible.Order().ToList();
        }
        var runCode = runType == "Regular" ? RegularRunCode(request) : $"OFF-{DateTime.UtcNow:yyyyMMddHHmmss}";
        var existing = runType == "Regular" ? await FindExistingRegularRunAsync(connection, transaction, request, runCode) : null;
        if (existing is not null)
        {
            if (!LatestAttemptStatuses.Contains(existing.Status))
                return null;
            throw new PayRunAttemptConflictException(existing.Id, existing.Status);
        }
        var requestJson = JsonSerializer.Serialize(request);
        var payRunId = (int)await connection.ExecuteScalarAsync<long>(@"
INSERT INTO payruns (ClientId, ClientName, PayPeriod, RunCode, AttendancePolicyBatchId, RunType, RunName, Reason, PayDate, TotalWorkingDays, Status, RequestJson, ProcessingError)
VALUES (@ClientId, @ClientName, @PayPeriod, @RunCode, @AttendancePolicyBatchId, @RunType, @RunName, @Reason, @PayDate, @TotalWorkingDays, 'Queued', @RequestJson, '');
SELECT LAST_INSERT_ID();", new { request.ClientId, ClientName = client.Name, request.PayPeriod, RunCode = runCode, AttendancePolicyBatchId = request.AttendancePolicyBatchId, RunType = runType, RunName = runName, Reason = request.Reason.Trim(), PayDate = request.PayDate.ToDateTime(TimeOnly.MinValue), request.TotalWorkingDays, RequestJson = requestJson }, transaction);
        await WritePipelineStepLogsAsync(connection, transaction, payRunId, performedBy, []);
        if (processLocally && runType == "Regular" && selectScheduledEmployees is null)
            return await ProcessQueuedRunCoreAsync(payRunId, performedBy, null, transaction);
        await transaction.CommitAsync();
        return await GetAsync(payRunId);
    }

    public async Task<int> ProcessQueuedAsync(int maxRuns = 1)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        // A connection-scoped lock survives long calculations, but is released by MySQL after a worker crash.
        await connection.ExecuteAsync(@"UPDATE payruns SET Status='Failed', ProcessingCompletedAt=UTC_TIMESTAMP(),
ProcessingError='Payroll worker stopped before completion. Review diagnostics and run payroll again.'
WHERE Status='Processing' AND COALESCE(ProcessingStartedAt,CreatedAt)<DATE_SUB(UTC_TIMESTAMP(), INTERVAL @Minutes MINUTE)
AND IS_FREE_LOCK(CONCAT('payroll:',MD5(DATABASE()),':',Id))=1", new { Minutes = Math.Max(5, configuration.GetValue<int?>("Payroll:AbandonedRunMinutes") ?? 120) });
        var runIds = (await connection.QueryAsync<int>("SELECT Id FROM payruns WHERE Status='Queued' ORDER BY CreatedAt, Id LIMIT @MaxRuns", new { MaxRuns = maxRuns })).ToList();
        foreach (var id in runIds)
            await ProcessQueuedRunAsync(id);
        return runIds.Count;
    }

    public Task<PayRun?> ProcessQueuedRunAsync(int payRunId, string performedBy = "Payroll worker") =>
        ProcessQueuedRunCoreAsync(payRunId, performedBy, null);

    private async Task<PayRun?> ProcessQueuedRunCoreAsync(int payRunId, string performedBy, SelectedPayRunProcessingRequest? selected,
        MySqlTransaction? localClaim = null, bool retryLockHeld = false)
    {
        await using var workerConnection = localClaim is null ? CreateConnection() : null;
        if (workerConnection is not null) await workerConnection.OpenAsync();
        var connection = workerConnection ?? localClaim!.Connection!;
        var lockName = retryLockHeld ? null : await connection.ExecuteScalarAsync<string>("SELECT CONCAT('payroll:',MD5(DATABASE()),':',@Id)", new { Id = payRunId }, localClaim);
        if (!retryLockHeld && await connection.ExecuteScalarAsync<int?>("SELECT GET_LOCK(@Name,0)", new { Name = lockName }, localClaim) != 1)
        {
            if (selected is not null || localClaim is not null) throw new SelectedPayRunConflictException("This exact run is already locked for processing. Refresh before retrying.");
            return null;
        }
        try
        {
        CreatePayRunRequest? request;
        if (selected is not null)
        {
            await using var claim = await connection.BeginTransactionAsync(System.Data.IsolationLevel.Serializable);
            var state = await ReadSelectedRunStateAsync(connection, claim, payRunId, selected.ClientId, selected.PayPeriod, true)
                ?? throw new SelectedPayRunConflictException("The selected run was not found in this client and period.");
            SelectedPayRunPolicy.RequireReviewed(state, SelectedRunRuntime.Read(configuration), selected);
            request = state.Request!;
            if (await connection.ExecuteAsync("UPDATE payruns SET Status='Processing', ProcessingStartedAt=UTC_TIMESTAMP(), ProcessingCompletedAt=NULL, ProcessingError='' WHERE Id=@PayRunId AND Status=@ExpectedStatus", new { PayRunId = payRunId, ExpectedStatus = state.Run.Status }, claim) != 1)
                throw new SelectedPayRunConflictException("Run state changed before processing. Refresh the run; no second calculation was started.");
            await claim.CommitAsync();
        }
        else
        {
            var requestJson = await connection.ExecuteScalarAsync<string?>("SELECT CAST(RequestJson AS CHAR) FROM payruns WHERE Id=@PayRunId AND Status='Queued'", new { PayRunId = payRunId }, localClaim);
            if (string.IsNullOrWhiteSpace(requestJson)) return null;
            request = JsonSerializer.Deserialize<CreatePayRunRequest>(requestJson, new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            if (request is null) return null;
        }
        using var observation = engineMonitor?.Observe("payroll",new EngineActivityContext("Process queued payroll", "Pay run", payRunId.ToString(CultureInfo.InvariantCulture), ClientId: request.ClientId));
        // A rolled-back retry restores the previous failure and the retry proof.
        // Remember only those pre-existing diagnostics, never any salary results.
        var priorDiagnostics = retryLockHeld
            ? await connection.QuerySingleAsync<(long Issue, long Step)>(@"SELECT
                COALESCE((SELECT MAX(Id) FROM payroll_validation_issues WHERE PayRunId=@Id),0),
                COALESCE((SELECT MAX(Id) FROM payrun_step_logs WHERE PayRunId=@Id),0)", new { Id = payRunId }, localClaim)
            : default;
        if (selected is null && await connection.ExecuteAsync("UPDATE payruns SET Status='Processing', ProcessingStartedAt=UTC_TIMESTAMP(), ProcessingCompletedAt=NULL, ProcessingError='' WHERE Id=@PayRunId AND Status='Queued'", new { PayRunId = payRunId }, localClaim) != 1) return null;
        // Commit creation/retry and claim together. A worker on another server
        // can never see this local request in the Queued state.
        if (localClaim is not null)
        {
            await localClaim.CommitAsync();
            localClaim = null;
        }
        try
        {
            var processed = await ProcessExistingAsync(payRunId, request, performedBy, selected is not null);
            if(observation is not null) observation.Succeeded = processed is not null && processed.Status != "Failed";
            return processed;
        }
        catch (Exception exception)
        {
            var resolved = await ResolveProcessingExceptionAsync(connection, payRunId, performedBy, exception, priorDiagnostics);
            if (observation is not null) observation.Succeeded = resolved.Status != "Failed";
            return resolved;
        }
        }
        finally
        {
            if (lockName is not null)
                await connection.ExecuteAsync("SELECT RELEASE_LOCK(@Name)", new { Name = lockName }, localClaim);
        }
    }

    public async Task<PayRun?> CreateAsync(CreatePayRunRequest request, string performedBy = "System")
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var client = await connection.QueryFirstOrDefaultAsync<Client>("SELECT * FROM clients WHERE Id = @Id AND IsActive = TRUE FOR UPDATE", new { Id = request.ClientId }, transaction);
        if (client is null) return null;
        var runType = string.Equals(request.RunType, "Off Cycle", StringComparison.OrdinalIgnoreCase) ? "Off Cycle" : "Regular";
        request.AttendancePolicyBatchId = await ResolveAttendancePolicyBatchIdAsync(connection, transaction, request);
        var runName = string.IsNullOrWhiteSpace(request.RunName) ? (runType == "Regular" ? "Regular payroll" : "Off-cycle payroll") : request.RunName.Trim();

        var setupJson = ApplyStatutoryBonusSnapshot(await PayrollDataTableStore.GetSetupJsonAsync(connection, transaction, request.ClientId, request.PayPeriod), request.StatutoryBonusSnapshot);
        var periodBonus = ResolvePeriodBonus(request.BonusComponentId, runType, setupJson);
        var employmentEligibility = runType == "Regular" ? EmployeeEmploymentRules.EligibleInPolicyCycle("e", "@PayPeriod") : EmployeeEmploymentRules.EligibleInMonth("e", "@PayPeriod");
        var employees = (await connection.QueryAsync<PayRunSourceEmployee>("SELECT e.*, c.Name AS ClientName, COALESCE(w.State,'') AS WorkState FROM employees e LEFT JOIN clients c ON c.Id = e.ClientId LEFT JOIN worklocations w ON w.Id = e.WorkLocationId WHERE " + employmentEligibility + " AND e.ClientId=@ClientId ORDER BY e.FirstName,e.LastName FOR UPDATE", new { request.ClientId, request.PayPeriod }, transaction)).ToList();
        var attendance = (await GetPayRunAttendanceAsync(connection, transaction, request.ClientId, request.PayPeriod,
            usePolicyDivisor: runType == "Regular", includeOvertime: runType == "Regular")).ToDictionary(row => row.EmployeeId);
        foreach(var employee in employees)
            if(attendance.TryGetValue(employee.Id,out var input))employee.PayableOnlyAttendance=input.PayableOnlyEvidence;

        var selectedAdjustmentIds = request.AdjustmentIds.Distinct().ToArray();
        var adjustments = await GetApplicableAdjustmentsAsync(connection, transaction, request.ClientId, request.PayPeriod, runType, selectedAdjustmentIds);
        var requestedIncludedIds = request.IncludedEmployeeIds.Distinct().ToHashSet();
        var includedEmployeeIds = runType == "Off Cycle"
            ? request.IncludedEmployeeIds.Concat(adjustments.Select(item => item.EmployeeId)).Distinct().ToHashSet()
            : requestedIncludedIds.Count > 0 ? employees.Where(employee => requestedIncludedIds.Contains(employee.Id)).Select(employee => employee.Id).ToHashSet() : employees.Select(employee => employee.Id).Except(request.ExcludedEmployeeIds).ToHashSet();
        if (runType == "Regular")
        {
            includedEmployeeIds = await NormalizeRegularEmployeeScopeAsync(connection, transaction, request, employees);
            if (includedEmployeeIds.Count == 0) throw new InvalidOperationException("No active employees with a positive CTC are eligible for this payroll run.");
            await AttendanceApprovalStore.RequireApprovedAsync(connection, transaction, request.ClientId, request.PayPeriod, includedEmployeeIds);
        }
        else includedEmployeeIds = await ReadPayrollEligibleIdsAsync(connection, transaction, request, includedEmployeeIds, offCycle: true);
        await LoadEmployeeTablesAsync(connection, transaction, employees.Where(e => includedEmployeeIds.Contains(e.Id)).ToList(), request.PayPeriod);
        adjustments = adjustments.Where(item => includedEmployeeIds.Contains(item.EmployeeId)).ToList();
        var adjustmentByEmployee = adjustments.GroupBy(item => item.EmployeeId).ToDictionary(group => group.Key, group => group.ToList());
        if (runType == "Regular")
            await LoadStatutoryPolicyPeriodsAsync(connection, transaction, employees.Where(employee => includedEmployeeIds.Contains(employee.Id)).ToList(), request.PayPeriod, setupJson, usePolicyCycle: true);
        if (runType == "Off Cycle" && includedEmployeeIds.Count == 0)
        {
            await transaction.RollbackAsync();
            return null;
        }
        var runCode = runType == "Regular" ? RegularRunCode(request) : $"OFF-{DateTime.UtcNow:yyyyMMddHHmmss}";
        var existing = runType == "Regular" ? await FindExistingRegularRunAsync(connection, transaction, request, runCode) : null;
        if (existing is not null)
        {
            if (!existing.Status.Equals("Failed", StringComparison.OrdinalIgnoreCase))
                return null;
            throw new PayRunAttemptConflictException(existing.Id, existing.Status);
        }
        var validationIssues = ValidatePayRunInputs(0, request, runType, employees.Where(employee => includedEmployeeIds.Contains(employee.Id)).ToList(), attendance, setupJson);
        if (runType == "Regular")
        {
            var employmentError = await EmployeeAttendanceEligibility.ValidateMonthlyWithOptionalPresenceAsync(connection, transaction, request.ClientId, request.PayPeriod,
                employees.Where(employee => includedEmployeeIds.Contains(employee.Id)).Select(employee => {
                    var entry = attendance.GetValueOrDefault(employee.Id);
                    var days = AttendanceWorkingDays(entry, request.TotalWorkingDays);
                    return (employee.Id, entry is null ? (decimal?)days : ClampKnownPresence(entry.PresentDays, entry.ActualCycleDays ?? days), entry is null ? (decimal)days : NativePayableUnits(entry, days));
                }));
            if (employmentError is not null) validationIssues.Add(Issue(0, null, "", "Employment dates", "Critical", "Payroll Validation", employmentError, true));
        }
        var hasBlockingIssues = validationIssues.Any(issue => issue.IsBlocking);
        var processingError = hasBlockingIssues ? Trunc(string.Join(" ", validationIssues.Where(issue => issue.IsBlocking).Take(3).Select(issue => issue.Message)), 1000) : "";
        var payRunId = (int)await connection.ExecuteScalarAsync<long>(@"
INSERT INTO payruns (ClientId, ClientName, PayPeriod, RunCode, AttendancePolicyBatchId, RunType, RunName, Reason, PayDate, TotalWorkingDays, Status, ProcessingError) VALUES (@ClientId, @ClientName, @PayPeriod, @RunCode, @AttendancePolicyBatchId, @RunType, @RunName, @Reason, @PayDate, @TotalWorkingDays, @Status, @ProcessingError);
SELECT LAST_INSERT_ID();", new { request.ClientId, ClientName = client.Name, request.PayPeriod, RunCode = runCode, AttendancePolicyBatchId = request.AttendancePolicyBatchId, RunType = runType, RunName = runName, Reason = request.Reason.Trim(), PayDate = request.PayDate.ToDateTime(TimeOnly.MinValue), request.TotalWorkingDays, Status = hasBlockingIssues ? "Failed" : "Draft", ProcessingError = processingError }, transaction);
        if (periodBonus is not null || request.StatutoryBonusSnapshot is not null || DefaultPayrollAttendanceScope.IsSelected(request.ClientId, request.AttendancePolicyBatchId))
            await connection.ExecuteAsync("UPDATE payruns SET RequestJson=@Request WHERE Id=@Id", new { Request = JsonSerializer.Serialize(request), Id = payRunId }, transaction);
        validationIssues.ForEach(issue => issue.PayRunId = payRunId);
        await WriteValidationIssuesAsync(connection, transaction, validationIssues);
        await WritePipelineStepLogsAsync(connection, transaction, payRunId, performedBy, validationIssues);
        if (hasBlockingIssues)
        {
            await transaction.CommitAsync();
            return await GetAsync(payRunId);
        }

        var currencyContext = await BeginCurrencyProcessingAsync(connection, transaction, payRunId, request, runType,
            setupJson, employees.Where(employee => includedEmployeeIds.Contains(employee.Id)).ToList(), attendance);
        foreach (var employee in employees.Where(employee => includedEmployeeIds.Contains(employee.Id)))
        {
            var attendanceRow = attendance.GetValueOrDefault(employee.Id);
            var employeeWorkingDays = runType == "Off Cycle" ? request.TotalWorkingDays : AttendanceWorkingDays(attendanceRow, request.TotalWorkingDays);
            decimal? presentDays = runType == "Off Cycle" ? 0 : attendanceRow is null ? employeeWorkingDays : ClampKnownPresence(attendanceRow.PresentDays, attendanceRow.ActualCycleDays ?? employeeWorkingDays);
            var payableDays = runType == "Off Cycle" ? 0 : attendanceRow is null ? employeeWorkingDays : NativePayableUnits(attendanceRow, employeeWorkingDays);
            employee.AttendancePolicySnapshot = attendanceRow?.PolicySnapshot;
            employee.Overtime = attendanceRow?.Overtime;
            employee.AllowPayableAbovePayrollDays = attendanceRow?.AllowPayableAbovePayrollDays == true;
            employee.PayableOnlyAttendance = attendanceRow?.PayableOnlyEvidence;
            var employeeAdjustments = adjustmentByEmployee.GetValueOrDefault(employee.Id) ?? [];
            List<PayrollSimulationLine>? currencyTrace = currencyContext is null ? null : [];
            List<object>? currencyTaxInputs = currencyContext is null ? null : [];
            var row = currencyTrace is null
                ? BuildEmployeeForPeriod(payRunId, employee, setupJson, request.PayPeriod, employeeWorkingDays, presentDays, payableDays, employeeAdjustments, 0, 0, -1, false, periodBonus: periodBonus)
                : BuildEmployeeWithCurrencyTrace(payRunId, employee, setupJson, request.PayPeriod, employeeWorkingDays, presentDays, payableDays, employeeAdjustments, 0, 0, -1, false, currencyTrace, periodBonus: periodBonus);
            if (runType == "Regular")
            {
                var projectedTds = await CalculateMonthlyTdsAsync(connection, transaction, employee, row, request.PayPeriod,
                    recordInputs: currencyTaxInputs is null ? null : currencyTaxInputs.Add, setupJson: setupJson, paymentDate: request.PayDate.ToDateTime(TimeOnly.MinValue));
                if (projectedTds.Calculated)
                {
                    currencyTrace?.Clear();
                    row = currencyTrace is null
                        ? BuildEmployeeForPeriod(payRunId, employee, setupJson, request.PayPeriod, employeeWorkingDays, presentDays, payableDays, employeeAdjustments, 0, 0, projectedTds.Amount, false, projectedTds.ComponentCode, periodBonus)
                        : BuildEmployeeWithCurrencyTrace(payRunId, employee, setupJson, request.PayPeriod, employeeWorkingDays, presentDays, payableDays, employeeAdjustments, 0, 0, projectedTds.Amount, false, currencyTrace, projectedTds.ComponentCode, periodBonus);
                    row = WithSourceTdsEvidence(row, projectedTds);
                }
            }
            await SaveEmployeeAsync(connection, transaction, row);
            if (currencyContext is null) await WriteCalculationTracesAsync(connection, transaction, row, employeeWorkingDays);
            else
            {
                var captured = await ReviewCurrencyProcessingRowAsync(connection, transaction, currencyContext, employee, row,
                    employeeWorkingDays, presentDays, payableDays, employeeAdjustments, currencyTaxInputs!, currencyTrace!);
                await WriteCurrencyCalculationTracesAsync(connection, transaction, row, employeeWorkingDays, currencyContext, captured);
            }
        }
        if (adjustments.Count > 0)
        {
            await connection.ExecuteAsync("UPDATE payrolladjustments SET Status = 'Applied', PayRunId = @PayRunId WHERE Id IN @Ids", new { PayRunId = payRunId, Ids = adjustments.Select(item => item.Id).ToArray() }, transaction);
            await SyncExpenseClaimPayrollStatusAsync(connection, transaction, payRunId, "Applied");
        }

        await RefreshTotalsAsync(connection, transaction, payRunId);
        await WriteReconciliationResultsAsync(connection, transaction, payRunId);
        await FinishCurrencyProcessingAsync(connection, transaction, payRunId, currencyContext);
        await transaction.CommitAsync();
        return await GetAsync(payRunId);
    }

    public async Task<PayRun?> CreateFailedAttemptAsync(CreatePayRunRequest request, string performedBy, Exception exception)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var client = await connection.QueryFirstOrDefaultAsync<Client>("SELECT * FROM clients WHERE Id = @Id", new { Id = request.ClientId }, transaction);
        if (client is null) return null;
        var runType = string.Equals(request.RunType, "Off Cycle", StringComparison.OrdinalIgnoreCase) ? "Off Cycle" : "Regular";
        request.AttendancePolicyBatchId = await ResolveAttendancePolicyBatchIdAsync(connection, transaction, request);
        var runCode = runType == "Regular" ? RegularRunCode(request) : $"OFF-FAILED-{DateTime.UtcNow:yyyyMMddHHmmss}";
        var runName = string.IsNullOrWhiteSpace(request.RunName) ? $"{runType} payroll" : request.RunName.Trim();
        if (runType == "Regular")
        {
            var existing = await FindExistingRegularRunAsync(connection, transaction, request, runCode);
            if (existing is not null)
            {
                if (!existing.Status.Equals("Failed", StringComparison.OrdinalIgnoreCase))
                    return await GetAsync(existing.Id);
                throw new PayRunAttemptConflictException(existing.Id, existing.Status);
            }
        }
        var payRunId = (int)await connection.ExecuteScalarAsync<long>(@"
INSERT INTO payruns (ClientId, ClientName, PayPeriod, RunCode, AttendancePolicyBatchId, RunType, RunName, Reason, PayDate, TotalWorkingDays, Status, ProcessingError) VALUES (@ClientId, @ClientName, @PayPeriod, @RunCode, @AttendancePolicyBatchId, @RunType, @RunName, @Reason, @PayDate, @TotalWorkingDays, 'Failed', @ProcessingError);
SELECT LAST_INSERT_ID();", new { request.ClientId, ClientName = client.Name, request.PayPeriod, RunCode = runCode, AttendancePolicyBatchId = request.AttendancePolicyBatchId, RunType = runType, RunName = runName, Reason = FirstText(request.Reason, "Payroll engine exception").Trim(), PayDate = request.PayDate.ToDateTime(TimeOnly.MinValue), request.TotalWorkingDays, ProcessingError = Trunc(exception.Message, 1000) }, transaction);
        if (request.BonusComponentId.HasValue || request.StatutoryBonusSnapshot is not null)
            await connection.ExecuteAsync("UPDATE payruns SET RequestJson=@Request WHERE Id=@Id", new { Request = JsonSerializer.Serialize(request), Id = payRunId }, transaction);
        var issue = Issue(payRunId, null, "", "Run", "Critical", "Payroll Validation", exception.Message, true);
        issue.IssueType = "Exception";
        issue.DataJson = JsonSerializer.Serialize(new { exception = exception.GetType().Name, stackTrace = Trunc(exception.StackTrace, 6000) });
        await WriteValidationIssuesAsync(connection, transaction, [issue]);
        await WritePipelineStepLogsAsync(connection, transaction, payRunId, performedBy, [issue]);
        await transaction.CommitAsync();
        return await GetAsync(payRunId);
    }

    private async Task<PayRun?> ProcessExistingAsync(int payRunId, CreatePayRunRequest request, string performedBy, bool preserveQueuedEvidence = false)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        var failedRetry = await HasFailedRetryProofAsync(connection, payRunId);
        await using var transaction = failedRetry || preserveQueuedEvidence && request.AdjustmentIds.Count>0
            ? await connection.BeginTransactionAsync(System.Data.IsolationLevel.Serializable) : await connection.BeginTransactionAsync();
        var payRun = await connection.QueryFirstOrDefaultAsync<PayRun>("SELECT * FROM payruns WHERE Id=@PayRunId AND Status='Processing' FOR UPDATE", new { PayRunId = payRunId }, transaction);
        if (payRun is null) return null;
        RequireStoredDefaultRegularScope(payRun, request);
        if (failedRetry) await RequireFailedRetryScopeAsync(connection, transaction, payRun, request);
        // Explicitly queued draft/failed attempts can calculate a new snapshot. Approved and paid runs cannot enter this path.
        if (!preserveQueuedEvidence)
            await connection.ExecuteAsync("DELETE FROM tax_computation_snapshots WHERE pay_run_id=@PayRunId", new { PayRunId = payRunId }, transaction);
        var client = await connection.QueryFirstOrDefaultAsync<Client>("SELECT * FROM clients WHERE Id = @Id AND IsActive = TRUE FOR UPDATE", new { Id = request.ClientId }, transaction);
        if (client is null)
        {
            if (preserveQueuedEvidence) throw new SelectedPayRunConflictException("The client became inactive before calculation. No payroll lines were saved.");
            return null;
        }
        if (!preserveQueuedEvidence) await ClearPayRunDetailsAsync(connection, transaction, payRunId);
        var reviewedEmployeeIds = request.IncludedEmployeeIds.ToArray();

        var runType = string.Equals(request.RunType, "Off Cycle", StringComparison.OrdinalIgnoreCase) ? "Off Cycle" : "Regular";
        var setupJson = ApplyStatutoryBonusSnapshot(await PayrollDataTableStore.GetSetupJsonAsync(connection, transaction, request.ClientId, request.PayPeriod), request.StatutoryBonusSnapshot);
        var periodBonus = ResolvePeriodBonus(request.BonusComponentId, runType, setupJson);
        var employmentEligibility = runType == "Regular" ? EmployeeEmploymentRules.EligibleInPolicyCycle("e", "@PayPeriod") : EmployeeEmploymentRules.EligibleInMonth("e", "@PayPeriod");
        var employees = (await connection.QueryAsync<PayRunSourceEmployee>("SELECT e.*, c.Name AS ClientName, COALESCE(w.State,'') AS WorkState FROM employees e LEFT JOIN clients c ON c.Id = e.ClientId LEFT JOIN worklocations w ON w.Id = e.WorkLocationId WHERE " + employmentEligibility + " AND e.ClientId=@ClientId ORDER BY e.FirstName,e.LastName FOR UPDATE", new { request.ClientId, request.PayPeriod }, transaction)).ToList();
        var attendance = (await GetPayRunAttendanceAsync(connection, transaction, request.ClientId, request.PayPeriod,
            usePolicyDivisor: runType == "Regular", includeOvertime: runType == "Regular")).ToDictionary(row => row.EmployeeId);
        foreach(var employee in employees)
            if(attendance.TryGetValue(employee.Id,out var input))employee.PayableOnlyAttendance=input.PayableOnlyEvidence;
        var selectedAdjustmentIds = request.AdjustmentIds.Distinct().ToArray();
        SelectedAdjustmentState? selectedAdjustmentState=null;
        List<PayrollAdjustment> adjustments;
        if(preserveQueuedEvidence)
        {
            // The claim transaction has committed. Re-lock and re-prove source and
            // business snapshots here, inside the calculation/output transaction.
            selectedAdjustmentState=await ReadSelectedAdjustmentsAsync(connection,transaction,request,true,true);
            RequireSelectedAdjustmentState(selectedAdjustmentState);
            adjustments=selectedAdjustmentState.Rows;
        }
        else adjustments=await GetApplicableAdjustmentsAsync(connection, transaction, request.ClientId, request.PayPeriod, runType, selectedAdjustmentIds);
        var requestedIncludedIds = request.IncludedEmployeeIds.Distinct().ToHashSet();
        var includedEmployeeIds = runType == "Off Cycle"
            ? request.IncludedEmployeeIds.Concat(adjustments.Select(item => item.EmployeeId)).Distinct().ToHashSet()
            : requestedIncludedIds.Count > 0 ? employees.Where(employee => requestedIncludedIds.Contains(employee.Id)).Select(employee => employee.Id).ToHashSet() : employees.Select(employee => employee.Id).Except(request.ExcludedEmployeeIds).ToHashSet();
        if (runType == "Regular")
        {
            includedEmployeeIds = await NormalizeRegularEmployeeScopeAsync(connection, transaction, request, employees, payRunId);
            await AttendanceApprovalStore.RequireApprovedAsync(connection, transaction, request.ClientId, request.PayPeriod, includedEmployeeIds);
            if (preserveQueuedEvidence) RequireUnchangedSelectedScope(request, includedEmployeeIds, reviewedEmployeeIds);
        }
        else includedEmployeeIds = await ReadPayrollEligibleIdsAsync(connection, transaction, request, includedEmployeeIds, offCycle: true);
        await LoadEmployeeTablesAsync(connection, transaction, employees.Where(e => includedEmployeeIds.Contains(e.Id)).ToList(), request.PayPeriod);
        adjustments = adjustments.Where(item => includedEmployeeIds.Contains(item.EmployeeId)).ToList();
        var adjustmentByEmployee = adjustments.GroupBy(item => item.EmployeeId).ToDictionary(group => group.Key, group => group.ToList());
        if (runType == "Regular")
            await LoadStatutoryPolicyPeriodsAsync(connection, transaction, employees.Where(employee => includedEmployeeIds.Contains(employee.Id)).ToList(), request.PayPeriod, setupJson, usePolicyCycle: true);
        var validationIssues = ValidatePayRunInputs(payRunId, request, runType, employees.Where(employee => includedEmployeeIds.Contains(employee.Id)).ToList(), attendance, setupJson);
        if (runType == "Off Cycle" && includedEmployeeIds.Count == 0)
            validationIssues.Add(Issue(payRunId, null, "", "Run", "Critical", "Payroll Validation", "Off-cycle payroll needs an active employee with a positive CTC.", true));
        if (runType == "Regular" && includedEmployeeIds.Count == 0)
            validationIssues.Add(Issue(payRunId, null, "", "Run", "Critical", "Payroll Validation", "No active employees with a positive CTC remain eligible for this payroll run.", true));
        if (runType == "Regular")
        {
            var employmentError = await EmployeeAttendanceEligibility.ValidateMonthlyWithOptionalPresenceAsync(connection, transaction, request.ClientId, request.PayPeriod,
                employees.Where(employee => includedEmployeeIds.Contains(employee.Id)).Select(employee => {
                    var entry = attendance.GetValueOrDefault(employee.Id);
                    var days = AttendanceWorkingDays(entry, request.TotalWorkingDays);
                    return (employee.Id, entry is null ? (decimal?)days : ClampKnownPresence(entry.PresentDays, entry.ActualCycleDays ?? days), entry is null ? (decimal)days : NativePayableUnits(entry, days));
                }));
            if (employmentError is not null) validationIssues.Add(Issue(payRunId, null, "", "Employment dates", "Critical", "Payroll Validation", employmentError, true));
        }
        var hasBlockingIssues = validationIssues.Any(issue => issue.IsBlocking);
        await WriteValidationIssuesAsync(connection, transaction, validationIssues);
        await WritePipelineStepLogsAsync(connection, transaction, payRunId, performedBy, validationIssues);
        if (hasBlockingIssues)
        {
            await connection.ExecuteAsync("UPDATE payruns SET Status='Failed', ProcessingCompletedAt=UTC_TIMESTAMP(), ProcessingError=@Error WHERE Id=@PayRunId", new { PayRunId = payRunId, Error = Trunc(string.Join(" ", validationIssues.Where(issue => issue.IsBlocking).Take(3).Select(issue => issue.Message)), 1000) }, transaction);
            await transaction.CommitAsync();
            return await GetAsync(payRunId);
        }

        var currencyContext = await BeginCurrencyProcessingAsync(connection, transaction, payRunId, request, runType,
            setupJson, employees.Where(employee => includedEmployeeIds.Contains(employee.Id)).ToList(), attendance);
        foreach (var employee in employees.Where(employee => includedEmployeeIds.Contains(employee.Id)))
        {
            var attendanceRow = attendance.GetValueOrDefault(employee.Id);
            var employeeWorkingDays = runType == "Off Cycle" ? request.TotalWorkingDays : AttendanceWorkingDays(attendanceRow, request.TotalWorkingDays);
            decimal? presentDays = runType == "Off Cycle" ? 0 : attendanceRow is null ? employeeWorkingDays : ClampKnownPresence(attendanceRow.PresentDays, attendanceRow.ActualCycleDays ?? employeeWorkingDays);
            var payableDays = runType == "Off Cycle" ? 0 : attendanceRow is null ? employeeWorkingDays : NativePayableUnits(attendanceRow, employeeWorkingDays);
            employee.AttendancePolicySnapshot = attendanceRow?.PolicySnapshot;
            employee.Overtime = attendanceRow?.Overtime;
            employee.AllowPayableAbovePayrollDays = attendanceRow?.AllowPayableAbovePayrollDays == true;
            employee.PayableOnlyAttendance = attendanceRow?.PayableOnlyEvidence;
            var employeeAdjustments = adjustmentByEmployee.GetValueOrDefault(employee.Id) ?? [];
            List<PayrollSimulationLine>? currencyTrace = currencyContext is null ? null : [];
            List<object>? currencyTaxInputs = currencyContext is null ? null : [];
            var row = currencyTrace is null
                ? BuildEmployeeForPeriod(payRunId, employee, setupJson, request.PayPeriod, employeeWorkingDays, presentDays, payableDays, employeeAdjustments, 0, 0, -1, false, periodBonus: periodBonus)
                : BuildEmployeeWithCurrencyTrace(payRunId, employee, setupJson, request.PayPeriod, employeeWorkingDays, presentDays, payableDays, employeeAdjustments, 0, 0, -1, false, currencyTrace, periodBonus: periodBonus);
            if (runType == "Regular")
            {
                var projectedTds = await CalculateMonthlyTdsAsync(connection, transaction, employee, row, request.PayPeriod,
                    recordInputs: currencyTaxInputs is null ? null : currencyTaxInputs.Add, setupJson: setupJson, paymentDate: request.PayDate.ToDateTime(TimeOnly.MinValue));
                if (projectedTds.Calculated)
                {
                    currencyTrace?.Clear();
                    row = currencyTrace is null
                        ? BuildEmployeeForPeriod(payRunId, employee, setupJson, request.PayPeriod, employeeWorkingDays, presentDays, payableDays, employeeAdjustments, 0, 0, projectedTds.Amount, false, projectedTds.ComponentCode, periodBonus)
                        : BuildEmployeeWithCurrencyTrace(payRunId, employee, setupJson, request.PayPeriod, employeeWorkingDays, presentDays, payableDays, employeeAdjustments, 0, 0, projectedTds.Amount, false, currencyTrace, projectedTds.ComponentCode, periodBonus);
                    row = WithSourceTdsEvidence(row, projectedTds);
                }
            }
            await SaveEmployeeAsync(connection, transaction, row);
            if (currencyContext is null) await WriteCalculationTracesAsync(connection, transaction, row, employeeWorkingDays);
            else
            {
                var captured = await ReviewCurrencyProcessingRowAsync(connection, transaction, currencyContext, employee, row,
                    employeeWorkingDays, presentDays, payableDays, employeeAdjustments, currencyTaxInputs!, currencyTrace!);
                await WriteCurrencyCalculationTracesAsync(connection, transaction, row, employeeWorkingDays, currencyContext, captured);
            }
        }
        if (adjustments.Count > 0)
        {
            if(preserveQueuedEvidence) await ApplySelectedAdjustmentsAsync(connection,transaction,payRunId,request,selectedAdjustmentState!);
            else
            {
                await connection.ExecuteAsync("UPDATE payrolladjustments SET Status = 'Applied', PayRunId = @PayRunId WHERE Id IN @Ids", new { PayRunId = payRunId, Ids = adjustments.Select(item => item.Id).ToArray() }, transaction);
                await SyncExpenseClaimPayrollStatusAsync(connection, transaction, payRunId, "Applied");
            }
        }
        await RefreshTotalsAsync(connection, transaction, payRunId);
        await WriteReconciliationResultsAsync(connection, transaction, payRunId);
        await connection.ExecuteAsync("UPDATE payruns SET Status='Draft', ProcessingCompletedAt=UTC_TIMESTAMP(), ProcessingError='' WHERE Id=@PayRunId", new { PayRunId = payRunId }, transaction);
        await FinishCurrencyProcessingAsync(connection, transaction, payRunId, currencyContext);
        await transaction.CommitAsync();
        return await GetAsync(payRunId);
    }

    public async Task<PayRunEmployee?> UpdateEmployeeAsync(int payRunId, int employeeId, UpdatePayRunEmployeeRequest request)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var payRun = await connection.QueryFirstOrDefaultAsync<PayRun>("SELECT * FROM payruns WHERE Id = @Id FOR UPDATE", new { Id = payRunId }, transaction);
        if (payRun is null || payRun.Status != "Draft")
            return null;
        var savedDetails = await connection.ExecuteScalarAsync<string?>("SELECT CAST(DetailsJson AS CHAR) FROM payrunemployees WHERE PayRunId=@PayRunId AND EmployeeId=@EmployeeId AND ClientId=@ClientId", new { PayRunId = payRunId, EmployeeId = employeeId, payRun.ClientId }, transaction);
        if (savedDetails is null) return null;
        if(HasUnknownPresenceSnapshot(savedDetails))
            throw new InvalidOperationException("This draft retains unknown actual presence from reviewed payable-only source attendance. Record actual attendance and use a reviewed payroll calculation; the payroll editor cannot replace unknown presence with zero or payable days.");
        if (HasPfPolicySnapshot(savedDetails) || HasAttendancePolicySnapshot(savedDetails))
            throw new InvalidOperationException("This payroll employee has a frozen effective policy calculation. Direct attendance/amount edits would discard its dated snapshot; use a new reviewed payroll calculation instead.");
        var employee = await connection.QueryFirstOrDefaultAsync<PayRunSourceEmployee>("SELECT e.*, c.Name AS ClientName, COALESCE(w.State,'') AS WorkState FROM employees e LEFT JOIN clients c ON c.Id = e.ClientId LEFT JOIN worklocations w ON w.Id = e.WorkLocationId WHERE e.Id = @Id AND e.ClientId=@ClientId", new { Id = employeeId, payRun.ClientId }, transaction);
        if (employee is null)
            return null;
        using var savedInputs = JsonDocument.Parse(savedDetails);
        if (savedInputs.RootElement.ValueKind == JsonValueKind.Array)
            employee.Overtime = savedInputs.RootElement.EnumerateArray()
                .Where(line => line.TryGetProperty("overtime", out _))
                .Select(line => line.GetProperty("overtime").Deserialize<PayrollOvertime>()).FirstOrDefault();
        await LoadEmployeeTablesAsync(connection, transaction, [employee], payRun.PayPeriod);
        var setupJson = await PayrollDataTableStore.GetSetupJsonAsync(connection, transaction, payRun.ClientId, payRun.PayPeriod);
        if (payRun.RunType == "Regular")
        {
            await LoadStatutoryPolicyPeriodsAsync(connection, transaction, [employee], payRun.PayPeriod, setupJson, usePolicyCycle: true);
            if (employee.PfPolicyPeriod is not null)
                throw new InvalidOperationException("An effective PF policy applies to this employee. Use Recalculate to review the current PF and attendance before saving.");
        }
        setupJson = ApplyStatutoryBonusSnapshot(setupJson, ReadStatutoryBonusSnapshot(payRun.RequestJson));
        var periodBonus = ResolvePeriodBonus(SavedPeriodBonusComponentId(payRun.RequestJson), payRun.RunType, setupJson);
        var adjustments = (await connection.QueryAsync<PayrollAdjustment>("SELECT * FROM payrolladjustments WHERE PayRunId=@PayRunId AND EmployeeId=@EmployeeId AND ClientId=@ClientId AND Status='Applied'", new { PayRunId = payRunId, EmployeeId = employeeId, payRun.ClientId }, transaction)).ToList();
        if (request.IsSkipped && adjustments.Count > 0)
            throw new InvalidOperationException("This employee has applied adjustments. Recreate the draft with the correct employee selection before excluding them.");
        var payrollDays = await SavedEmployeePayrollDivisorAsync(connection, transaction, payRun.Id, employeeId, payRun.TotalWorkingDays);
        var presentDays = Math.Clamp(request.PresentDays, 0, payrollDays);
        var employmentError = await EmployeeAttendanceEligibility.ValidateMonthlyAsync(connection, transaction, payRun.ClientId, payRun.PayPeriod, [(employeeId, presentDays, presentDays)]);
        if (employmentError is not null) throw new InvalidOperationException(employmentError);
        var tds = Math.Max(0, request.ManualTds);
        await connection.ExecuteAsync("DELETE FROM tax_computation_snapshots WHERE pay_run_id=@PayRunId AND employee_id=@EmployeeId", new { PayRunId = payRunId, EmployeeId = employeeId }, transaction);
        // The editor sends aggregate one-time amounts; keep linked adjustments and apply only the difference as a manual amount.
        var manualEarnings = Math.Max(0, request.OneTimeEarnings) - adjustments.Where(IsCashAdjustmentEarning).Sum(item => item.Amount)
            - (periodBonus is null ? 0 : SavedPeriodBonusAmount(savedDetails));
        var manualDeductions = Math.Max(0, request.OneTimeDeductions) - adjustments.Where(IsDeduction).Sum(item => item.Amount);
        if (manualEarnings < 0 || manualDeductions < 0)
            throw new InvalidOperationException("One-time totals cannot be lower than linked approved adjustments. Correct the adjustment through a new payroll calculation.");
        var row = BuildEmployeeForPeriod(payRunId, employee, setupJson, payRun.PayPeriod, payrollDays, presentDays, presentDays, adjustments, manualEarnings, manualDeductions, tds > 0 ? tds : -1, request.IsSkipped, periodBonus: periodBonus);
        if (!request.IsSkipped && tds == 0 && payRun.RunType == "Regular")
        {
            var projectedTds = await CalculateMonthlyTdsAsync(connection, transaction, employee, row, payRun.PayPeriod, setupJson: setupJson, paymentDate: payRun.PayDate);
            tds = projectedTds.Amount;
            if (projectedTds.Calculated)
            {
                row = BuildEmployeeForPeriod(payRunId, employee, setupJson, payRun.PayPeriod, payrollDays, presentDays, presentDays, adjustments, manualEarnings, manualDeductions, tds, false, projectedTds.ComponentCode, periodBonus);
                row = WithSourceTdsEvidence(row, projectedTds);
            }
        }
        await SaveEmployeeAsync(connection, transaction, row);
        await connection.ExecuteAsync("DELETE FROM payroll_calculation_traces WHERE PayRunId=@PayRunId AND EmployeeId=@EmployeeId", new { PayRunId = payRunId, EmployeeId = employeeId }, transaction);
        await WriteCalculationTracesAsync(connection, transaction, row, payrollDays);
        await RefreshTotalsAsync(connection, transaction, payRunId);
        await WriteReconciliationResultsAsync(connection, transaction, payRunId);
        await transaction.CommitAsync();
        return row;
    }

    public async Task<IEnumerable<PayrollAdjustment>> GetAdjustmentsAsync(int? clientId, string? payPeriod, string? status)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        return await connection.QueryAsync<PayrollAdjustment>(@"
SELECT a.*, CONCAT(e.FirstName, ' ', e.LastName) AS EmployeeName, e.EmployeeCode
FROM payrolladjustments a
JOIN employees e ON e.Id = a.EmployeeId
WHERE (@ClientId IS NULL OR a.ClientId = @ClientId)
  AND (@PayPeriod IS NULL OR a.PayPeriod = @PayPeriod)
  AND (@Status IS NULL OR a.Status = @Status)
ORDER BY a.PayPeriod DESC, a.CreatedAt DESC;", new { ClientId = clientId, PayPeriod = string.IsNullOrWhiteSpace(payPeriod) ? null : payPeriod, Status = string.IsNullOrWhiteSpace(status) ? null : status });
    }

    public async Task<PayrollAdjustment?> SaveAdjustmentAsync(PayrollAdjustment adjustment)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var saved = await SaveAdjustmentAsync(connection, transaction, adjustment);
        if (saved is not null) await transaction.CommitAsync();
        return saved;
    }

    public async Task<IReadOnlyList<PayrollAdjustment>?> SaveBulkAdjustmentsAsync(BulkPayrollAdjustmentRequest request)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var saved = new List<PayrollAdjustment>();
        foreach (var employeeId in request.EmployeeIds.Distinct().Order())
        {
            var template = request.Adjustment;
            var adjustment = new PayrollAdjustment
            {
                ClientId = request.ClientId, EmployeeId = employeeId, PayPeriod = template.PayPeriod,
                ComponentId = template.ComponentId, ComponentCode = template.ComponentCode, ComponentName = template.ComponentName,
                AdjustmentType = template.AdjustmentType, PayRunType = template.PayRunType, Amount = template.Amount,
                ReasonCode = template.ReasonCode, Notes = template.Notes, Taxable = template.Taxable
            };
            if (await SaveAdjustmentAsync(connection, transaction, adjustment) is null) return null;
            saved.Add(adjustment);
        }
        await transaction.CommitAsync();
        return saved;
    }

    internal static async Task<PayrollAdjustment?> SaveAdjustmentAsync(
        MySqlConnection connection, MySqlTransaction transaction, PayrollAdjustment adjustment)
    {
        var employee = await connection.QueryFirstOrDefaultAsync<Employee>("SELECT e.* FROM employees e WHERE e.Id=@Id AND e.ClientId=@ClientId AND " + EmployeeEmploymentRules.EligibleInMonth("e", "@PayPeriod"), new { Id = adjustment.EmployeeId, adjustment.ClientId, adjustment.PayPeriod }, transaction);
        if (employee is null || adjustment.Amount <= 0 || string.IsNullOrWhiteSpace(adjustment.PayPeriod)) return null;
        adjustment.EmployeeName = $"{employee.FirstName} {employee.LastName}".Trim();
        adjustment.EmployeeCode = employee.EmployeeCode;
        adjustment.AdjustmentType = NormalizeAdjustmentType(adjustment.AdjustmentType);
        adjustment.PayRunType = string.Equals(adjustment.PayRunType, "Off Cycle", StringComparison.OrdinalIgnoreCase) ? "Off Cycle" : "Regular";
        adjustment.Status = string.IsNullOrWhiteSpace(adjustment.Status) ? "Approved" : adjustment.Status;
        if (adjustment.Id == 0)
        {
            var id = (int)await connection.ExecuteScalarAsync<long>(@"
INSERT INTO payrolladjustments (ClientId, EmployeeId, EmployeeName, EmployeeCode, ComponentId, ComponentCode, ComponentName, AdjustmentType, Amount, PayPeriod, PayRunType, ReasonCode, TravelAdvanceId, Notes, Taxable, Status)
VALUES (@ClientId, @EmployeeId, @EmployeeName, @EmployeeCode, @ComponentId, @ComponentCode, @ComponentName, @AdjustmentType, @Amount, @PayPeriod, @PayRunType, @ReasonCode, @TravelAdvanceId, @Notes, @Taxable, @Status);
SELECT LAST_INSERT_ID();", adjustment, transaction);
            adjustment.Id = id;
        }
        else
        {
            var rows = await connection.ExecuteAsync(@"
UPDATE payrolladjustments SET ClientId=@ClientId, EmployeeId=@EmployeeId, EmployeeName=@EmployeeName, EmployeeCode=@EmployeeCode, ComponentId=@ComponentId, ComponentCode=@ComponentCode, ComponentName=@ComponentName, AdjustmentType=@AdjustmentType, Amount=@Amount, PayPeriod=@PayPeriod, PayRunType=@PayRunType, ReasonCode=@ReasonCode, Notes=@Notes, Taxable=@Taxable, Status=@Status
WHERE Id=@Id AND ClientId=@ClientId AND TravelAdvanceId IS NULL AND Status != 'Applied';", adjustment, transaction);
            if (rows == 0) return null;
        }
        return adjustment;
    }

    public async Task<bool> CancelAdjustmentAsync(int id, int? userId = null)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var source = await connection.ExecuteScalarAsync<long?>(
            "SELECT TravelAdvanceId FROM payrolladjustments WHERE Id=@Id", new { Id = id }, transaction);
        var advance = source.HasValue
            ? await connection.QuerySingleOrDefaultAsync<EssTravelAdvance>(
                "SELECT * FROM ess_travel_advances WHERE Id=@Id FOR UPDATE", new { Id = source.Value }, transaction)
            : null;
        if (source.HasValue && advance is null) return false;
        var row = await connection.QuerySingleOrDefaultAsync<PayrollAdjustment>(
            "SELECT * FROM payrolladjustments WHERE Id=@Id FOR UPDATE", new { Id = id }, transaction);
        if (row is null || row.Status == "Applied" || row.PayRunId.HasValue) return false;
        if (row.Status == "Cancelled") return true;
        await connection.ExecuteAsync("UPDATE payrolladjustments SET Status='Cancelled' WHERE Id=@Id", new { Id = id }, transaction);
        if (advance is not null)
        {
            var remaining = advance.RecoverableAmount - row.Amount;
            if (remaining < 0) return false;
            var status = remaining > 0 ? "Recoverable" : advance.SettledAmount > 0 ? "Partially Settled"
                : advance.PaidAmount < advance.ApprovedAmount ? "Partially Paid" : "Paid";
            await connection.ExecuteAsync(
                "UPDATE ess_travel_advances SET RecoverableAmount=@Remaining,Status=@Status WHERE Id=@Id",
                new { advance.Id, Remaining = remaining, Status = status }, transaction);
            await EssMssRepository.AuditTravelAdvanceAsync(connection, transaction, advance.Id, "Payroll Recovery Cancelled",
                row.Amount, $"Payroll adjustment #{id}", userId);
        }
        await transaction.CommitAsync();
        return true;
    }

    public async Task<PayRun?> SubmitForApprovalAsync(int id)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var status = await connection.ExecuteScalarAsync<string?>("SELECT Status FROM payruns WHERE Id=@Id FOR UPDATE", new { Id = id }, transaction);
        if (status != "Draft") return null;
        await RequireAttendanceApprovalForRunAsync(connection, transaction, id);
        await EnsureReconciledAsync(connection, transaction, id);
        var rows = await connection.ExecuteAsync("UPDATE payruns SET Status = 'Pending Approval' WHERE Id = @Id AND Status = 'Draft'", new { Id = id }, transaction);
        await transaction.CommitAsync();
        return rows == 1 ? await GetAsync(id) : null;
    }

    public async Task<PayRun?> ApproveAsync(int id)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var status = await connection.ExecuteScalarAsync<string?>("SELECT Status FROM payruns WHERE Id=@Id FOR UPDATE", new { Id = id }, transaction);
        if (status != "Pending Approval") return null;
        await RequireAttendanceApprovalForRunAsync(connection, transaction, id);
        await EnsureReconciledAsync(connection, transaction, id);
        var rows = await connection.ExecuteAsync("UPDATE payruns SET Status = 'Approved' WHERE Id = @Id AND Status='Pending Approval'", new { Id = id }, transaction);
        await transaction.CommitAsync();
        return rows == 1 ? await GetAsync(id) : null;
    }

    public async Task<bool> DeleteAsync(int id, int actorId)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var run = await connection.QuerySingleOrDefaultAsync<PayRun>("SELECT * FROM payruns WHERE Id=@Id FOR UPDATE", new { Id = id }, transaction);
        if (run is null || !CanHardDeletePayrollStatus(run.Status)) return false;
        var payment = await connection.QueryFirstOrDefaultAsync<int?>("""
            SELECT Id FROM payrunemployees WHERE PayRunId=@Id
                AND (COALESCE(PaymentStatus,'') NOT IN ('','Pending') OR PaymentDate IS NOT NULL)
            LIMIT 1
            """, new { Id = id }, transaction);
        if (payment.HasValue) return false;
        await RemovePayRunAsync(connection, transaction, run, actorId, "deleted");
        await transaction.CommitAsync();
        return true;
    }

    public async Task<PayRun?> RecallAsync(int id)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        var rows = await connection.ExecuteAsync(@"UPDATE payruns SET Status = 'Draft' WHERE Id = @Id AND Status IN ('Approved', 'Pending Approval') AND NOT EXISTS (SELECT 1 FROM payrunemployees WHERE PayRunId = @Id AND PaymentStatus = 'Paid')", new { Id = id });
        return rows == 1 ? await GetAsync(id) : null;
    }

    public async Task<PayRun?> RecordPaymentsAsync(int id, RecordPaymentRequest request)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        await using var transaction = await connection.BeginTransactionAsync();
        var payRun = await connection.QueryFirstOrDefaultAsync<PayRun>("SELECT * FROM payruns WHERE Id = @Id FOR UPDATE", new { Id = id }, transaction);
        if (payRun is null || payRun.Status is not ("Approved" or "Partially Paid")) return null;
        if (request.PaymentDate == default) throw new InvalidOperationException("Enter the actual salary payment date.");
        var employeeIds = request.EmployeeIds.Distinct().ToArray();
        if (employeeIds.Length == 0)
            employeeIds = (await connection.QueryAsync<int>("SELECT EmployeeId FROM payrunemployees WHERE PayRunId = @Id AND IsSkipped = FALSE AND PaymentStatus != 'Paid'", new { Id = id }, transaction)).ToArray();
        if (employeeIds.Length == 0) return null;
        var actualDate = request.PaymentDate.ToDateTime(TimeOnly.MinValue);
        if (!SalaryTaxCalculation.SameWithholdingMonth(payRun.PayDate, actualDate) && await connection.ExecuteScalarAsync<bool>("""
            SELECT EXISTS(SELECT 1 FROM payrunemployees p JOIN tax_computation_snapshots s
             ON s.pay_run_id=p.PayRunId AND s.employee_id=p.EmployeeId AND s.client_id=p.ClientId
            WHERE p.PayRunId=@Id AND p.IsSkipped=FALSE AND p.PaymentStatus<>'Paid' AND p.EmployeeId IN @EmployeeIds
              AND (JSON_EXTRACT(s.snapshot_json,'$.request.PaymentDate') IS NOT NULL OR s.financial_year<>@TaxYear))
            """, new { Id=id, EmployeeIds=employeeIds, TaxYear=SalaryTaxCalculation.TaxYear(actualDate) }, transaction))
            throw new InvalidOperationException("The payment month differs from the month used for salary TDS. Recalculate and approve payroll with the actual payment month before recording these payments.");
        var updated = await connection.ExecuteAsync("UPDATE payrunemployees SET PaymentStatus = 'Paid', PaymentDate = @PaymentDate WHERE PayRunId = @Id AND IsSkipped = FALSE AND PaymentStatus <> 'Paid' AND EmployeeId IN @EmployeeIds", new { Id = id, PaymentDate = actualDate, EmployeeIds = employeeIds }, transaction);
        if (updated == 0) return null;
        await SyncExpenseClaimPayrollStatusAsync(connection, transaction, id, "Paid", employeeIds);
        var pending = await connection.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM payrunemployees WHERE PayRunId = @Id AND IsSkipped = FALSE AND PaymentStatus != 'Paid'", new { Id = id }, transaction);
        await connection.ExecuteAsync("UPDATE payruns SET Status = @Status WHERE Id = @Id", new { Id = id, Status = pending == 0 ? "Paid" : "Partially Paid" }, transaction);
        await transaction.CommitAsync();
        return await GetAsync(id);
    }

    public async Task<int?> GetAdjustmentClientIdAsync(int id)
    {
        await using var connection = CreateConnection();
        await connection.OpenAsync();
        return await connection.ExecuteScalarAsync<int?>("SELECT ClientId FROM payrolladjustments WHERE Id=@Id", new { Id = id });
    }

    private static PayRunEmployee BuildEmployee(int payRunId, PayRunSourceEmployee employee, string setupJson, string payPeriod,
        int totalWorkingDays, decimal? presentDays, decimal payableDays, IEnumerable<PayrollAdjustment> adjustments,
        decimal manualOneTimeEarnings, decimal manualOneTimeDeductions, decimal manualTds, bool isSkipped, string tdsComponentCode = "TDS")
        => BuildEmployeeForPeriod(payRunId, employee, setupJson, payPeriod, totalWorkingDays, presentDays, payableDays,
            adjustments, manualOneTimeEarnings, manualOneTimeDeductions, manualTds, isSkipped, tdsComponentCode);

    private static PayRunEmployee BuildEmployeeForPeriod(int payRunId, PayRunSourceEmployee employee, string setupJson, string payPeriod,
        int totalWorkingDays, decimal? presentDays, decimal payableDays, IEnumerable<PayrollAdjustment> adjustments,
        decimal manualOneTimeEarnings, decimal manualOneTimeDeductions, decimal manualTds, bool isSkipped,
        string tdsComponentCode = "TDS", PayrollComponent? periodBonus = null)
        => BuildEmployeeCore(payRunId, employee, setupJson, payPeriod, totalWorkingDays, presentDays, payableDays,
            adjustments, manualOneTimeEarnings, manualOneTimeDeductions, manualTds, isSkipped, tdsComponentCode, null, periodBonus);

    private static PayRunEmployee BuildEmployeeWithCurrencyTrace(int payRunId, PayRunSourceEmployee employee, string setupJson,
        string payPeriod, int totalWorkingDays, decimal? presentDays, decimal payableDays, IEnumerable<PayrollAdjustment> adjustments,
        decimal manualOneTimeEarnings, decimal manualOneTimeDeductions, decimal manualTds, bool isSkipped,
        List<PayrollSimulationLine> nativeTrace, string tdsComponentCode = "TDS", PayrollComponent? periodBonus = null)
        => BuildEmployeeCore(payRunId, employee, setupJson, payPeriod, totalWorkingDays, presentDays, payableDays,
            adjustments, manualOneTimeEarnings, manualOneTimeDeductions, manualTds, isSkipped, tdsComponentCode, nativeTrace, periodBonus);

    private sealed class GrossNeededException : Exception { }

    private sealed class GrossBasis(decimal? amount, int precision = 2)
    {
        public decimal? Amount { get; } = amount;
        public int Precision { get; } = precision;
        public bool Deferred { get; set; }
        public decimal Required => Amount ?? throw new GrossNeededException();
    }

    // Most templates finish in the first pass. A formula reading final gross must
    // reconcile to the very same currency-rounded earnings shown on the payslip.
    private static T WithGrossEarnings<T>(Func<GrossBasis, T> calculate, Func<T, decimal> earnings,
        List<PayrollSimulationLine>? trace)
    {
        var initialTraceCount = trace?.Count ?? 0;
        T Run(GrossBasis basis)
        {
            if (trace is not null && trace.Count > initialTraceCount)
                trace.RemoveRange(initialTraceCount, trace.Count - initialTraceCount);
            return calculate(basis);
        }
        try
        {
            var first = new GrossBasis(null);
            var initial = Run(first);
            if (!first.Deferred) return initial;
            // When only deductions or benefits read GROSS the earnings are already
            // known. Evaluate those formulas only at the actual earned amount.
            var amount = earnings(initial);
            var final = Run(new GrossBasis(amount));
            if (earnings(final) == amount) return final;
        }
        catch (GrossNeededException) { }

        const string unresolved = "GROSS depends on its own earnings. Define an independent earnings amount or balance Other Allowance against an independently calculated salary target.";
        decimal Reconcile(decimal guess, int precision = 2)
        {
            for (var attempt = 0; attempt < 128; attempt++)
            {
                var next = earnings(Run(new GrossBasis(guess, precision)));
                if (next == guess) return guess;
                guess = next;
            }
            throw new InvalidOperationException(unresolved);
        }

        var low = Reconcile(0.01m);
        var high = Reconcile(Math.Max(100000m, low * 2 + 1));
        if (high != low)
        {
            // Line-by-line currency rounding can produce several fixed points
            // around one salary. Provisional sub-paisa calculations distinguish
            // that case from two different targets. All posted lines still use paisa.
            var lowerTarget = decimal.Round(Reconcile(low, 6), 2);
            var upperTarget = decimal.Round(Reconcile(high, 6), 2);
            var min = Math.Min(low, high);
            var max = Math.Max(low, high);
            if (lowerTarget != upperTarget || lowerTarget < min || lowerTarget > max) throw new InvalidOperationException(unresolved);
            low = Reconcile(lowerTarget);
            if (low < min || low > max) throw new InvalidOperationException(unresolved);
        }
        return Run(new GrossBasis(low));
    }

    private static decimal StructureGross(IEnumerable<CalculatedPayrollComponent> rows, int days, decimal payable)
        => rows.Where(row => IsPayableEarningCategory(row.Component.Category)).Sum(row => row.EarnedOverride
            ?? (row.DailyRate is decimal rate ? decimal.Round(rate * payable, 2)
                : row.Component.ProRata && days > 0 ? decimal.Round(row.Monthly * payable / days, 2) : row.Monthly));

    private static PayRunEmployee BuildEmployeeCore(int payRunId, PayRunSourceEmployee employee, string setupJson, string payPeriod,
        int totalWorkingDays, decimal? presentDays, decimal payableDays, IEnumerable<PayrollAdjustment> adjustments,
        decimal manualOneTimeEarnings, decimal manualOneTimeDeductions, decimal manualTds, bool isSkipped,
        string tdsComponentCode, List<PayrollSimulationLine>? nativeTrace, PayrollComponent? periodBonus,
        GrossBasis? grossBasis = null)
    {
        if (grossBasis is null)
        {
            var entries = adjustments as IReadOnlyList<PayrollAdjustment> ?? adjustments.ToList();
            return WithGrossEarnings(basis => BuildEmployeeCore(payRunId, employee, setupJson, payPeriod, totalWorkingDays,
                presentDays, payableDays, entries, manualOneTimeEarnings, manualOneTimeDeductions, manualTds, isSkipped,
                tdsComponentCode, nativeTrace, periodBonus, basis), row => row.GrossPay + row.OneTimeEarnings, nativeTrace);
        }
        if (employee.LocationParts is { } locationPeriod && locationPeriod.PayPeriod != payPeriod)
            throw new InvalidOperationException("Location attendance allocations belong to another payroll period.");
        if (employee.ReviewedProfessionalTax is { Version: 2 } reviewedPeriod)
            ReviewedPeriodProfessionalTax.RequireControl(reviewedPeriod, employee.ClientId, employee.Id, payPeriod);
        if(!presentDays.HasValue&&employee.PayableOnlyAttendance?.PayPeriod!=payPeriod&&employee.ReportedPendingSeed?.PayPeriod!=payPeriod)
            throw new InvalidOperationException("Unknown actual presence requires reviewed payable-only attendance for this exact payroll period.");
        var setup = ReadPayrollSetup(setupJson);
        employee.PfExcluded = EmployeePfCoverage.IsExcluded(employee.PersonalJson);
        if (employee.PfExcluded) employee.PfPolicyPeriod = null;
        var salary = CalculateConfiguredSalary(employee, setup, payPeriod, totalWorkingDays, presentDays, payableDays, nativeTrace, grossBasis);
        var excludedStatutoryIds = ExcludedStatutoryIds(salary.Select(row => row.Component).ToArray(), employee.PersonalJson);
        var excludedTypes = setup.Components.Where(component => excludedStatutoryIds.Contains(component.Id))
            .Select(component => component.StatutoryType).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var excludedPt = excludedTypes.Contains("Professional Tax") || EmployeeStatutorySelections.Excluded(employee.PersonalJson).Contains("PT");
        var excludedTds = salary.Any(row => excludedStatutoryIds.Contains(row.Component.Id)
            && IsTaxDeduction(row.Component.Code, row.Component.StatutoryType, tdsComponentCode));
        if (excludedTds) manualTds = -1;
        var reviewedPt = excludedPt ? null : employee.ReviewedProfessionalTax;
        var replaceTds = manualTds >= 0;
        var salaryDeductionCodes = salary.Where(row => IsDeductionCategory(row.Component.Category) && (row.EarnedOverride ?? row.Monthly) > 0).Select(row => row.Component.Code).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var salaryDeductionStatutoryTypes = salary.Where(row => IsDeductionCategory(row.Component.Category) && (row.EarnedOverride ?? row.Monthly) > 0 && !string.IsNullOrWhiteSpace(row.Component.StatutoryType)).Select(row => row.Component.StatutoryType).ToHashSet(StringComparer.OrdinalIgnoreCase);
        if (employee.SalaryInputTemplateId is not null)
            foreach (var line in salary.Where(row => IsDeductionCategory(row.Component.Category)))
            {
                // Current template lines own explicit zero as well as positive
                // deductions; legacy personal defaults cannot restore old pay.
                salaryDeductionCodes.Add(line.Component.Code);
                if (!string.IsNullOrWhiteSpace(line.Component.StatutoryType) && !line.Component.StatutoryType.Equals("None", StringComparison.OrdinalIgnoreCase))
                    salaryDeductionStatutoryTypes.Add(line.Component.StatutoryType);
            }
        var combinedLevy = AuthoritativeCombinedLevy(employee,salary);
        var factor = totalWorkingDays == 0 || isSkipped ? 0 : (decimal)payableDays / totalWorkingDays;
        var lines = new List<object>();
        // Keep the managed assignment chosen for this run. The employee's current location can change later.
        if (!isSkipped && employee.LocationParts is { ManagedRules: true, Parts.Count: > 1 } managed)
        {
            // A days split has no calculation reference. Use the matching Master site only for slip presentation.
            var referenceId = managed.ReferenceAssignmentId;
            if (referenceId is null && employee.MonthlySplit is not null)
                referenceId = managed.Parts.SingleOrDefault(p => p.WorkLocationId == employee.WorkLocationId)?.AssignmentId;
            if (!string.IsNullOrWhiteSpace(referenceId))
                lines.Add(PayrollLocationPayslipProjection.ReferenceLine(referenceId));
        }
        if (employee.MonthlySplit is not null && !isSkipped)
            lines.Add(new { Id = "MONTHLY_SPLIT", Name = "Monthly split by work location", Category = "Summary",
                monthlyAmount = 0, amount = 0, monthlySplit = employee.MonthlySplit });
        if (reviewedPt is not null)
            lines.Add(new { Id = "REVIEWED_PT_INPUT", Name = "Reviewed period Professional Tax amount", Category = "Summary",
                monthlyAmount = 0, amount = 0, reviewedProfessionalTax = reviewedPt });
        if (!presentDays.HasValue && employee.ReportedPendingSeed is not null)
            lines.Add(new { Id="ATTENDANCE_INPUT",Name="Proposed closed-source payable seed; no native monthly row saved yet",Category="Summary",
                monthlyAmount=0,amount=0,ProRata=false,actualPresentDays=(decimal?)null,payableDays,payrollDays=totalWorkingDays,
                sourceType="ProposedClosedReportedSourceSeed",proposedNativeInput=employee.ReportedPendingSeed.PendingNativeInput });
        else if (!presentDays.HasValue)
            lines.Add(new { Id="ATTENDANCE_INPUT",Name="Reviewed payable-only source; actual presence not supplied",Category="Summary",
                monthlyAmount=0,amount=0,ProRata=false,actualPresentDays=(decimal?)null,payableDays,payrollDays=totalWorkingDays,
                sourceType=SourcePayableAttendance.SourceType,sourceEvidence=employee.PayableOnlyAttendance });
        else if (employee.AllowPayableAbovePayrollDays && payableDays > totalWorkingDays)
            lines.Add(new { Id="ATTENDANCE_INPUT",Name="Extra payable days allowed by attendance policy",Category="Summary",
                monthlyAmount=0,amount=0,ProRata=false,actualPresentDays=presentDays,payableDays,payrollDays=totalWorkingDays,
                sourceType="MonthlyPolicy",clientId=employee.ClientId,employeeId=employee.Id,payPeriod });
        decimal monthlyGross = 0, grossPay = 0, deductions = 0, totalTds = 0, taxableMonthly = 0, taxableEarned = 0;
        var taxableComponents = new List<object>();
        var esicCoveredInPeriod = false;

        foreach (var row in salary)
        {
            if (row.Component.Id == setup.StatutoryBonusId)
            {
                nativeTrace?.RemoveAll(line => line.ComponentId == row.Component.Id);
                continue;
            }
            var isTds = IsTaxDeduction(row.Component.Code, row.Component.StatutoryType, tdsComponentCode);
            if (replaceTds && IsDeductionCategory(row.Component.Category) && isTds)
            {
                nativeTrace?.RemoveAll(line => line.Code == row.Component.Code);
                continue;
            }
            var amount = isSkipped ? 0 : PayrollEarnedAmount(row, factor, payableDays);
            if ((row.LocationParts is null || employee.MonthlySplit is not null) && employee.Overtime is { Hours: > 0 } overtime && row.Component.Category == "Earning" && UsesOvertimeHours(row.Component.Formula))
                lines.Add(new { Id = row.Component.Code, row.Component.Name, row.Component.Category, row.Component.ComponentRole, row.Component.StatutoryType,
                    monthlyAmount = row.Monthly, amount, ProRata = false, units = overtime.Hours, unit = "Hour", overtime });
            else if (row.LocationParts is not null)
                lines.Add(new { Id = row.Component.Code, row.Component.Name, row.Component.Category, row.Component.ComponentRole, row.Component.StatutoryType, monthlyAmount = row.Monthly, amount, ProRata = false, locationParts = row.LocationParts });
            else if (row.DailyRate is decimal dailyRate)
                lines.Add(new { Id = row.Component.Code, row.Component.Name, row.Component.Category, row.Component.ComponentRole, row.Component.StatutoryType, monthlyAmount = row.Monthly, amount, ProRata = false, rate = dailyRate, units = isSkipped ? 0 : payableDays, unit = "Day" });
            else if (row.PfPolicy is null)
                lines.Add(new { Id = row.Component.Code, row.Component.Name, row.Component.Category, row.Component.ComponentRole, row.Component.StatutoryType, monthlyAmount = row.Monthly, amount, row.Component.ProRata });
            else
                lines.Add(new { Id = row.Component.Code, row.Component.Name, row.Component.Category, row.Component.ComponentRole, row.Component.StatutoryType, monthlyAmount = row.Monthly, amount, row.Component.ProRata, pfPolicy = row.PfPolicy });
            if (!isSkipped && row.EsicCovered == true)
                esicCoveredInPeriod = true;
            if (IsDeductionCategory(row.Component.Category))
            {
                deductions += amount;
                if (isTds) totalTds += amount;
            }
            else if (IsPayableEarningCategory(row.Component.Category))
            {
                monthlyGross += row.Monthly;
                grossPay += amount;
                if (row.Component.Taxable)
                {
                    taxableMonthly += row.Monthly;
                    taxableEarned += amount;
                    taxableComponents.Add(new { code = row.Component.Code, monthlyAmount = row.Monthly, amount });
                }
            }
        }

        if (esicCoveredInPeriod)
            lines.Add(new { Id = "ESIC_COVERAGE", Name = "ESIC coverage", Category = "Summary", monthlyAmount = 0, amount = 0, esicCovered = true });
        var seededDeductions = ReadSeededPayrollDeductions(employee);
        if (reviewedPt is not null && seededDeductions.Any(row => row.Code is "PT" or "PT_LWF_WC"))
            throw new InvalidOperationException("A positive seeded PT input conflicts with reviewed period PT. Review the existing evidence; no deduction is silently removed.");
        foreach (var seededDeduction in seededDeductions)
        {
            if ((excludedPt || employee.MonthlySplit is not null) && seededDeduction.Code == "PT") continue;
            if (setup.Esic is { Enabled: true } && IsEmployeeEsic(seededDeduction.Code, "Deduction", seededDeduction.StatutoryType)) continue;
            if (setup.Components.Any(component => excludedStatutoryIds.Contains(component.Id) &&
                (component.Code.Equals(seededDeduction.Code, StringComparison.OrdinalIgnoreCase)
                    || seededDeduction.StatutoryType != "None" && component.StatutoryType == seededDeduction.StatutoryType))) continue;
            if (replaceTds && seededDeduction.StatutoryType == "TDS") continue;
            if (combinedLevy is not null && seededDeduction.Code == "PT")
            {
                lines.Add(new { Id="COMBINED_LEVY_INPUT",Name="Legacy combined deduction replaced by effective salary component",Category="Summary",
                    monthlyAmount=0,amount=0,componentCode=combinedLevy.Component.Code,legacySeededAmount=seededDeduction.Amount });
                continue;
            }
            if (salaryDeductionCodes.Contains(seededDeduction.Code)) continue;
            if (!string.IsNullOrWhiteSpace(seededDeduction.StatutoryType) && salaryDeductionStatutoryTypes.Contains(seededDeduction.StatutoryType)) continue;
            var amount = isSkipped ? 0 : seededDeduction.Amount;
            if (amount <= 0) continue;
            deductions += amount;
            if (seededDeduction.StatutoryType == "TDS") totalTds += amount;
            lines.Add(new { Id = seededDeduction.Code, Name = seededDeduction.Name, Category = "Deduction", ComponentRole = "Statutory Deduction", StatutoryType = seededDeduction.StatutoryType, monthlyAmount = seededDeduction.Amount, amount, ProRata = false });
            AddNativeScalarCurrencyStage(nativeTrace, seededDeduction.Code, seededDeduction.Name, "Deduction", seededDeduction.Amount, amount, "Native saved personal deduction");
        }

        var configuredPt = salary.Any(row => IsDeductionCategory(row.Component.Category) && ReviewedPeriodProfessionalTax.IsPt(row.Component.Code, row.Component.StatutoryType));
        if (excludedPt && !configuredPt && (setup.ProfessionalTax.Enabled || seededDeductions.Any(row => row.Code == "PT")))
            lines.Add(new { Id = "PT", Name = "Professional Tax", Category = "Deduction", ComponentRole = "Statutory Deduction", StatutoryType = "Professional Tax", monthlyAmount = 0, amount = 0, ProRata = false });
        if (reviewedPt is not null && !configuredPt)
        {
            var periodAmount = isSkipped ? 0 : reviewedPt.Amount!.Value;
            deductions += periodAmount;
            lines.Add(new { Id = "PT", Name = "Professional Tax", Category = "Deduction", ComponentRole = "Statutory Deduction", StatutoryType = "Professional Tax",
                monthlyAmount = periodAmount, amount = periodAmount, ProRata = false, reviewedProfessionalTax = reviewedPt });
            AddNativeScalarCurrencyStage(nativeTrace, "PT", "Professional Tax", "Deduction", periodAmount, periodAmount, "Native reviewed period Professional Tax");
        }
        var hasProfessionalTaxLine = configuredPt || reviewedPt is not null || combinedLevy is not null || salaryDeductionCodes.Contains("PT") || salaryDeductionCodes.Contains("PT_LWF_WC") || seededDeductions.Any(row => row.Code.Equals("PT", StringComparison.OrdinalIgnoreCase) || row.Code.Equals("PT_LWF_WC", StringComparison.OrdinalIgnoreCase))
            || employee.LocationParts is not null && salary.Any(row=>IsDeductionCategory(row.Component.Category)
                && (row.Component.StatutoryType.Equals("Professional Tax",StringComparison.OrdinalIgnoreCase)||row.Component.Code is "PT" or "PT_LWF_WC"));
        if(employee.MonthlySplit is null&&employee.LocationParts is not null&&setup.ProfessionalTax.Enabled&&!hasProfessionalTaxLine
            &&employee.LocationParts.Parts.Select(part=>part.WorkState.Trim().ToUpperInvariant()).Distinct().Count()>1)
            throw new InvalidOperationException("Location allocations span different work states. Review an explicit monthly or source-part Professional Tax component instead of choosing one state implicitly.");
        if (!isSkipped && !hasProfessionalTaxLine && !excludedPt && employee.MonthlySplit is null)
        {
            var professionalTax = CalculateProfessionalTax(employee, setup.ProfessionalTax, grossPay, payPeriod);
            if (professionalTax > 0)
            {
                deductions += professionalTax;
                lines.Add(new { Id = "PT", Name = "Professional Tax", Category = "Deduction", ComponentRole = "Statutory Deduction", StatutoryType = "Professional Tax", monthlyAmount = professionalTax, amount = professionalTax, ProRata = false });
                AddNativeScalarCurrencyStage(nativeTrace, "PT", "Professional Tax", "Deduction", professionalTax, professionalTax, "Native statutory policy result");
            }
        }

        var adjustmentRows = adjustments.ToList();
        var oneTimeEarnings = isSkipped ? 0 : manualOneTimeEarnings + adjustmentRows.Where(IsCashAdjustmentEarning).Sum(item => item.Amount);
        var oneTimeDeductions = isSkipped ? 0 : manualOneTimeDeductions + adjustmentRows.Where(IsDeduction).Sum(item => item.Amount);
        if (!isSkipped && periodBonus is not null)
        {
            var bonusBasis = salary.Where(row => row.Component.Id != setup.StatutoryBonusId).ToArray();
            var (bonusAmount, basicAmount, basis) = CalculatePeriodBonus(periodBonus, employee, bonusBasis, adjustmentRows, totalWorkingDays, presentDays, payableDays, factor, grossBasis);
            if (bonusAmount > 0)
            {
                oneTimeEarnings += bonusAmount;
                if (periodBonus.Taxable)
                {
                    taxableEarned += bonusAmount;
                    taxableComponents.Add(new { code = periodBonus.Code, monthlyAmount = 0m, amount = bonusAmount });
                }
                lines.Add(new { Id = periodBonus.Code, periodBonus.Name, periodBonus.Category, monthlyAmount = bonusAmount, amount = bonusAmount, ProRata = false,
                    periodBonus = new { periodBonus.Id, periodBonus.Formula, basis, baseAmount = basicAmount } });
                AddNativeScalarCurrencyStage(nativeTrace, periodBonus.Code, periodBonus.Name, periodBonus.Category,
                    bonusAmount, bonusAmount, "Native calculated period bonus");
            }
        }
        var tds = isSkipped ? 0 : Math.Max(0, manualTds);
        if (tds > 0)
        {
            deductions += tds;
            totalTds += tds;
            var code = FirstText(tdsComponentCode, "TDS").ToUpperInvariant();
            lines.Add(new { Id = code, Name = "Income Tax (TDS)", Category = "Deduction", ComponentRole = "Statutory Deduction", StatutoryType = "TDS", monthlyAmount = tds, amount = tds, ProRata = false });
            AddNativeScalarCurrencyStage(nativeTrace, code, "Income Tax (TDS)", "Deduction", tds, tds, "Native projected period tax result");
        }
        foreach (var group in adjustmentRows.GroupBy(item => new { item.ComponentId, item.ComponentCode, item.ComponentName, Category = NormalizeAdjustmentType(item.AdjustmentType) }))
        {
            var amount = isSkipped ? 0 : group.Sum(item => item.Amount);
            if (amount <= 0) continue;
            lines.Add(new
            {
                Id = string.IsNullOrWhiteSpace(group.Key.ComponentCode) ? $"ADJ_{group.Key.ComponentId}" : group.Key.ComponentCode,
                Name = string.IsNullOrWhiteSpace(group.Key.ComponentName) ? "Payroll adjustment" : group.Key.ComponentName,
                group.Key.Category,
                monthlyAmount = amount,
                amount,
                ProRata = false,
                draftEmployerCost = group.Key.Category == "Benefit"
            });
            AddNativeScalarCurrencyStage(nativeTrace,
                string.IsNullOrWhiteSpace(group.Key.ComponentCode) ? $"ADJ_{group.Key.ComponentId}" : group.Key.ComponentCode,
                string.IsNullOrWhiteSpace(group.Key.ComponentName) ? "Payroll adjustment" : group.Key.ComponentName,
                group.Key.Category, amount, amount, "Native approved period adjustment");
        }

        var net = Math.Max(0, grossPay + oneTimeEarnings - deductions - oneTimeDeductions);
        var taxableAdjustments = adjustmentRows.Where(item => IsCashAdjustmentEarning(item) && item.Taxable).ToArray();
        if (!isSkipped)
            taxableComponents.AddRange(taxableAdjustments.Where(item=>!string.IsNullOrWhiteSpace(item.ComponentCode))
                .Select(item=>(object)new { code=item.ComponentCode,monthlyAmount=0m,amount=item.Amount }));
        lines.Add(new { Id = "TAXABLE_PAY", Name = "Taxable salary basis", Category = "Summary", monthlyAmount = taxableMonthly, amount = isSkipped ? 0 : taxableEarned + manualOneTimeEarnings + taxableAdjustments.Sum(item => item.Amount), ProRata = false, taxableComponents });
        if (employee.AttendancePolicySnapshot is null)
            lines.Add(new { Id = "GROSS_EARNED", Name = "Gross Earned", Category = "Summary", monthlyAmount = monthlyGross, amount = grossPay, ProRata = false });
        else
            lines.Add(new { Id = "GROSS_EARNED", Name = "Gross Earned", Category = "Summary", monthlyAmount = monthlyGross, amount = grossPay, ProRata = false, attendancePolicy = employee.AttendancePolicySnapshot });
        if (employee.SalaryInputTemplateId is not null)
            lines.Add(new { Id = "NET_PAY", Name = "Net Pay", Category = "Summary", monthlyAmount = net, amount = net, ProRata = false, salaryTemplateId = employee.SalaryStructureId });
        else
            lines.Add(new { Id = "NET_PAY", Name = "Net Pay", Category = "Summary", monthlyAmount = net, amount = net, ProRata = false });

        return new PayRunEmployee
        {
            PayRunId = payRunId,
            EmployeeId = employee.Id,
            ClientId = employee.ClientId,
            ClientName = employee.ClientName,
            EmployeeCode = employee.EmployeeCode,
            EmployeeName = $"{employee.FirstName} {employee.LastName}".Trim(),
            Department = employee.Department,
            PresentDays = presentDays,
            PayableDays = isSkipped ? 0 : payableDays,
            MonthlyGross = monthlyGross,
            GrossPay = grossPay,
            StatutoryDeductions = deductions,
            OneTimeEarnings = oneTimeEarnings,
            OneTimeDeductions = oneTimeDeductions,
            ManualTds = totalTds,
            NetPay = net,
            IsSkipped = isSkipped,
            DetailsJson = JsonSerializer.Serialize(lines)
        };
    }

    private static List<CalculatedPayrollComponent> CalculateConfiguredSalary(PayRunSourceEmployee employee, PayrollSetupData setup, string payPeriod, int payrollDays, decimal? presentDays, decimal payableDays, List<PayrollSimulationLine>? trace = null, GrossBasis? grossBasis = null, bool deferProfileSlabs = false)
    {
        if (grossBasis is null)
            return WithGrossEarnings(basis => CalculateConfiguredSalary(employee, setup, payPeriod, payrollDays,
                presentDays, payableDays, trace, basis, deferProfileSlabs), rows => StructureGross(rows, payrollDays, payableDays), trace);
        if (employee.SalaryProfiles is not null)
            return CalculateProfileSalary(employee, setup, payPeriod, payrollDays, presentDays, payableDays, trace, grossBasis);
        if (OvertimeIssue(employee, setup, employee.Overtime) is { } overtimeIssue)
            throw new InvalidOperationException(overtimeIssue);
        ValidateTemplatePolicyLocations(employee);
        if (employee.ManagedLocationContext is not null)
            employee.LocationParts = BuildManagedLocationParts(employee, setup, payrollDays, presentDays, payableDays);
        if (employee.ReviewedProfessionalTax is not null && employee.LocationParts is not null)
            throw new InvalidOperationException("Reviewed period PT cannot replace effective location allocations.");
        if (!presentDays.HasValue) ValidatePayableOnlyCalculation(employee, setup, payrollDays, payableDays);
        ValidateSourcePayableTemplate(employee, setup);
        if (employee.LocationParts is not null)
            return CalculateLocationPartSalary(employee, setup, payrollDays, presentDays!.Value, payableDays, trace, grossBasis);
        if (employee.LocationFormulas.Count > 0) setup = ManagedFormulaSetup(setup, employee.SalaryStructureId, employee.LocationFormulas, employee.PfExcluded);
        var salaryJson = employee.SalaryComponents.Count > 0 ? new Dictionary<string, decimal>(employee.SalaryComponents, StringComparer.OrdinalIgnoreCase) : JsonSerializer.Deserialize<Dictionary<string, decimal>>(employee.SalaryJson, new JsonSerializerOptions { NumberHandling = JsonNumberHandling.AllowReadingFromString }) ?? [];
        if (employee.ReviewedProfessionalTax is not null && (employee.LocationParts is not null || string.IsNullOrWhiteSpace(employee.SalaryStructureId)))
            throw new InvalidOperationException("Reviewed period PT requires one explicit ordinary salary assignment; effective location allocations cannot be replaced.");
        var componentById = setup.Components.ToDictionary(component => component.Id);
        var activeStructures = setup.Structures.Where(item => item.Active).ToList();
        bool MatchesClient(SalaryStructureSetup item) => item.ClientId.Split([';', ',', '|']).Any(value => value.Split(':')[0].Trim() == employee.ClientId.ToString(CultureInfo.InvariantCulture));
        var structure = activeStructures.FirstOrDefault(item => item.Id == employee.SalaryStructureId
            && (MatchesClient(item) || employee.UsesExplicitTemplateInputs && IsSharedSalaryTemplate(item)));
        if (!string.IsNullOrWhiteSpace(employee.SalaryStructureId) && structure is null)
            throw new InvalidOperationException($"{employee.EmployeeCode}: assigned salary template is inactive, missing, or belongs to another client.");
        structure ??= activeStructures.FirstOrDefault(MatchesClient);
        if (structure is not null) structure = EmployeeEarnings(structure, setup.Components, employee.PersonalJson, payPeriod, setup.StatutoryBonusId);
        var assignedIds = structure?.Lines.Select(line => line.ComponentId).ToHashSet(StringComparer.Ordinal);
        var excludedStatutoryIds = ExcludedStatutoryIds(setup.Components.Where(component => assignedIds is not null
            ? assignedIds.Contains(component.Id) : salaryJson.ContainsKey(component.Id) || salaryJson.ContainsKey(component.Code)).ToArray(), employee.PersonalJson);
        if (employee.SalaryInputTemplateId is not null && structure?.Lines.Count is not > 0)
            throw new InvalidOperationException($"{employee.EmployeeCode}: the assigned salary template has no calculation lines.");
        var hasDailyRates = structure?.Lines.Any(line => componentById.TryGetValue(line.ComponentId, out var c)
            && (c.CalculationType == "Daily Rate" || ReferencesWageRate(ComponentFormula(line, c)))) == true;
        if (hasDailyRates && string.IsNullOrWhiteSpace(employee.SalaryStructureId))
            throw new InvalidOperationException($"{employee.EmployeeCode}: explicitly assign a daily-rate salary template before running daily wages. Client fallback must not change the employee's pay basis.");
        var monthlyTarget = employee.SimulationAnnualCtc is decimal whatIfCtc ? decimal.Round(whatIfCtc / 12m, 2) : employee.AnnualCtc > 0 || employee.UsesExplicitTemplateInputs ? decimal.Round(employee.AnnualCtc / 12m, 2) : hasDailyRates ? 0 : FindGrossFromSalaryJson(salaryJson, componentById);
        if (monthlyTarget <= 0 && !employee.SimulationAnnualCtc.HasValue && !employee.UsesExplicitTemplateInputs)
            monthlyTarget = NumberFrom(structure?.AnnualCtc ?? "") / 12m;

        if (structure is not null && structure.Lines.Count > 0 && (monthlyTarget > 0 || hasDailyRates || employee.SimulationAnnualCtc.HasValue || employee.UsesExplicitTemplateInputs))
        {
            if (employee.ReviewedProfessionalTax is { Version: 2, SourceZeroStatutoryColumns: { } zeroColumns })
                foreach (var code in zeroColumns.Keys)
                    if (structure.Lines.Count(line => componentById.TryGetValue(line.ComponentId, out var component)
                            && component.Active && component.Code == code
                            && ReviewedPeriodProfessionalTax.CanReviewSourceZero(component.Category, component.StatutoryType)) != 1)
                        throw new InvalidOperationException("A reviewed source-zero PF/ESIC component is missing, duplicated or changed in the effective template.");
            employee.PfPolicyPeriod = BindRuntimePfMappings(setup.Components, structure, employee.PfPolicyPeriod, employee.PersonalJson);
            var birthday = ResolvePayrollMonths(employee.PayrollDateOfBirth, payPeriod, employee.PersonalJson);
            var overrides = new Dictionary<string, decimal>();
            // Legacy employee salary maps contain calculated values as well as overrides. Compare sequential full-month values, not earned-period values.
            if (ReportedPeriodCalculationContext.IsReported(employee.NamedInputs))
            {
                if (salaryJson.Count != 0)
                    throw new InvalidOperationException("Reported-period templates require exact independent sidecar operands, not legacy calculated salary-map overrides.");
            }
            else if (employee.UsesExplicitTemplateInputs)
            {
                // Bulk salary inputs are keyed values. Derived outputs from older salary maps
                // may still exist for history, but this template owns its formulas.
                foreach (var line in structure.Lines)
                {
                    if (!componentById.TryGetValue(line.ComponentId, out var component) || !component.Active || !IsEmployeeTemplateManualInput(line, component)) continue;
                    if (!TryReadEmployeeTemplateAmount(salaryJson, component.Id, component.Code, out var amount)) continue;
                    overrides[component.Id] = amount ?? throw new InvalidOperationException($"{component.Code}: conflicting saved employee amounts.");
                }
            }
            else CalculateStructureLines(setup.Components, structure, monthlyTarget, 30, 30, 30, employee.PfPolicyPeriod,
                storedAmounts: salaryJson, inferredOverrides: overrides, namedInputs: employee.NamedInputs,
                employeeCategory: employee.PayrollSkillCategory, employeeDesignation: employee.Designation, employmentType: employee.PayrollEmploymentType, excludePf: employee.PfExcluded, statutoryBonusId: setup.StatutoryBonusId, excludedStatutoryIds: excludedStatutoryIds,
                esicPolicy: setup.Esic, esicCoveredEarlier: employee.EsicCoveredEarlier, deferEsicToMonthly: employee.DeferEsicToMonthly, overtime: employee.Overtime, birthday: birthday, grossBasis: grossBasis, wages: employee.Wages, pfFormulaCeiling: employee.PfFormulaCeiling);
            // Unknown presence has been explicitly proved irrelevant to every
            // effective expression above. This unused arithmetic operand is not
            // stored, exposed, or permitted to resolve a PRESENT_DAYS formula.
            var hardship = !UsesHardshipFormula(setup.Components, structure) ? null
                : employee.SplitSiteRate is decimal rate ? new HardshipRateSplit([new(rate, 1)], false, SplitByDays: true)
                : employee.Hardship?.ForLocation(employee.HardshipSite, payableDays, employee.HardshipWhatIf, employee.HardshipProjection);
            return CalculateStructureLines(setup.Components, structure, monthlyTarget, payrollDays, presentDays.GetValueOrDefault(), payableDays, employee.PfPolicyPeriod, overrides, trace: trace,
                reviewedExtraDutyUnits: employee.AllowPayableAbovePayrollDays || employee.PayableOnlyAttendance?.ReviewedExtraDutyUnits == true, reviewedProfessionalTax: employee.ReviewedProfessionalTax?.Amount, namedInputs: employee.NamedInputs,
                reviewedSourceZeroCodes: employee.ReviewedProfessionalTax is { Version: 2, SourceZeroStatutoryColumns: { } zeros } ? zeros.Keys.ToHashSet(StringComparer.Ordinal) : null, locationOperands: employee.LocationOperands,
                locationFormulaIds: employee.LocationFormulas.Keys.ToHashSet(StringComparer.Ordinal), hardship: hardship,
                employeeCategory: employee.PayrollSkillCategory, employeeDesignation: employee.Designation, employmentType: employee.PayrollEmploymentType, excludePf: employee.PfExcluded, statutoryBonusId: setup.StatutoryBonusId, excludedStatutoryIds: excludedStatutoryIds,
                esicPolicy: setup.Esic, esicCoveredEarlier: employee.EsicCoveredEarlier, deferEsicToMonthly: employee.DeferEsicToMonthly, overtime: employee.Overtime, birthday: birthday, grossBasis: grossBasis,
                monthlyPf: employee.MonthlyPfReferences, wages: employee.Wages, deferProfileSlabs: deferProfileSlabs, pfFormulaCeiling: employee.PfFormulaCeiling);
        }
        if (employee.PfPolicyPeriod is not null)
            throw new InvalidOperationException("The published PF policy requires its salary template and a positive monthly salary base.");
        if (setup.Esic is { Enabled: true } && setup.Components.Any(component => IsEsicContribution(component)
            && !excludedStatutoryIds.Contains(component.Id) && (salaryJson.ContainsKey(component.Id) || salaryJson.ContainsKey(component.Code))))
            throw new InvalidOperationException("Assign a salary template containing the saved ESIC wage base before calculating ESIC.");
        if (salaryJson.Keys.Any(key => componentById.TryGetValue(key, out var c) && c.CalculationType == "Daily Rate"))
            throw new InvalidOperationException("Daily-rate pay requires an assigned salary template; a daily rate cannot be treated as a monthly salary.");

        return salaryJson
            .Select(entry => componentById.TryGetValue(entry.Key, out var component)
                ? new CalculatedPayrollComponent(component, employee.PfExcluded && IsPfContribution(component)
                    || component.Id == setup.StatutoryBonusId || excludedStatutoryIds.Contains(component.Id) ? 0 : entry.Value)
                : new CalculatedPayrollComponent(new PayrollComponent(entry.Key, entry.Key, "Component", "Earning", "Regular Earning", "None", "Fixed Amount", "", "", "", true, true, 999, "Fixed Pay"), entry.Value))
            .Where(row => row.Component.Active)
            .OrderBy(row => row.Component.Priority)
            .ToList();
    }

    private static List<SeededPayrollDeduction> ReadSeededPayrollDeductions(PayRunSourceEmployee employee)
    {
        var rows = new List<SeededPayrollDeduction>();
        if (employee.HasPersonalDetails)
        {
            if (employee.EsicEmployee > 0) rows.Add(new SeededPayrollDeduction("ESIC", "Employee ESIC", employee.EsicEmployee, "ESI Employee"));
            if (employee.PtLwfWorkmenComp > 0) rows.Add(new SeededPayrollDeduction("PT", "Professional Tax", employee.PtLwfWorkmenComp, "Professional Tax"));
            if (employee.Tds > 0) rows.Add(new SeededPayrollDeduction("TDS", "TDS", employee.Tds, "TDS"));
            if (employee.Recovery > 0) rows.Add(new SeededPayrollDeduction("RECOVERY", "Recovery", employee.Recovery, "None"));
            return rows;
        }
        var personalJson = employee.PersonalJson;
        if (string.IsNullOrWhiteSpace(personalJson)) return rows;
        try
        {
            using var document = JsonDocument.Parse(personalJson);
            var root = document.RootElement;
            var esic = NumberFrom(Text(root, "esicEmployee"));
            var ptLwfWorkmen = NumberFrom(Text(root, "ptLwfWorkmenComp"));
            var tds = NumberFrom(Text(root, "tds"));
            var recovery = NumberFrom(Text(root, "recovery"));
            if (esic > 0) rows.Add(new SeededPayrollDeduction("ESIC", "Employee ESIC", esic, "ESI Employee"));
            if (ptLwfWorkmen > 0) rows.Add(new SeededPayrollDeduction("PT", "Professional Tax", ptLwfWorkmen, "Professional Tax"));
            if (tds > 0) rows.Add(new SeededPayrollDeduction("TDS", "TDS", tds, "TDS"));
            if (recovery > 0) rows.Add(new SeededPayrollDeduction("RECOVERY", "Recovery", recovery, "None"));
        }
        catch
        {
        }
        return rows;
    }

    private static PfPolicyPeriod? BindRuntimePfMappings(List<PayrollComponent> components, SalaryStructureSetup structure, PfPolicyPeriod? period, string? personalJson)
    {
        if (period is null) return null;
        foreach (var version in period.Versions)
        {
            var basePriority = int.MinValue;
            foreach (var baseCode in version.BaseComponentCode.Split('+'))
            {
                var baseComponent = components.SingleOrDefault(c => c.Active && c.Code.Equals(baseCode, StringComparison.OrdinalIgnoreCase) && c.Category == "Earning");
                var baseLine = baseComponent is null ? null : structure.Lines.FirstOrDefault(l => l.ComponentId == baseComponent.Id);
                if (baseComponent is null || baseLine is null) throw new InvalidOperationException("A published PF policy monthly base was removed or deactivated. Review the policy before payroll.");
                var baseProRata = NullableBool(baseLine.ProRataOverride) ?? baseComponent.ProRata;
                var baseFormula = FirstText(baseLine.Formula, baseLine.Value, baseComponent.Formula, baseComponent.Value);
                if ((!baseProRata && baseLine.EmployeeProration is null && baseComponent.CalculationType != "Daily Rate") || baseFormula.Contains("PAYABLE_DAYS", StringComparison.OrdinalIgnoreCase) || baseFormula.Contains("PRESENT_DAYS", StringComparison.OrdinalIgnoreCase) || baseFormula.Contains("_EARNED", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("A published PF monthly base now uses incompatible proration. Review the policy before payroll.");
                basePriority = Math.Max(basePriority, baseComponent.Priority);
            }
            foreach (var rule in version.Contributions)
            {
                var component = components.SingleOrDefault(c => c.Id == rule.ComponentId && c.Active);
                if (component is null || !structure.Lines.Any(l => l.ComponentId == rule.ComponentId) || component.Code != rule.ComponentCode || component.StatutoryType != rule.StatutoryType || component.Priority <= basePriority
                    || rule.StatutoryType == "PF Employee" && component.Category != "Deduction" || rule.StatutoryType == "PF Employer" && component.Category != "Benefit")
                    throw new InvalidOperationException("A published PF component mapping was removed, reclassified or reordered. Review the policy before payroll.");
            }
        }

        // Never mutate a policy shared by other employees or revision previews.
        var employeeCap = EmployeePfCoverage.Capping(personalJson);
        period = ResolveGlobalPfSplit(period, employeeCap);
        if (employeeCap is null && period.Versions.All(version => version.ClientId == 0)) return period;
        var enabled = employeeCap ?? structure.PfCappingEnabled;
        PfContributionRule BindCap(PfContributionRule rule)
        {
            if (rule.StatutoryType is not ("PF Employee" or "PF Employer")) return rule;
            var line = structure.Lines.First(l => l.ComponentId == rule.ComponentId);
            var component = components.First(c => c.Id == rule.ComponentId);
            return ParsePfFormula(ComponentFormula(line, component)) is { } parsed
                ? rule with { MonthlyWageCeiling = TemplatePfCeiling(enabled, parsed.Cap, rule.GlobalWageCeiling ?? rule.MonthlyWageCeiling), RoundToDigits = parsed.Digits ?? TemplateDigits(MoneyPrecision(line, component)) }
                : enabled == false ? rule with { MonthlyWageCeiling = null } : rule;
        }
        return period with { Versions = period.Versions.Select(version => version with
        {
            Contributions = version.Contributions.Select(BindCap).ToList()
        }).ToList() };
    }

    public static List<PayrollReviewAmount> PreviewAdvisorTemplate(PayrollReviewSnapshot snapshot, int payrollDays, decimal payableDays)
    {
        if (payrollDays is < 1 or > 31 || payableDays < 0 || payableDays > payrollDays) throw new InvalidOperationException("Invalid simulation days.");
        var components = snapshot.Components.Select(c => new PayrollComponent(c.Id, c.Code, c.Code, c.Category, c.ComponentRole, c.StatutoryType,
            c.CalculationType, c.Value, c.Formula, c.BaseComponent, c.ProRata, c.Active, c.Priority, c.PayType, c.Taxable)).ToList();
        var structure = new SalaryStructureSetup("draft-review", snapshot.ClientId.ToString(CultureInfo.InvariantCulture), snapshot.AnnualCtc.ToString(CultureInfo.InvariantCulture),
            snapshot.Lines.Select(l => new SalaryStructureLine(l.ComponentId, l.Value, l.CalculationType, l.Formula, l.BaseComponent, l.ProRataOverride, l.RoundingMode ?? "")).ToList(), true);
        // Same arithmetic as payroll, without employees, persisted results, tax projection or dated PF policy application.
        return CalculateStructureLines(components, structure, decimal.Round(snapshot.AnnualCtc / 12m, 2), payrollDays, payableDays, payableDays)
            .Select(r => new PayrollReviewAmount(r.Component.Code, r.Component.Category, r.Monthly,
                r.EarnedOverride ?? (r.DailyRate is decimal rate ? decimal.Round(rate * payableDays, 2) : r.Component.ProRata ? decimal.Round(r.Monthly * payableDays / payrollDays, 2) : r.Monthly))).ToList();
    }

    private static bool IsPfContribution(PayrollComponent component) =>
        IsPfContribution(component.Code, component.Category, component.StatutoryType);

    internal static bool IsPfContribution(string code, string category, string statutoryType) => statutoryType is "PF Employee" or "PF Employer"
        || IsDeductionCategory(category) && (code is "PF" or "EPF")
        || category == "Benefit" && (code is "EPF_ER" or "PF_ER" or "EPF_ADMIN" or "PF_ADMIN" or "EPF_EDLI" or "EDLI");

    private static bool MonthlyPfReference(string token, PayrollComponent component) =>
        token.EndsWith("_MONTHLY", StringComparison.OrdinalIgnoreCase) && IsPfContribution(component);

    private static PfPolicyPeriod? FullMonthPfPeriod(PfPolicyPeriod? period, int divisor)
    {
        if (period is null || period.Versions.Count <= 1) return period;
        if ((period.PreviewPayableByVersion?.Sum() ?? period.Days.Sum(day => day.PayableValue)) == divisor) return period;
        // Reuse the same effective-date split as a full-pay preview. Never guess attendance at a policy cutoff.
        return ApplyPfPreviewAttendance(new(), period with { Days = [] }, divisor, divisor, null);
    }

    private static List<CalculatedPayrollComponent> CalculateStructureLines(List<PayrollComponent> components, SalaryStructureSetup structure, decimal monthlyTarget, int payrollDays, decimal presentDays, decimal payableDays, PfPolicyPeriod? pfPeriod = null, Dictionary<string, decimal>? overrides = null, Dictionary<string, decimal>? storedAmounts = null, Dictionary<string, decimal>? inferredOverrides = null, List<PayrollSimulationLine>? trace = null, bool reviewedExtraDutyUnits = false, decimal? reviewedProfessionalTax = null, NamedFormulaInputContext? namedInputs = null, IReadOnlySet<string>? reviewedSourceZeroCodes = null, IReadOnlyDictionary<string, decimal>? locationOperands = null, IReadOnlySet<string>? locationFormulaIds = null, HardshipRateSplit? hardship = null, string? employeeCategory = null, bool excludePf = false, string? statutoryBonusId = null, IReadOnlySet<string>? excludedStatutoryIds = null,
        EsicPolicy? esicPolicy = null, bool esicCoveredEarlier = false, bool deferEsicToMonthly = false, PayrollOvertime? overtime = null, PayrollMonths birthday = default,
        GrossBasis? grossBasis = null, IReadOnlyDictionary<string, decimal>? monthlyPf = null, string? employeeDesignation = null, string? employmentType = null, CategoryWages? wages = null, bool deferProfileSlabs = false, decimal? pfFormulaCeiling = null)
    {
        if (grossBasis is null)
            return WithGrossEarnings(basis => CalculateStructureLines(components, structure, monthlyTarget, payrollDays,
                presentDays, payableDays, pfPeriod, overrides, storedAmounts, inferredOverrides, trace, reviewedExtraDutyUnits,
                reviewedProfessionalTax, namedInputs, reviewedSourceZeroCodes, locationOperands, locationFormulaIds, hardship,
                employeeCategory, excludePf, statutoryBonusId, excludedStatutoryIds, esicPolicy, esicCoveredEarlier,
                deferEsicToMonthly, overtime, birthday, basis, monthlyPf, employeeDesignation, employmentType, wages, deferProfileSlabs, pfFormulaCeiling), rows => StructureGross(rows, payrollDays, payableDays), trace);
        if (hardship is not null && !UsesHardshipFormula(components, structure)) hardship = null;
        if (excludePf) pfPeriod = null;
        var mappedPfIds = pfPeriod?.Versions.SelectMany(version => version.Contributions).Select(rule => rule.ComponentId).ToHashSet(StringComparer.Ordinal);
        string EffectiveFormula(SalaryStructureLine line, PayrollComponent component)
        {
            var formula = ComponentFormula(line, component);
            return mappedPfIds?.Contains(component.Id) == true ? PfFormulaWithoutLegacyFixedGuard(formula) : formula;
        }
        decimal defaultHardshipRate = 0;
        var componentById = components.ToDictionary(component => component.Id);
        var values = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase);
        values["OT_HOURS"] = overtime?.Hours ?? 0;
        values["SHIFT_HOURS"] = overtime?.ShiftHours ?? 0;
        birthday.SetValues(values);
        PfFormulaInputs.Resolve(excludePf, pfFormulaCeiling, pfPeriod).SetValues(values);
        if (locationOperands is not null)
            foreach (var input in locationOperands)
            {
                if (!Regex.IsMatch(input.Key, @"\ALOCATION_[A-Z0-9_]+_(RATE|VALUE)\z") || input.Value < 0 || input.Value > 1_000_000_000m
                    || components.Any(c => c.Code.Equals(input.Key, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException("A location operand has an invalid or conflicting numeric definition.");
                values.Add(input.Key, input.Value);
            }
        if(namedInputs is not null)
        {
            if (ReportedPeriodCalculationContext.IsReported(namedInputs))
                ReportedPeriodCalculationContext.Validate(namedInputs, components.SelectMany(c=>new[]{c.Id,c.Code}), payrollDays, payableDays);
            else ReviewedNamedFormulaInputs.ValidateContext(namedInputs,components.SelectMany(c=>new[]{c.Id,c.Code}));
            foreach(var item in namedInputs.Values) values.Add(item.Key,item.Value);
        }
        var rows = new List<CalculatedPayrollComponent>();

        if (structure.Lines.Any(line => !componentById.TryGetValue(line.ComponentId, out var component) || !component.Active))
            throw new InvalidOperationException($"Salary template {structure.Id} contains an inactive or missing component.");
        if (structure.Lines.Select(line => line.ComponentId).Distinct().Count() != structure.Lines.Count)
            throw new InvalidOperationException($"Salary template {structure.Id} contains duplicate components.");
        if (reviewedProfessionalTax.HasValue && (structure.Lines.Count(line => IsDeductionCategory(componentById[line.ComponentId].Category)
                && ReviewedPeriodProfessionalTax.IsPt(componentById[line.ComponentId].Code, componentById[line.ComponentId].StatutoryType)) > 1
            || structure.Lines.Any(line => componentById[line.ComponentId].Code.Equals("PT_LWF_WC", StringComparison.OrdinalIgnoreCase))))
            throw new InvalidOperationException("Duplicate or mixed PT configuration needs an explicit statutory review.");
        // Older templates classified the cash birthday allowance as an employer benefit.
        // Resolve the effective formula locally without mutating the shared component master.
        var suppressedBirthdays = new HashSet<string>(StringComparer.Ordinal);
        foreach (var line in structure.Lines)
        {
            var item = componentById[line.ComponentId];
            if (item.Category is not ("Earning" or "Benefit") || item.StatutoryType is not ("" or "None")
                || NormalizeCalculationType(FirstText(line.CalculationType, item.CalculationType)) != "Formula") continue;
            var expression = ComponentFormula(line, item);
            if (!IsBirthdayAllowance(expression)) continue;
            if (item.Category == "Benefit") componentById[item.Id] = item with { Category = "Earning" };
            if (birthday.Disabled || birthday.Birth == 0 || birthday.Period == 0) suppressedBirthdays.Add(item.Id);
        }
        var orderedLines = structure.Lines
            .Select((line, index) => new { line, index, component = componentById.GetValueOrDefault(line.ComponentId) })
            .Where(item => item.component is not null && item.component.Active)
            .OrderBy(item => item.component!.Priority)
            .ThenBy(item => item.index).ToList();
        var esicRule = deferEsicToMonthly ? null : ResolveEsicRule(esicPolicy,
            orderedLines.Select(item => item.component!).Where(component => reviewedSourceZeroCodes?.Contains(component.Code) != true),
            excludedStatutoryIds, esicCoveredEarlier,
            component => ComponentFormula(structure.Lines.Single(line => line.ComponentId == component.Id), component), wages?.EsicEligibilityDays);

        // Recompute employee and period formulas, including their dependents, even in legacy salary maps.
        var dynamicLines = new HashSet<string>(StringComparer.Ordinal);
        var needsMonthlyPf = false;
        var grossDependents = new HashSet<string>(StringComparer.Ordinal);
        var priorGrossEarning = false;
        var sorted = new List<SalaryStructureLine>();
        var visiting = new HashSet<string>();
        var visited = new HashSet<string>();
        void Visit(SalaryStructureLine line)
        {
            if (visited.Contains(line.ComponentId)) return;
            var component = componentById[line.ComponentId];
            if (!visiting.Add(line.ComponentId)) throw new InvalidOperationException($"Circular salary formula dependency: {component.Code}.");
            var policyEsic = esicPolicy is { Enabled: true } && IsEsicContribution(component);
            // A previous salary map can contain computed amounts. An exclusion must
            // also invalidate amounts calculated from the old deduction.
            if (excludePf && IsPfContribution(component) || excludedStatutoryIds?.Contains(component.Id) == true)
                dynamicLines.Add(component.Id);
            if (policyEsic && esicRule is not null && excludedStatutoryIds?.Contains(component.Id) != true && reviewedSourceZeroCodes?.Contains(component.Code) != true)
            {
                foreach (var wage in esicRule.WageComponents) Visit(orderedLines.Single(item => item.line.ComponentId == wage.Id).line);
                foreach (var token in FormulaReferences(esicRule.Formula(component)).Where(EmployeeSkillFormula.IsToken))
                    values.TryAdd(token, EmployeeSkillFormula.Value(token, employeeCategory, employeeDesignation, employmentType));
            }
            var type = FirstText(line.CalculationType, component.CalculationType);
            var normalizedType = NormalizeCalculationType(type);
            if (!policyEsic && !(excludePf && IsPfContribution(component)) && component.Id != statutoryBonusId && excludedStatutoryIds?.Contains(component.Id) != true && (normalizedType is "Formula" or "Residual / Balancing"
                || normalizedType == "Daily Rate" && locationFormulaIds?.Contains(component.Id) == true))
            {
                var formula = EffectiveFormula(line, component);
                var references = normalizedType == "Residual / Balancing" && !formula.Contains("SUM", StringComparison.OrdinalIgnoreCase)
                    ? new[] { FirstText(line.BaseComponent, component.BaseComponent, "MONTHLY_CTC").ToUpperInvariant() } : FormulaReferences(formula);
                foreach (var token in references)
                {
                    if (EmployeeSkillFormula.IsToken(token) && !componentById.Values.Any(c => c.Code.Equals(token, StringComparison.OrdinalIgnoreCase)) && namedInputs?.Values.ContainsKey(token) != true)
                    {
                        values.TryAdd(token, EmployeeSkillFormula.Value(token, employeeCategory, employeeDesignation, employmentType));
                        dynamicLines.Add(component.Id);
                        continue;
                    }
                    if (token == "GROSS")
                    {
                        if (grossBasis.Amount is decimal gross) values["GROSS"] = gross;
                        grossDependents.Add(component.Id);
                        dynamicLines.Add(component.Id);
                    }
                    if (token is PayrollValueCatalogue.BirthdayMonth or PayrollValueCatalogue.DobMonth or PayrollValueCatalogue.PayrollMonth
                        or PayrollValueCatalogue.PfIncluded or PayrollValueCatalogue.PfMonthlyCeiling) dynamicLines.Add(component.Id);
                    if (token == PayrollValueCatalogue.WageRate)
                    {
                        dynamicLines.Add(component.Id);
                        if (!values.ContainsKey(token) && wages?.Resolve(payableDays, payrollDays) is decimal rate)
                            values[token] = rate;
                    }
                    if (KnownFormulaTokens.Contains(token) || token == "GROSS_EARNED" || namedInputs?.Values.ContainsKey(token)==true || locationOperands?.ContainsKey(token)==true) continue;
                    var dependency = orderedLines.FirstOrDefault(other => other.component!.Code.Equals(token, StringComparison.OrdinalIgnoreCase) || other.component.Id == token)
                        ?? orderedLines.FirstOrDefault(other => other.component!.Code.Equals(BaseComponentToken(token), StringComparison.OrdinalIgnoreCase) || other.component.Id == BaseComponentToken(token));
                    if (dependency is null) throw new InvalidOperationException($"{component.Code}: reference {token} is not in this salary template.");
                    Visit(dependency.line);
                    if (MonthlyPfReference(token, dependency.component!))
                    {
                        needsMonthlyPf = true;
                        dynamicLines.Add(component.Id);
                    }
                    if (dynamicLines.Contains(dependency.component!.Id)) dynamicLines.Add(component.Id);
                    if (grossDependents.Contains(dependency.component.Id)) grossDependents.Add(component.Id);
                }
            }
            // A balance or prior-earnings total also depends on every earlier earning.
            if (priorGrossEarning && (normalizedType is "Residual / Balancing" or "Slab Based"
                || normalizedType == "Formula" && Regex.IsMatch(EffectiveFormula(line, component),
                    @"\b(?:GROSS_EARNED|EARNINGS_BEFORE_THIS|(?:FIXED|MONTHLY|EARNED)_EARNINGS(?:_BEFORE_THIS)?)\b|SUM\s*\(\s*(?:FIXED\s+)?EARNINGS\b", RegexOptions.IgnoreCase)))
            {
                dynamicLines.Add(component.Id);
                grossDependents.Add(component.Id);
            }
            priorGrossEarning |= grossDependents.Contains(component.Id) && IsPayableEarningCategory(component.Category);
            visiting.Remove(line.ComponentId);
            visited.Add(line.ComponentId);
            sorted.Add(line);
        }
        foreach (var item in orderedLines) Visit(item.line);
        if (grossBasis.Amount is null && grossDependents.Count > 0)
        {
            if (grossDependents.Any(id => IsPayableEarningCategory(componentById[id].Category))) throw new GrossNeededException();
            grossBasis.Deferred = true;
        }

        // The policy amount is attendance-adjusted. Only explicit _MONTHLY
        // references need the full-cycle calculation, including dependent fees.
        if (needsMonthlyPf && monthlyPf is null && !excludePf && payableDays != payrollDays)
        {
            var projection = CalculateStructureLines(components, structure, monthlyTarget, payrollDays,
                payrollDays, payrollDays, FullMonthPfPeriod(pfPeriod, payrollDays), overrides,
                namedInputs: namedInputs, reviewedSourceZeroCodes: reviewedSourceZeroCodes,
                locationOperands: locationOperands, locationFormulaIds: locationFormulaIds, hardship: hardship,
                employeeCategory: employeeCategory, employeeDesignation: employeeDesignation, employmentType: employmentType, statutoryBonusId: statutoryBonusId, excludedStatutoryIds: excludedStatutoryIds,
                esicPolicy: esicPolicy, esicCoveredEarlier: esicCoveredEarlier, deferEsicToMonthly: deferEsicToMonthly,
                overtime: overtime, birthday: birthday, grossBasis: grossBasis, wages: wages, pfFormulaCeiling: pfFormulaCeiling);
            monthlyPf = projection.Where(row => IsPfContribution(row.Component)).ToDictionary(row => row.Component.Id, row => row.Monthly);
        }

        foreach (var line in sorted)
        {
            var component = componentById[line.ComponentId];
            var earnedRows = rows.Where(row => IsPayableEarningCategory(row.Component.Category)).ToList();
            values["EARNINGS_BEFORE_THIS"] = earnedRows.Sum(row => row.Monthly);
            values["FIXED_EARNINGS_BEFORE_THIS"] = earnedRows.Where(row => row.Component.PayType == "Fixed Pay").Sum(row => row.Monthly);
            values["FIXED_EARNINGS"] = values["FIXED_EARNINGS_BEFORE_THIS"];
            values["GROSS_EARNED"] = StructureGross(earnedRows, payrollDays, payableDays);
            var pfExcludedLine = excludePf && IsPfContribution(component);
            var runBonus = component.Id == statutoryBonusId;
            var excludedStatutoryLine = excludedStatutoryIds?.Contains(component.Id) == true;
            var policyEsic = esicPolicy is { Enabled: true } && IsEsicContribution(component);
            var overtimeLine = component.Category == "Earning" && UsesOvertimeHours(EffectiveFormula(line, component));
            var birthdaySuppressed = suppressedBirthdays.Contains(component.Id);
            var forceZero = birthdaySuppressed || grossBasis.Amount is null && grossDependents.Contains(component.Id) || pfExcludedLine || runBonus || excludedStatutoryLine || overtimeLine && overtime is not { Hours: > 0 }
                || policyEsic && (deferEsicToMonthly || reviewedSourceZeroCodes?.Contains(component.Code) == true);
            var calculationType = forceZero ? "Fixed Amount" : policyEsic ? "Formula" : FirstText(line.CalculationType, component.CalculationType);
            var formula = forceZero ? "0" : policyEsic ? esicRule!.Formula(component) : EffectiveFormula(line, component);
            var proRata = !forceZero && !policyEsic && !overtimeLine && (line.EmployeeProration ?? NullableBool(line.ProRataOverride) ?? component.ProRata);
            // Never pay a full monthly hardship allowance at every site. A formula
            // that already uses attended days or earned wages supplies its own share.
            if (hardship?.SplitByDays == true && !overtimeLine && IsPayableEarningCategory(component.Category)
                && ReferencesHardshipRate(formula) && NormalizeCalculationType(calculationType) == "Formula")
                proRata = !Regex.IsMatch(formula, @"\b(PAYABLE_DAYS|PRESENT_DAYS|LOP_DAYS|GROSS_EARNED)\b|_EARNED\b", RegexOptions.IgnoreCase);
            var effectiveComponent = component with
            {
                CalculationType = calculationType,
                Formula = formula,
                Value = forceZero ? "0" : FirstText(line.Value, component.Value),
                BaseComponent = FirstText(line.BaseComponent, component.BaseComponent),
                ProRata = proRata
            };
            var type = NormalizeCalculationType(calculationType);
            var traceInputs = trace is null ? null : PayrollValueCatalogue.Resolve(monthlyTarget, payrollDays, presentDays, payableDays, values);
            if (!forceZero && !policyEsic && (component.CalculationType == "Daily Rate") != (type == "Daily Rate"))
                throw new InvalidOperationException($"{component.Code}: daily-rate calculation cannot be converted by a template override. Use a separate component.");
            decimal? dailyRate = null;
            if (type == "Daily Rate")
            {
                if (component.Category != "Earning" || payrollDays <= 0 || payableDays < 0 || payableDays > (reviewedExtraDutyUnits ? 999.99m : payrollDays))
                    throw new InvalidOperationException($"{component.Code}: daily wages require valid attendance payable days and an earning component.");
                var rateText = overrides?.TryGetValue(component.Id, out var suppliedRate) == true ? suppliedRate.ToString(CultureInfo.InvariantCulture)
                    : storedAmounts is not null && (storedAmounts.TryGetValue(component.Id, out var savedRate) || storedAmounts.TryGetValue(component.Code, out savedRate)) ? savedRate.ToString(CultureInfo.InvariantCulture) : formula;
                var formulaRate = locationFormulaIds?.Contains(component.Id) == true;
                if (formulaRate && Regex.IsMatch(formula, @"\b(PAYABLE_DAYS|PRESENT_DAYS|LOP_DAYS|GROSS_EARNED|EARNED_EARNINGS_BEFORE_THIS)\b|_EARNED\b", RegexOptions.IgnoreCase))
                    throw new InvalidOperationException($"{component.Code}: enter a daily rate formula before attendance; payable days are multiplied once by the daily-pay calculation.");
                if (!decimal.TryParse(rateText, NumberStyles.Number, CultureInfo.InvariantCulture, out var rate))
                {
                    if (!formulaRate) throw new InvalidOperationException($"{component.Code}: enter a numeric daily rate.");
                    rate = EvaluateComponentFormula(effectiveComponent, formula, monthlyTarget, payrollDays, presentDays, payableDays, values);
                }
                if (storedAmounts is not null && (storedAmounts.TryGetValue(component.Id, out var storedRate) || storedAmounts.TryGetValue(component.Code, out storedRate)))
                { rate = storedRate; inferredOverrides![component.Id] = storedRate; }
                if (overrides?.TryGetValue(component.Id, out var personalRate) == true) rate = personalRate;
                var hasEmployeeRate = overrides?.ContainsKey(component.Id) == true || storedAmounts is not null
                    && (storedAmounts.ContainsKey(component.Id) || storedAmounts.ContainsKey(component.Code));
                if (rate < 0 || rate == 0 && !hasEmployeeRate && !formulaRate)
                    throw new InvalidOperationException($"{component.Code}: the configured daily rate must be positive. An employee rate may be zero.");
                dailyRate = rate;
                effectiveComponent = effectiveComponent with { ProRata = false };
            }
            var reviewedPtComponent = reviewedProfessionalTax.HasValue && IsDeductionCategory(component.Category)
                && ReviewedPeriodProfessionalTax.IsPt(component.Code, component.StatutoryType);
            // The salary-split pass resolves monthly slabs against final earned amounts.
            // Keep provisional values only when another line needs the segment input.
            var deferredSlab = deferProfileSlabs && !forceZero && IsProfileMonthlyLevy(component)
                && !IsEsicContribution(component) && type is "Slab Based" or "Formula"
                && !IsEditableTemplateInput(calculationType, formula)
                && !sorted.Any(other => other.ComponentId != component.Id &&
                    FormulaReferences(EffectiveFormula(other, componentById[other.ComponentId]))
                        .Any(t => BaseComponentToken(t).Equals(component.Code, StringComparison.OrdinalIgnoreCase)
                            || BaseComponentToken(t) == component.Id));
            var monthly = forceZero || deferredSlab ? 0 : type switch
            {
                "Daily Rate" => dailyRate!.Value * payrollDays,
                "Manual / Variable" => 0,
                "Slab Based" => SlabValue(formula, values.GetValueOrDefault("GROSS_EARNED", monthlyTarget)),
                "Residual / Balancing" => CalculateResidual(effectiveComponent, formula, monthlyTarget, payrollDays, presentDays, payableDays, values),
                "Formula" => EvaluateComponentFormula(effectiveComponent, formula, monthlyTarget, payrollDays, presentDays, payableDays, values),
                _ => ReadRequiredAmount(component, formula, reviewedPtComponent ? null : overrides, reviewedPtComponent ? null : storedAmounts)
            };
            if (reviewedProfessionalTax.HasValue && IsDeductionCategory(component.Category)
                && ReviewedPeriodProfessionalTax.IsPt(component.Code, component.StatutoryType) && monthly > 0)
                throw new InvalidOperationException("A positive configured PT rule cannot be hidden by a zero employee override or reviewed period amount.");
            if (!forceZero && !policyEsic && !overtimeLine && dailyRate is null && storedAmounts is not null && !dynamicLines.Contains(component.Id) && (storedAmounts.TryGetValue(component.Id, out var stored) || storedAmounts.TryGetValue(component.Code, out stored))
                && !IsCalculatedSalaryTotal(component.Code)
                && ((Math.Abs(stored - monthly) > 0.009m && stored != Math.Round(monthly, 0, MidpointRounding.AwayFromZero))
                    || type == "Fixed Amount" && !decimal.TryParse(formula, NumberStyles.Number, CultureInfo.InvariantCulture, out _)))
            {
                inferredOverrides![component.Id] = stored;
                monthly = stored;
            }
            if (!forceZero && !policyEsic && !overtimeLine && dailyRate is null && overrides?.TryGetValue(component.Id, out var overridden) == true) monthly = overridden;
            var hardshipSource = false;
            if (hardship is not null && component.Code.Equals("HARDSHIP_RATE", StringComparison.OrdinalIgnoreCase))
            {
                defaultHardshipRate = monthly;
                monthly = hardship.Weighted(rate => rate ?? defaultHardshipRate);
                hardshipSource = true;
            }
            if (hardship is not null && type == "Formula" && ReferencesHardshipRate(formula))
            {
                // Evaluate the template's own rounding at each applicable rate. Attendance proration is applied once below.
                monthly = hardship.Weighted(rate => EvaluateComponentFormula(effectiveComponent, formula, monthlyTarget, payrollDays,
                    presentDays, payableDays, new(values, StringComparer.OrdinalIgnoreCase) { ["HARDSHIP_RATE"] = rate ?? defaultHardshipRate }));
                hardshipSource = true;
            }
            // The PF calculator prorates monthly bases internally. Express a full-pay
            // employee override on the same basis as the combined split-location path.
            var pfBases = values;
            if (pfPeriod is not null && IsPfContribution(component) && payableDays > 0 && payableDays != payrollDays)
            {
                foreach (var basis in structure.Lines.Where(l => l.EmployeeProration == false))
                {
                    var code = components.First(c => c.Id == basis.ComponentId).Code;
                    if (!values.TryGetValue(code + "_EARNED", out var paid)) continue;
                    if (ReferenceEquals(pfBases, values)) pfBases = new(values, StringComparer.OrdinalIgnoreCase);
                    pfBases[code] = paid * payrollDays / payableDays;
                }
            }
            var pfSnapshot = !forceZero && storedAmounts is null ? PfPolicyCalculator.Calculate(pfPeriod, structure.Id, component.Id, component.Code,
                component.StatutoryType, pfBases, payrollDays, payableDays) : null;
            if (pfSnapshot is not null)
            {
                monthly = pfSnapshot.Contribution;
                effectiveComponent = effectiveComponent with { ProRata = false };
            }
            var reviewedPtLine = !forceZero && reviewedProfessionalTax.HasValue && IsDeductionCategory(component.Category)
                && ReviewedPeriodProfessionalTax.IsPt(component.Code, component.StatutoryType);
            if (reviewedPtLine)
            {
                var ptComponents = structure.Lines.Select(line => components.SingleOrDefault(item => item.Id == line.ComponentId && item.Active))
                    .Where(item => item is not null && IsDeductionCategory(item.Category) && ReviewedPeriodProfessionalTax.IsPt(item.Code, item.StatutoryType)).ToArray();
                if (ptComponents.Length != 1 || structure.Lines.Any(line => components.Any(item => item.Id == line.ComponentId && item.Code == "PT_LWF_WC")) || monthly > 0)
                    throw new InvalidOperationException("Positive, mixed or duplicate configured Professional Tax conflicts with the reviewed period amount.");
                monthly = reviewedProfessionalTax!.Value;
                effectiveComponent = effectiveComponent with { ProRata = false, CalculationType = "Fixed Amount", Formula = monthly.ToString(CultureInfo.InvariantCulture), Value = monthly.ToString(CultureInfo.InvariantCulture) };
                dailyRate = null;
            }
            var reviewedSourceZero = reviewedSourceZeroCodes?.Contains(component.Code) == true;
            if (reviewedSourceZero)
            {
                if (!ReviewedPeriodProfessionalTax.CanReviewSourceZero(component.Category, component.StatutoryType)
                    || pfSnapshot is not null)
                    throw new InvalidOperationException("Source-zero review cannot replace an earning, unsupported component or a published PF policy. Review that policy separately.");
                monthly = 0; dailyRate = null;
                effectiveComponent = effectiveComponent with { ProRata = false, CalculationType = "Fixed Amount", Formula = "0", Value = "0" };
            }
            var raw = monthly;
            // A published policy snapshot or reviewed amount has already been settled.
            var precision = pfSnapshot is not null || reviewedPtLine || policyEsic
                ? TemplatePrecision.Legacy : MoneyPrecision(line, component);
            monthly = Math.Max(0, PostAmount(raw, precision, grossBasis));
            values[component.Id] = monthly;
            values[component.Code] = monthly;
            var reference = !forceZero && !reviewedSourceZero && monthlyPf?.TryGetValue(component.Id, out var projected) == true
                ? projected : monthly;
            values[$"{component.Id}_MONTHLY"] = reference;
            values[$"{component.Code}_MONTHLY"] = reference;
            var unpaid = line.EmployeeProration == false && payableDays == 0;
            // Prorate the original result once. Rounding a monthly amount before
            // multiplying by attendance can move earned pay across a midpoint.
            var prorationBase = precision == TemplatePrecision.Legacy ? monthly : Math.Max(0, raw);
            var rawEarned = unpaid ? 0 : dailyRate is decimal rateValue ? rateValue * payableDays
                : effectiveComponent.ProRata && payrollDays > 0 ? prorationBase * payableDays / payrollDays : raw;
            var earned = Math.Max(0, PostAmount(rawEarned, precision, grossBasis));
            values[$"{component.Id}_EARNED"] = earned;
            values[$"{component.Code}_EARNED"] = earned;
            rows.Add(new CalculatedPayrollComponent(effectiveComponent, monthly, pfSnapshot, dailyRate,
                EarnedOverride: unpaid || grossBasis.Precision > 2 || precision != TemplatePrecision.Legacy ? earned : null,
                EsicCovered: policyEsic && !forceZero ? esicRule!.IsCovered(values, payrollDays) : null)
            {
                Precision = precision,
                BeforeRounding = precision == TemplatePrecision.Legacy ? null : Math.Max(0, rawEarned)
            });
            if (trace is not null) trace.Add(CreateSimulationTrace(effectiveComponent, reviewedPtLine || reviewedSourceZero ? effectiveComponent.Formula : formula, raw, monthly, earned, dailyRate, payableDays, pfSnapshot is not null, !policyEsic && overrides?.ContainsKey(component.Id) == true, traceInputs!) with
            {
                Source = birthdaySuppressed ? (birthday.Disabled ? "Birthday allowance is off in Salary Profile" : "Birthday allowance needs a valid DOB and payroll month")
                    : pfExcludedLine ? EmployeePfCoverage.ExclusionSource : runBonus ? "Statutory Bonus is applied from Regular Run"
                    : excludedStatutoryLine ? EmployeeStatutorySelections.ExclusionSource : reviewedSourceZero ? "Reviewed source-bound PF/ESIC zero for this payroll month"
                    : policyEsic ? SavedEsicPolicySource : hardshipSource ? hardship!.Source : reviewedPtLine ? "Reviewed source-bound period Professional Tax amount" : pfSnapshot is not null ? "Effective-dated PF policy" : overrides?.ContainsKey(component.Id) == true ? "Employee / what-if amount override" : "Component / template default",
                // Observational trace only: retain the actual input to the earned currency-rounding stage.
                NamedOperands = namedInputs,
                EmployeeProRata = line.EmployeeProration,
                TemplateRoundingDigits = TemplateDigits(precision),
                Rounding = pfSnapshot is not null ? "PF policy and template contribution rounding applied once." : RoundingDescription(precision),
                UnroundedEarned = rawEarned
            });
        }

        return rows;
    }

    private static bool IsCalculatedSalaryTotal(string code) => code.ToUpperInvariant() is "GROSS_EARNED" or "NET_PAY" or "EMPLOYER_COST";
    private static bool IsSharedSalaryTemplate(SalaryStructureSetup template) => string.IsNullOrWhiteSpace(template.ClientId) || template.ClientId == "0";

    private static string ComponentFormula(SalaryStructureLine line, PayrollComponent component)
    {
        var source = FirstText(line.Formula, line.Value, component.Formula, component.Value);
        var type = FirstText(line.CalculationType, component.CalculationType);
        if (Regex.IsMatch(source.Trim(), @"^\d+(\.\d+)?\s*%?$"))
        {
            var rate = source.Trim().TrimEnd('%').Trim();
            if (type.Equals("Percentage of CTC", StringComparison.OrdinalIgnoreCase)) return $"CTC * {rate}%";
            if (type.Equals("Percentage of Component", StringComparison.OrdinalIgnoreCase)) return $"{FirstText(line.BaseComponent, component.BaseComponent, "BASIC")} * {rate}%";
        }
        return source;
    }

    private static decimal EvaluateComponentFormula(PayrollComponent component, string source, decimal monthlyTarget, int payrollDays, decimal presentDays, decimal payableDays, Dictionary<string, decimal> values) =>
        EvaluateFormula(source, monthlyTarget, payrollDays, presentDays, payableDays, values);

    private static decimal CalculateResidual(PayrollComponent component, string source, decimal monthlyTarget, int payrollDays, decimal presentDays, decimal payableDays, Dictionary<string, decimal> values)
    {
        if (!string.IsNullOrWhiteSpace(source) && source.Contains("SUM", StringComparison.OrdinalIgnoreCase))
            return Math.Max(0, EvaluateFormula(source, monthlyTarget, payrollDays, presentDays, payableDays, values));
        var targetKey = FirstText(component.BaseComponent, "MONTHLY_CTC");
        var resolved = PayrollValueCatalogue.Resolve(monthlyTarget, payrollDays, presentDays, payableDays, values);
        if (!resolved.TryGetValue(targetKey, out var target)) throw new InvalidOperationException($"{component.Code}: balance target {targetKey} is missing. Include its component in the template.");
        var used = values.GetValueOrDefault("EARNINGS_BEFORE_THIS");
        return Math.Max(0, target - used);
    }

    private static decimal ReadRequiredAmount(PayrollComponent component, string source, Dictionary<string, decimal>? overrides, Dictionary<string, decimal>? stored)
    {
        if (overrides?.TryGetValue(component.Id, out var personal) == true) return personal;
        if (decimal.TryParse(source, NumberStyles.Number, CultureInfo.InvariantCulture, out var result)) return result;
        // During the legacy 30-day inference pass, a supplied employee amount becomes an explicit override below.
        if (stored is not null && (stored.ContainsKey(component.Id) || stored.ContainsKey(component.Code))) return 0;
        throw new InvalidOperationException($"{component.Code}: amount is missing or not numeric. Supply a component, template or employee amount; use an explicit zero only if intended.");
    }

    private static decimal EvaluateFormula(string source, decimal monthlyTarget, int payrollDays, decimal presentDays, decimal payableDays, Dictionary<string, decimal> values)
    {
        if (string.IsNullOrWhiteSpace(source)) throw new InvalidOperationException("Payroll formula is empty.");
        var refs = PayrollValueCatalogue.Resolve(monthlyTarget, payrollDays, presentDays, payableDays, values);
        var formula = source.ToUpperInvariant().Replace("\u00D7", "*").Replace("\u00F7", "/");
        formula = Regex.Replace(formula, @"SUM\s*\(\s*(FIXED\s+)?EARNINGS(_BEFORE_THIS)?\s*\)", match => values.GetValueOrDefault(match.Groups[1].Success ? "FIXED_EARNINGS_BEFORE_THIS" : "EARNINGS_BEFORE_THIS").ToString(CultureInfo.InvariantCulture), RegexOptions.IgnoreCase);
        formula = Regex.Replace(formula, @"(\d+(?:\.\d+)?)\s*%\s*OF\s*([A-Z0-9_]+)", "$2*$1/100", RegexOptions.IgnoreCase);
        try
        {
            return PayrollFormulaEvaluator.Evaluate(formula, name => refs.TryGetValue(name, out var amount) ? amount
                : throw new InvalidOperationException(name == PayrollValueCatalogue.PfMonthlyCeiling
                    ? "PF_MONTHLY_CEILING is unavailable. Check the selected month and the effective PF ceiling in Statutory Setup."
                    : name == PayrollValueCatalogue.WageRate
                    ? "WAGE_RATE is missing. Select an employee category and set its daily wage for this payroll cycle in Salary Rules > Category > Wage Rates."
                    : $"Unknown or unresolved value: {name}."));
        }
        catch (Exception exception) when (exception is FormatException or OverflowException or DivideByZeroException or InvalidOperationException)
        { throw new InvalidOperationException($"Invalid payroll formula '{source}': {exception.Message}", exception); }
    }

    private static decimal SlabValue(string source, decimal baseAmount)
    {
        foreach (var slab in source.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var parts = slab.Split(':', 2);
            if (parts.Length != 2) continue;
            var amount = NumberFrom(parts[1]);
            if (parts[0].Contains('+') && baseAmount >= NumberFrom(parts[0])) return amount;
            var range = parts[0].Split('-', 2);
            if (range.Length == 2 && baseAmount >= NumberFrom(range[0]) && baseAmount <= NumberFrom(range[1])) return amount;
        }
        return 0;
    }

    private static decimal CalculateProfessionalTax(PayRunSourceEmployee employee, ProfessionalTaxSetup setup, decimal baseAmount, string payPeriod)
    {
        if (!setup.Enabled || baseAmount <= 0) return 0;
        var slab = ApplicableProfessionalTaxSlabs(employee,setup,payPeriod)
            .Where(row => baseAmount >= row.SalaryFrom && (row.SalaryTo is null || baseAmount <= row.SalaryTo.Value))
            .OrderByDescending(row => row.SalaryFrom)
            .ThenBy(row => row.Gender.Equals("All", StringComparison.OrdinalIgnoreCase))
            .FirstOrDefault();
        return slab is null ? 0 : Math.Max(0, decimal.Round(slab.DeductionAmount, 2));
    }

    private static IEnumerable<ProfessionalTaxSlab> ApplicableProfessionalTaxSlabs(PayRunSourceEmployee employee,ProfessionalTaxSetup setup,string payPeriod)
    {
        if(!setup.Enabled)return [];
        var state = FirstText(employee.PersonalState, employee.WorkState, setup.DefaultState);
        if (string.IsNullOrWhiteSpace(state)) return [];
        var gender = FirstText(employee.Gender, "All");
        var payDate = DateTime.TryParse($"{payPeriod}-01", CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsed) ? parsed.Date : DateTime.Today;
        return setup.Slabs
            .Where(row => row.Active)
            .Where(row => row.State.Equals(state, StringComparison.OrdinalIgnoreCase))
            .Where(row => row.Gender.Equals("All", StringComparison.OrdinalIgnoreCase) || row.Gender.Equals(gender, StringComparison.OrdinalIgnoreCase))
            .Where(row => row.EffectiveFrom is null || row.EffectiveFrom.Value <= payDate)
            .Where(row => row.EffectiveTo is null || row.EffectiveTo.Value >= payDate);
    }

    private static PayrollSetupData ReadPayrollSetup(string setupJson)
    {
        try
        {
            using var document = JsonDocument.Parse(string.IsNullOrWhiteSpace(setupJson) ? "{}" : setupJson);
            var root = document.RootElement;
            var components = root.TryGetProperty("salaryComponents", out var componentJson) && componentJson.ValueKind == JsonValueKind.Array
                ? componentJson.EnumerateArray().Select(ReadComponent).Where(component => !string.IsNullOrWhiteSpace(component.Id)).ToList()
                : [];
            var structures = root.TryGetProperty("salaryStructures", out var structureJson) && structureJson.ValueKind == JsonValueKind.Array
                ? structureJson.EnumerateArray().Select(ReadStructure).Where(item => !string.IsNullOrWhiteSpace(item.Id)).ToList()
                : [];
            var policies = root.TryGetProperty("statutoryPolicies", out var policyNode) ? SettingsRepository.ReadStatutoryPolicies(policyNode.GetRawText()) : null;
            return new PayrollSetupData(components, structures, ReadProfessionalTaxSetup(root), policies?.BonusComponentId?.ToString(CultureInfo.InvariantCulture), policies?.Esic, policies?.Lwf);
        }
        catch
        {
            return new PayrollSetupData([], [], new ProfessionalTaxSetup(false, "", "Monthly", []));
        }
    }

    private static ProfessionalTaxSetup ReadProfessionalTaxSetup(JsonElement root)
    {
        if (!root.TryGetProperty("statutory", out var statutory) || statutory.ValueKind != JsonValueKind.Object)
            return new ProfessionalTaxSetup(false, "", "Monthly", []);
        var slabs = statutory.TryGetProperty("ptStateSlabs", out var slabJson) && slabJson.ValueKind == JsonValueKind.Array
            ? slabJson.EnumerateArray().Select(ReadProfessionalTaxSlab).Where(row => !string.IsNullOrWhiteSpace(row.State) && row.DeductionAmount > 0).ToList()
            : [];
        return new ProfessionalTaxSetup(Bool(statutory, "pt", false) || slabs.Count > 0, Text(statutory, "ptState"), Text(statutory, "ptCycle", "Monthly"), slabs);
    }

    private static ProfessionalTaxSlab ReadProfessionalTaxSlab(JsonElement element) => new(
        Text(element, "state"),
        NumberFrom(Text(element, "salaryFrom", "0")),
        string.IsNullOrWhiteSpace(Text(element, "salaryTo")) ? null : NumberFrom(Text(element, "salaryTo")),
        NumberFrom(Text(element, "deductionAmount")),
        DateFrom(Text(element, "effectiveFrom")),
        DateFrom(Text(element, "effectiveTo")),
        FirstText(Text(element, "gender"), "All"),
        Bool(element, "active", true));

    private static PayrollComponent ReadComponent(JsonElement element) => new(
        Text(element, "id"),
        Text(element, "code", Text(element, "id")).ToUpperInvariant(),
        Text(element, "name", "Component"),
        Text(element, "category", "Earning"),
        Text(element, "componentRole", "Regular Earning"),
        Text(element, "statutoryType", "None"),
        Text(element, "calculationType", "Fixed Amount"),
        Text(element, "value"),
        Text(element, "formula"),
        Text(element, "baseComponent"),
        Bool(element, "proRata", true),
        Bool(element, "active", true),
        (int)NumberFrom(Text(element, "priority", "999")),
        Text(element, "payType", "Fixed Pay"), Bool(element, "taxable", true), Text(element, "componentType"));

    private static SalaryStructureSetup ReadStructure(JsonElement element)
    {
        var lines = element.TryGetProperty("lines", out var lineJson) && lineJson.ValueKind == JsonValueKind.Array
            ? lineJson.EnumerateArray().Select(line => new SalaryStructureLine(
                Text(line, "componentId"),
                Text(line, "value"),
                Text(line, "calculationType"),
                Text(line, "formula"),
                Text(line, "baseComponent"),
                Text(line, "proRataOverride"),
                Text(line, "roundingMode"))).Where(line => !string.IsNullOrWhiteSpace(line.ComponentId)).ToList()
            : [];
        return new SalaryStructureSetup(Text(element, "id"), Text(element, "clientId"), Text(element, "annualCtc"), lines, Bool(element, "active", true), NullableBool(Text(element, "pfCappingEnabled")));
    }

    private static decimal FindGrossFromSalaryJson(Dictionary<string, decimal> salaryJson, Dictionary<string, PayrollComponent> componentById)
    {
        var gross = salaryJson.FirstOrDefault(entry => entry.Key.Equals("GROSS", StringComparison.OrdinalIgnoreCase)).Value;
        if (gross > 0) return gross;
        return salaryJson.Where(entry => componentById.TryGetValue(entry.Key, out var component) && IsPayableEarningCategory(component.Category)).Sum(entry => entry.Value);
    }

    private static string NormalizeCalculationType(string value) =>
        value == "Daily Rate" ? "Daily Rate" :
        value.Equals("Percentage of CTC", StringComparison.OrdinalIgnoreCase) || value.Equals("Percentage of Component", StringComparison.OrdinalIgnoreCase) || value.Equals("Formula", StringComparison.OrdinalIgnoreCase) ? "Formula" :
        value.Equals("Balancing Amount", StringComparison.OrdinalIgnoreCase) || value.Equals("Residual / Balancing", StringComparison.OrdinalIgnoreCase) ? "Residual / Balancing" :
        value.Equals("Manual Entry", StringComparison.OrdinalIgnoreCase) || value.Equals("Manual Override", StringComparison.OrdinalIgnoreCase) || value.Equals("Manual / Variable", StringComparison.OrdinalIgnoreCase) ? "Manual / Variable" :
        value.Equals("Slab Based", StringComparison.OrdinalIgnoreCase) ? "Slab Based" : "Fixed Amount";

    private static bool IsPayableEarningCategory(string category) => category.Equals("Earning", StringComparison.OrdinalIgnoreCase) || category.Equals("Reimbursement", StringComparison.OrdinalIgnoreCase);
    private static bool IsDeductionCategory(string category) => category.Equals("Deduction", StringComparison.OrdinalIgnoreCase);
    private static string FirstText(params string[] values) => values.FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))?.Trim() ?? string.Empty;
    private static string Text(JsonElement element, string property, string fallback = "") => element.TryGetProperty(property, out var value) ? value.ValueKind == JsonValueKind.String ? value.GetString() ?? fallback : value.ToString() : fallback;
    private static bool Bool(JsonElement element, string property, bool fallback) => element.TryGetProperty(property, out var value) ? value.ValueKind switch { JsonValueKind.True => true, JsonValueKind.False => false, JsonValueKind.String => bool.TryParse(value.GetString(), out var parsed) ? parsed : fallback, _ => fallback } : fallback;
    private static bool? NullableBool(string value) => string.IsNullOrWhiteSpace(value) ? null : bool.TryParse(value, out var parsed) ? parsed : value.Equals("Yes", StringComparison.OrdinalIgnoreCase) ? true : value.Equals("No", StringComparison.OrdinalIgnoreCase) ? false : null;
    private static decimal NumberFrom(string value) => decimal.TryParse(Regex.Replace(value ?? "", @"[^\d.-]", ""), NumberStyles.Any, CultureInfo.InvariantCulture, out var result) ? result : 0;
    private static DateTime? DateFrom(string value) => DateTime.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.None, out var date) ? date.Date : null;
    private static string FinancialYearFromPayPeriod(string payPeriod)
    {
        var date = DateTime.TryParse($"{payPeriod}-01", CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsed) ? parsed : DateTime.Today;
        var startYear = date.Month >= 4 ? date.Year : date.Year - 1;
        return $"{startYear}-{(startYear + 1) % 100:00}";
    }

    private static (DateTime Start, DateTime End) FinancialYearRangeFromCode(string financialYear)
    {
        var startYear = int.TryParse((financialYear ?? "").Split('-').FirstOrDefault(), out var parsed) ? parsed : DateTime.Today.Year;
        return (new DateTime(startYear, 4, 1), new DateTime(startYear + 1, 3, 31));
    }

    private static string JsonValue(string json, string property)
    {
        if (string.IsNullOrWhiteSpace(json)) return "";
        try
        {
            using var document = JsonDocument.Parse(json);
            return Text(document.RootElement, property);
        }
        catch
        {
            return "";
        }
    }

    private static bool SetupBool(string setupJson, string section, string property)
    {
        try
        {
            using var document = JsonDocument.Parse(string.IsNullOrWhiteSpace(setupJson) ? "{}" : setupJson);
            return document.RootElement.TryGetProperty(section, out var sectionElement) && Bool(sectionElement, property, false);
        }
        catch
        {
            return false;
        }
    }

    private static bool ReferencesWageRate(string formula) =>
        formula.Contains(PayrollValueCatalogue.WageRate, StringComparison.OrdinalIgnoreCase)
        && FormulaReferences(formula).Contains(PayrollValueCatalogue.WageRate, StringComparer.OrdinalIgnoreCase);

    private static IEnumerable<string> FormulaReferences(string formula) =>
        Regex.Matches(formula.ToUpperInvariant(), @"\b[A-Z_][A-Z0-9_]*\b")
            .Select(match => match.Value)
            .Where(token => token is not ("MIN" or "MAX" or "ROUND" or "ROUNDDOWN" or "ROUNDUP" or "SUM" or "IF" or "IFERROR" or "AND" or "OR" or "ABS" or "TRUE" or "FALSE" or "OF" or "FIXED" or "EARNINGS" or "BEFORE" or "THIS"));

    private static readonly HashSet<string> KnownFormulaTokens = PayrollValueCatalogue.Names;
    private static readonly HashSet<string> LatestAttemptStatuses = new(StringComparer.OrdinalIgnoreCase) { "Draft", "Failed", "Queued", "Processing" };

    private static readonly List<PayrollPipelineStep> PayrollPipelineSteps =
    [
        new(1, "Employee Master Validation"), new(2, "Employment Status Validation"), new(3, "Salary Structure Validation"), new(4, "Payroll Period Validation"),
        new(5, "Attendance Freeze"), new(6, "Leave Freeze"), new(7, "Shift Processing"), new(8, "Holiday Processing"), new(9, "Weekly Off Processing"),
        new(10, "Leave Without Pay"), new(11, "Payable Days Calculation"), new(12, "Fixed Earnings Calculation"), new(13, "Variable Earnings"),
        new(14, "Incentives"), new(15, "Overtime"), new(16, "Night Shift Allowance"), new(17, "Attendance Bonus"), new(18, "Performance Bonus"),
        new(19, "Sales Commission"), new(20, "Reimbursements"), new(21, "Claims Processing"), new(22, "Loan Recovery"), new(23, "Salary Advance Recovery"),
        new(24, "Notice Recovery"), new(25, "Other Recoveries"), new(26, "Arrear Processing"), new(27, "Increment Arrears"), new(28, "Promotion Arrears"),
        new(29, "Retrospective Salary Revision"), new(30, "Full & Final Settlement Adjustments"), new(31, "Gratuity"), new(32, "Leave Encashment"),
        new(33, "Employer Contributions"), new(34, "Employee Deductions"), new(35, "Provident Fund"), new(36, "ESI"), new(37, "Professional Tax"),
        new(38, "Labour Welfare Fund"), new(39, "Other Statutory Deductions"), new(40, "Income Tax Projection"), new(41, "Tax Exemptions"),
        new(42, "Previous Employer Income"), new(43, "Other Income"), new(44, "Tax Regime Processing"), new(45, "Investment Declaration"),
        new(46, "Investment Proof Validation"), new(47, "Monthly TDS Calculation"), new(48, "Final Gross Salary"), new(49, "Total Deductions"),
        new(50, "Net Salary"), new(51, "Payroll Validation"), new(52, "Payroll Approval"), new(53, "Payroll Freeze"), new(54, "Bank Advice Generation"),
        new(55, "GL Posting"), new(56, "Report Population"), new(57, "Statutory Return Population"), new(58, "Employee Self Service Data Population"),
        new(59, "Reconciliation")
    ];

    private sealed record PayrollSetupData(List<PayrollComponent> Components, List<SalaryStructureSetup> Structures, ProfessionalTaxSetup ProfessionalTax, string? StatutoryBonusId = null, EsicPolicy? Esic = null, IReadOnlyList<LwfPolicy>? Lwf = null);
    private sealed record PayrollPipelineStep(int Number, string Name);
    private sealed record SalaryStructureSetup(string Id, string ClientId, string AnnualCtc, List<SalaryStructureLine> Lines, bool Active, bool? PfCappingEnabled = null);
    private sealed record SalaryStructureLine(string ComponentId, string Value, string CalculationType, string Formula, string BaseComponent, string ProRataOverride, string RoundingMode)
    {
        public bool? EmployeeProration { get; init; }
    }
    private sealed record PayrollComponent(string Id, string Code, string Name, string Category, string ComponentRole, string StatutoryType, string CalculationType, string Value, string Formula, string BaseComponent, bool ProRata, bool Active, int Priority, string PayType, bool Taxable = true, string ComponentType = "", bool IsCentrallyConfiguredBonus = false);
    private sealed record ProfessionalTaxSetup(bool Enabled, string DefaultState, string Cycle, List<ProfessionalTaxSlab> Slabs);
    private sealed record ProfessionalTaxSlab(string State, decimal SalaryFrom, decimal? SalaryTo, decimal DeductionAmount, DateTime? EffectiveFrom, DateTime? EffectiveTo, string Gender, bool Active);
    private sealed record CalculatedPayrollComponent(PayrollComponent Component, decimal Monthly, PfComponentSnapshot? PfPolicy = null, decimal? DailyRate = null,
        decimal? EarnedOverride = null, IReadOnlyList<PayrollLocationComponentPart>? LocationParts = null, bool? EsicCovered = null)
    {
        public TemplatePrecision Precision { get; init; }
        public decimal? BeforeRounding { get; init; }
    }
    private sealed record SeededPayrollDeduction(string Code, string Name, decimal Amount, string StatutoryType);

    private static async Task SaveEmployeeAsync(MySqlConnection connection, MySqlTransaction transaction, PayRunEmployee row)
    {
        row.Id = (int)await connection.ExecuteScalarAsync<long>(@"
INSERT INTO payrunemployees (PayRunId, EmployeeId, ClientId, ClientName, EmployeeCode, EmployeeName, Department, PresentDays, PayableDays, MonthlyGross, GrossPay, StatutoryDeductions, OneTimeEarnings, OneTimeDeductions, ManualTds, NetPay, IsSkipped, DetailsJson)
VALUES (@PayRunId, @EmployeeId, @ClientId, @ClientName, @EmployeeCode, @EmployeeName, @Department, @PresentDays, @PayableDays, @MonthlyGross, @GrossPay, @StatutoryDeductions, @OneTimeEarnings, @OneTimeDeductions, @ManualTds, @NetPay, @IsSkipped, @DetailsJson)
ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id), ClientId=@ClientId, ClientName=@ClientName, EmployeeCode=@EmployeeCode, EmployeeName=@EmployeeName, Department=@Department, PresentDays=@PresentDays, PayableDays=@PayableDays, MonthlyGross=@MonthlyGross, GrossPay=@GrossPay, StatutoryDeductions=@StatutoryDeductions, OneTimeEarnings=@OneTimeEarnings, OneTimeDeductions=@OneTimeDeductions, ManualTds=@ManualTds, NetPay=@NetPay, IsSkipped=@IsSkipped, DetailsJson=@DetailsJson;
SELECT LAST_INSERT_ID();", row, transaction);
        await PayrollDataTableStore.SyncPayRunEmployeeLinesAsync(connection, transaction, row);
    }

    private static List<PayrollValidationIssue> ValidatePayRunInputs(int payRunId, CreatePayRunRequest request, string runType, List<PayRunSourceEmployee> employees, Dictionary<int, PayRunAttendance> attendance, string setupJson)
    {
        var issues = new List<PayrollValidationIssue>();
        var setup = ReadPayrollSetup(setupJson);
        if (employees.Count == 0)
            issues.Add(Issue(payRunId, null, "", "Run", "Critical", "Employee Master Validation", "No active employees are available for this client.", true));
        if (setup.Components.Count == 0)
            issues.Add(Issue(payRunId, null, "", "Run", "Critical", "Salary Structure Validation", "No salary components are configured.", true));
        if (runType == "Regular" && request.AttendanceGroupId > 0 && request.IncludedEmployeeIds.Count == 0)
            issues.Add(Issue(payRunId, null, "", "Run", "Critical", "Attendance Policy", "Attendance policy has no mapped employees. Select a policy with employees before running payroll.", true));
        // Effective template formulas are validated during calculation; unused global masters must not block this client.
        foreach (var employee in employees)
        {
            if (runType == "Regular" && attendance.TryGetValue(employee.Id, out var policyAttendance))
            {
                if (!string.IsNullOrWhiteSpace(policyAttendance.PolicyError))
                    issues.Add(Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Critical", "Attendance Policy", policyAttendance.PolicyError, true));
                if (OvertimeIssue(employee, setup, policyAttendance.Overtime) is { } overtimeIssue)
                    issues.Add(Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Critical", "Overtime", overtimeIssue, true));
            }
            if(runType=="Regular"&&attendance.TryGetValue(employee.Id,out var supplied)&&supplied.PresentDays is null)
            {
                employee.PayableOnlyAttendance=supplied.PayableOnlyEvidence;
                employee.AttendancePolicySnapshot=supplied.PolicySnapshot;
                try { ValidatePayableOnlyCalculation(employee,setup,AttendanceWorkingDays(supplied,request.TotalWorkingDays),supplied.PayableDays); }
                catch(InvalidOperationException error) { issues.Add(Issue(payRunId,employee.Id,employee.EmployeeCode,"Employee","Critical","Actual presence unavailable",error.Message,true)); }
            }
            if (string.IsNullOrWhiteSpace(employee.EmployeeCode))
                issues.Add(Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Critical", "Employee Master Validation", "Employee code is missing.", true));
            if (string.IsNullOrWhiteSpace(employee.FirstName))
                issues.Add(Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Critical", "Employee Master Validation", "Employee name is missing.", true));
            var missingGender = string.IsNullOrWhiteSpace(employee.Gender);
            var missingDob = employee.PayrollDateOfBirth is null;
            if (missingGender || missingDob)
            {
                var message = missingGender && missingDob ? "Gender and date of birth are missing."
                    : missingGender ? "Gender is missing." : "Date of birth is missing.";
                var warning = Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Warning", "Employee Master Validation", message, false);
                warning.IssueType = "MissingPersonalData";
                issues.Add(warning);
            }
            if (string.IsNullOrWhiteSpace(employee.Department))
                issues.Add(Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Warning", "Employee Master Validation", "Department is missing; reporting and GL allocation may be incomplete.", false));
            if (employee.WorkLocationId <= 0)
                issues.Add(Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Warning", "Employee Master Validation", "Work location is missing; state-wise statutory logic may be incomplete.", false));
            if (runType == "Regular" && !attendance.ContainsKey(employee.Id))
                issues.Add(Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Critical", "Attendance Freeze", "Monthly attendance is missing for the pay period.", true));
            if (runType == "Regular" && attendance.TryGetValue(employee.Id, out var attendanceRow) && attendanceRow.WorkingDays > 31)
                issues.Add(Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Critical", "Attendance Freeze", "Attendance cycle cannot exceed 31 days in any payroll month.", true));
            if (employee.LocationParts is null && employee.AnnualCtc <= 0 && employee.SalaryComponents.Count == 0 && string.IsNullOrWhiteSpace(employee.SalaryStructureId))
                issues.Add(Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Critical", "Salary Structure Validation", "Employee has no annual CTC, salary components, or salary structure.", true));
            if (setup.ProfessionalTax.Enabled && string.IsNullOrWhiteSpace(FirstText(employee.PersonalState, employee.WorkState, setup.ProfessionalTax.DefaultState)))
                issues.Add(Issue(payRunId, employee.Id, employee.EmployeeCode, "Employee", "Warning", "Professional Tax", "State is missing while Professional Tax is enabled.", false));
        }
        return issues;
    }

    private static IEnumerable<PayrollValidationIssue> ValidateFormulaMasters(int payRunId, List<PayrollComponent> components)
    {
        var issues = new List<PayrollValidationIssue>();
        var knownCodes = components.Select(component => component.Code).Concat(components.Select(component => component.Id)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var component in components.Where(component => component.Active && NormalizeCalculationType(component.CalculationType) == "Formula"))
        {
            var formula = FirstText(component.Formula, component.Value);
            if (string.IsNullOrWhiteSpace(formula))
            {
                issues.Add(Issue(payRunId, null, "", "Run", "Critical", "Formula Validation", $"{component.Code} has formula calculation type but no formula.", true));
                continue;
            }
            foreach (var token in FormulaReferences(formula).Where(token => !KnownFormulaTokens.Contains(token) && !EmployeeSkillFormula.IsToken(token)).Distinct(StringComparer.OrdinalIgnoreCase))
            {
                if (!knownCodes.Contains(token) && !IsKnownDerivedComponentToken(token, knownCodes))
                    issues.Add(Issue(payRunId, null, "", "Run", "Critical", "Formula Validation", $"{component.Code} formula references missing component/token {token}.", true));
                var dependencyToken = BaseComponentToken(token);
                var dependency = components.FirstOrDefault(item => item.Code.Equals(dependencyToken, StringComparison.OrdinalIgnoreCase) || item.Id.Equals(dependencyToken, StringComparison.OrdinalIgnoreCase));
                if (dependency is not null && dependency.Priority >= component.Priority)
                    issues.Add(Issue(payRunId, null, "", "Run", "Warning", "Formula Validation", $"{component.Code} depends on {dependency.Code}, but dependency priority is not earlier.", false));
            }
        }
        return issues;
    }

    private static bool IsKnownDerivedComponentToken(string token, HashSet<string> knownCodes) =>
        knownCodes.Contains(BaseComponentToken(token));

    private static string BaseComponentToken(string token)
    {
        foreach (var suffix in new[] { "_EARNED", "_MONTHLY" })
            if (token.EndsWith(suffix, StringComparison.OrdinalIgnoreCase))
                return token[..^suffix.Length];
        return token;
    }

    private static PayrollValidationIssue Issue(int payRunId, int? employeeId, string employeeCode, string scope, string severity, string stepName, string message, bool blocking) => new()
    {
        PayRunId = payRunId,
        EmployeeId = employeeId,
        EmployeeCode = employeeCode ?? "",
        Scope = scope,
        Severity = severity,
        StepName = stepName,
        Message = message,
        IsBlocking = blocking,
        DataJson = "{}"
    };

    private static Task WriteValidationIssuesAsync(MySqlConnection connection, MySqlTransaction transaction, List<PayrollValidationIssue> issues) =>
        issues.Count == 0
            ? Task.CompletedTask
            : connection.ExecuteAsync(@"INSERT INTO payroll_validation_issues (PayRunId,EmployeeId,EmployeeCode,Scope,IssueType,Severity,StepName,Message,DataJson,IsBlocking)
VALUES (@PayRunId,@EmployeeId,@EmployeeCode,@Scope,@IssueType,@Severity,@StepName,@Message,@DataJson,@IsBlocking);", issues.Select(issue => new { issue.PayRunId, issue.EmployeeId, EmployeeCode = Trunc(issue.EmployeeCode, 50), Scope = Trunc(issue.Scope, 40), IssueType = Trunc(issue.IssueType, 40), Severity = Trunc(issue.Severity, 20), StepName = Trunc(issue.StepName, 160), Message = Trunc(issue.Message, 1000), issue.DataJson, issue.IsBlocking }), transaction);

    private static Task WritePipelineStepLogsAsync(MySqlConnection connection, MySqlTransaction transaction, int payRunId, string performedBy, List<PayrollValidationIssue> issues)
    {
        var now = DateTime.UtcNow;
        var rows = PayrollPipelineSteps.Select(step =>
        {
            var stepIssues = issues.Where(issue => issue.StepName.Equals(step.Name, StringComparison.OrdinalIgnoreCase)).ToList();
            var blocking = stepIssues.Any(issue => issue.IsBlocking);
            var warnings = stepIssues.Where(issue => !issue.IsBlocking).Select(issue => issue.Message).Take(5).ToArray();
            return new PayRunStepLog
            {
                PayRunId = payRunId,
                StepNumber = step.Number,
                StepName = step.Name,
                StartTime = now.AddMilliseconds(step.Number),
                EndTime = now.AddMilliseconds(step.Number + 1),
                DurationMs = 1,
                InputJson = "{}",
                RuleJson = JsonSerializer.Serialize(new { stage = step.Name, version = "1.0" }),
                FormulaJson = "{}",
                OldValueJson = "{}",
                NewValueJson = "{}",
                OutputJson = JsonSerializer.Serialize(new { warningCount = warnings.Length }),
                Status = blocking ? "Failed" : "Success",
                Warning = Trunc(string.Join(" | ", warnings), 1000),
                ErrorMessage = blocking ? Trunc(string.Join(" | ", stepIssues.Where(issue => issue.IsBlocking).Select(issue => issue.Message).Take(3)), 1000) : "",
                PerformedBy = performedBy,
                MachineName = Environment.MachineName,
                Version = "1.0"
            };
        }).ToList();
        return connection.ExecuteAsync(@"INSERT INTO payrun_step_logs (PayRunId,EmployeeId,StepNumber,StepName,StartTime,EndTime,DurationMs,InputJson,RuleJson,FormulaJson,OldValueJson,NewValueJson,OutputJson,Status,Warning,ErrorMessage,PerformedBy,MachineName,Version)
VALUES (@PayRunId,@EmployeeId,@StepNumber,@StepName,@StartTime,@EndTime,@DurationMs,@InputJson,@RuleJson,@FormulaJson,@OldValueJson,@NewValueJson,@OutputJson,@Status,@Warning,@ErrorMessage,@PerformedBy,@MachineName,@Version);", rows, transaction);
    }

    private static async Task WriteCalculationTracesAsync(MySqlConnection connection, MySqlTransaction transaction, PayRunEmployee row, int totalWorkingDays)
    {
        var traces = new List<PayrollCalculationTrace>();
        var factor = totalWorkingDays <= 0 || row.IsSkipped ? 0 : (decimal)row.PayableDays / totalWorkingDays;
        using var document = JsonDocument.Parse(string.IsNullOrWhiteSpace(row.DetailsJson) ? "[]" : row.DetailsJson);
        var order = 1;
        foreach (var element in document.RootElement.EnumerateArray())
        {
            var code = Text(element, "Id");
            if (string.IsNullOrWhiteSpace(code)) continue;
            var category = Text(element, "Category");
            var hasBonus = element.TryGetProperty("periodBonus", out var bonus);
            traces.Add(new PayrollCalculationTrace
            {
                PayRunId = row.PayRunId,
                EmployeeId = row.EmployeeId,
                EmployeeCode = row.EmployeeCode,
                ComponentCode = code,
                ComponentName = Text(element, "Name", code),
                ParentComponentCode = category == "Summary" ? "" : "GROSS",
                TraceOrder = order++,
                RuleUsed = hasBonus ? "Calculated period bonus" : category,
                FormulaUsed = hasBonus ? Trunc(Text(bonus, "Formula"), 500) : element.TryGetProperty("rate", out _) ? "Daily rate * attendance payable days" : element.TryGetProperty("pfPolicy", out _) ? "Sum of effective PF segments; round once after aggregation" : Bool(element, "ProRata", false) ? "MonthlyAmount * PayableDays / TotalWorkingDays" : "Configured amount",
                BaseAmount = NumberFrom(hasBonus ? Text(bonus, "baseAmount") : Text(element, "monthlyAmount")),
                Factor = Bool(element, "ProRata", false) ? factor : 1,
                CalculatedAmount = NumberFrom(Text(element, "amount")),
                InputJson = JsonSerializer.Serialize(new { row.PayableDays, TotalWorkingDays = totalWorkingDays, row.PresentDays }),
                OutputJson = element.GetRawText()
            });
        }
        if (traces.Count > 0)
            await connection.ExecuteAsync(@"INSERT INTO payroll_calculation_traces (PayRunId,EmployeeId,EmployeeCode,ComponentCode,ComponentName,ParentComponentCode,TraceOrder,RuleUsed,FormulaUsed,BaseAmount,Factor,CalculatedAmount,InputJson,OutputJson)
VALUES (@PayRunId,@EmployeeId,@EmployeeCode,@ComponentCode,@ComponentName,@ParentComponentCode,@TraceOrder,@RuleUsed,@FormulaUsed,@BaseAmount,@Factor,@CalculatedAmount,@InputJson,@OutputJson);", traces, transaction);
    }

    private sealed record TdsProjectionAvailability(int ClientId, string FinancialYear, TaxProjectionSetting? Setting, bool HasActiveTaxMaster);

    private static async Task<TdsProjectionAvailability> LoadTdsProjectionAvailabilityAsync(MySqlConnection connection, MySqlTransaction transaction, int clientId, string payPeriod)
    {
        var financialYear=FinancialYearFromPayPeriod(payPeriod);
        var setting=await connection.QueryFirstOrDefaultAsync<TaxProjectionSetting>(@"SELECT enabled AS Enabled, project_monthly_tds AS ProjectMonthlyTds, tax_deduction_component_code AS TaxDeductionComponentCode FROM tax_client_settings WHERE client_id=@ClientId AND financial_year=@FinancialYear AND active=TRUE LIMIT 1",new{ClientId=clientId,FinancialYear=financialYear},transaction);
        var active=setting is null && await connection.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM tax_rule_versions WHERE financial_year=@FinancialYear AND active=TRUE",new{FinancialYear=financialYear},transaction)>0;
        return new(clientId,financialYear,setting,active);
    }

    private async Task<TdsProjectionResult> CalculateMonthlyTdsAsync(MySqlConnection connection, MySqlTransaction transaction, PayRunSourceEmployee employee, PayRunEmployee preliminaryRow, string payPeriod, bool persistSnapshot = true, Action<object>? recordInputs = null, TdsProjectionAvailability? availability = null, string? setupJson = null, DateTime? paymentDate = null)
    {
        var taxPeriod = paymentDate?.ToString("yyyy-MM", CultureInfo.InvariantCulture) ?? payPeriod;
        var financialYear = FinancialYearFromPayPeriod(taxPeriod);
        availability ??= await LoadTdsProjectionAvailabilityAsync(connection,transaction,employee.ClientId,taxPeriod);
        if(availability.ClientId!=employee.ClientId||availability.FinancialYear!=financialYear)throw new InvalidOperationException("Tax availability belongs to another client or financial year.");
        var taxSetting = availability.Setting;
        var componentCode = FirstText(taxSetting?.TaxDeductionComponentCode ?? "", "TDS").ToUpperInvariant();
        recordInputs?.Invoke(new { financialYear,taxSetting,componentCode });
        var excludedIds = EmployeeStatutorySelections.Excluded(employee.PersonalJson);
        if (excludedIds.Count > 0)
        {
            using var details = JsonDocument.Parse(preliminaryRow.DetailsJson);
            var taxCodes = details.RootElement.EnumerateArray().Where(line => IsDeductionCategory(Text(line, "Category"))
                    && IsTaxDeduction(Text(line, "Id"), Text(line, "StatutoryType"), componentCode))
                .Select(line => Text(line, "Id")).ToHashSet(StringComparer.OrdinalIgnoreCase);
            if (taxCodes.Count > 0 && ReadPayrollSetup(setupJson ?? await PayrollDataTableStore.GetSetupJsonAsync(connection, transaction)).Components
                    .Any(component => IsDeductionCategory(component.Category) && excludedIds.Contains(component.Id) && taxCodes.Contains(component.Code)))
                return new TdsProjectionResult(0, componentCode);
        }
        if (taxSetting is null)
        {
            var hasActiveTaxMaster = availability.HasActiveTaxMaster;
            recordInputs?.Invoke(new { hasActiveTaxMaster });
        }
        if (taxSetting is { Enabled: false } or { ProjectMonthlyTds: false } || taxSetting is null && !availability.HasActiveTaxMaster)
        {
            if (!string.IsNullOrEmpty(employee.SalaryInputTemplateId) && employee.SalaryInputTemplateId != employee.SalaryStructureId)
                await ReadSourceTdsAsync(connection, transaction, employee, payPeriod, setupJson ?? await PayrollDataTableStore.GetSetupJsonAsync(connection, transaction));
            // No projection: the matching employee input is already included by the template.
            return new TdsProjectionResult(0, componentCode);
        }
        var (fyStart, _) = FinancialYearRangeFromCode(financialYear);
        var history = (await connection.QueryAsync<PayRunEmployee>(@"SELECT p.* FROM payrunemployees p JOIN payruns r ON r.Id=p.PayRunId
WHERE p.EmployeeId=@EmployeeId AND r.ClientId=@ClientId AND r.Id<>@RunId
AND COALESCE(p.PaymentDate,r.PayDate)>=@StartDate
AND (COALESCE(p.PaymentDate,r.PayDate)<@PaymentDate OR (p.PaymentDate IS NOT NULL AND p.PaymentDate=@PaymentDate) OR (COALESCE(p.PaymentDate,r.PayDate)=@PaymentDate AND r.PayPeriod<@PayPeriod))
AND r.Status IN ('Approved','Partially Paid','Paid') AND p.IsSkipped=FALSE ORDER BY r.Id", new { EmployeeId = employee.Id, employee.ClientId, StartDate = fyStart, PaymentDate = paymentDate ?? DateTime.ParseExact(payPeriod+"-01","yyyy-MM-dd",CultureInfo.InvariantCulture), PayPeriod = payPeriod, RunId=preliminaryRow.PayRunId }, transaction)).ToList();
        var months = RemainingFinancialYearMonths(taxPeriod, financialYear);
        var annualGross = history.Sum(row => TaxableSnapshotValue(row, false)) + TaxableSnapshotValue(preliminaryRow, false) + TaxableSnapshotValue(preliminaryRow, true) * (months - 1);
        var historyIds = history.Select(row => row.Id).ToArray();
        var tdsAlreadyDeducted = historyIds.Length == 0 ? 0 : await connection.ExecuteScalarAsync<decimal>(@"
SELECT COALESCE(SUM(l.Amount),0)
FROM payrunemployeelines l
WHERE l.PayRunEmployeeId IN @HistoryIds AND (l.StatutoryType='TDS' OR l.ComponentCode=@ComponentCode OR l.ComponentCode='TDS');", new { HistoryIds=historyIds, ComponentCode=componentCode }, transaction);
        var annualComponents = new Dictionary<string, decimal>(StringComparer.OrdinalIgnoreCase);
        foreach (var historical in history) AddTaxableComponents(annualComponents, historical, 0);
        AddTaxableComponents(annualComponents, preliminaryRow, months - 1);
        var result = await taxEngineRepository.ComputeAsync(new TaxComputationRequest
        {
            PayRunId = preliminaryRow.PayRunId,
            EmployeeId = employee.Id,
            ClientId = employee.ClientId,
            FinancialYear = financialYear,
            PayPeriod = payPeriod,
            PaymentDate = paymentDate,
            AnnualGrossSalary = annualGross,
            AnnualTaxableComponents = annualComponents,
            TdsAlreadyDeducted = tdsAlreadyDeducted
        }, connection, transaction, persistSnapshot);
        if (result is null) throw new InvalidOperationException($"No effective published tax rule exists for {financialYear}, period {payPeriod}.");
        var amount = result.MonthlyTds;
        var sourceTds = await ReadSourceTdsAsync(connection, transaction, employee, payPeriod,
            setupJson ?? await PayrollDataTableStore.GetSetupJsonAsync(connection, transaction));
        if (sourceTds is not null)
        {
            sourceTds = sourceTds with { ProjectedMonthlyTds = amount };
            result.SnapshotJson = await RecordSourceTdsAsync(connection, transaction, preliminaryRow, result.SnapshotJson, sourceTds, persistSnapshot);
            amount = sourceTds.Amount;
            componentCode = sourceTds.ComponentCode;
        }
        if(recordInputs is not null)
        {
            var taxSnapshot=StableProjectedTaxInputs(result.SnapshotJson);
            recordInputs(new {history,tdsAlreadyDeducted,annualGross,months,taxSnapshot});
        }
        return new TdsProjectionResult(amount, componentCode, true, sourceTds);
    }

    private static bool IsTaxDeduction(string code, string statutoryType, string projectedCode) =>
        statutoryType.Equals("TDS", StringComparison.OrdinalIgnoreCase) || code.Equals(projectedCode, StringComparison.OrdinalIgnoreCase) || code == "TDS";

    private static decimal TaxableSnapshotValue(PayRunEmployee row, bool monthly)
    {
        using var document = JsonDocument.Parse(row.DetailsJson);
        foreach (var line in document.RootElement.EnumerateArray())
            if (Text(line, "Id") == "TAXABLE_PAY") return NumberFrom(Text(line, monthly ? "monthlyAmount" : "amount"));
        // Historical rows predate the taxable snapshot; do not rewrite those paid runs.
        return monthly ? row.MonthlyGross : row.GrossPay + row.OneTimeEarnings;
    }

    private static void AddTaxableComponents(Dictionary<string, decimal> components, PayRunEmployee row, int futureMonths)
    {
        using var document = JsonDocument.Parse(row.DetailsJson);
        var summary = document.RootElement.EnumerateArray().FirstOrDefault(line => Text(line, "Id") == "TAXABLE_PAY");
        if (summary.ValueKind != JsonValueKind.Object || !summary.TryGetProperty("taxableComponents",out var lines)) return;
        foreach (var line in lines.EnumerateArray())
        {
            var code = Text(line, "code");
            components[code] = components.GetValueOrDefault(code) + NumberFrom(Text(line, "amount"))
                + futureMonths * NumberFrom(Text(line, "monthlyAmount"));
        }
    }

    private static int RemainingFinancialYearMonths(string payPeriod, string financialYear)
    {
        if (!DateTime.TryParse($"{payPeriod}-01", CultureInfo.InvariantCulture, DateTimeStyles.None, out var periodDate)) return 12;
        var (_, fyEnd) = FinancialYearRangeFromCode(financialYear);
        return Math.Max(1, ((fyEnd.Year - periodDate.Year) * 12) + fyEnd.Month - periodDate.Month + 1);
    }

    private static async Task WriteReconciliationResultsAsync(MySqlConnection connection, MySqlTransaction transaction, int payRunId)
    {
        await connection.ExecuteAsync("DELETE FROM payroll_reconciliation_results WHERE PayRunId=@PayRunId", new { PayRunId = payRunId }, transaction);
        var employees = (await connection.QueryAsync<PayRunEmployee>("SELECT * FROM payrunemployees WHERE PayRunId=@PayRunId AND IsSkipped=FALSE", new { PayRunId = payRunId }, transaction)).ToList();
        var rows = new List<PayrollReconciliationResult>();
        foreach (var employee in employees)
        {
            var expectedNet = Math.Max(0, employee.GrossPay + employee.OneTimeEarnings - employee.StatutoryDeductions - employee.OneTimeDeductions);
            rows.Add(Recon(payRunId, ReconciliationNetEmployeePrefix + employee.EmployeeCode, expectedNet, employee.NetPay, new { employee.EmployeeId, employee.EmployeeCode }));
        }
        rows.Add(Recon(payRunId, ReconciliationRunNet, employees.Sum(employee => employee.NetPay), await connection.ExecuteScalarAsync<decimal>("SELECT COALESCE(NetPay,0) FROM payruns WHERE Id=@PayRunId", new { PayRunId = payRunId }, transaction), new { count = employees.Count }));
        rows.Add(Recon(payRunId, ReconciliationRunGross, employees.Sum(employee => employee.GrossPay + employee.OneTimeEarnings), await connection.ExecuteScalarAsync<decimal>("SELECT COALESCE(PayrollCost,0) FROM payruns WHERE Id=@PayRunId", new { PayRunId = payRunId }, transaction), new { count = employees.Count }));
        var runPeriod = await connection.QuerySingleAsync<(int Days, int ClientId, string Period)>("SELECT TotalWorkingDays, ClientId, PayPeriod FROM payruns WHERE Id=@PayRunId", new { PayRunId = payRunId }, transaction);
        var totalWorkingDays = runPeriod.Days;
        var employeePeriods = await ReadReconciliationEmployeeDivisorsAsync(connection, transaction, payRunId);
        rows.Add(Recon(payRunId, ReconciliationAttendance, 0, employees.Count(employee => ReconciliationInvalidPayable(employee, runPeriod.ClientId,
            runPeriod.Period, employeePeriods.GetValueOrDefault(employee.EmployeeId, totalWorkingDays))), new { count = employees.Count, totalWorkingDays }));
        var debit = employees.Sum(employee => employee.GrossPay + employee.OneTimeEarnings);
        var credit = employees.Sum(employee => employee.NetPay + employee.StatutoryDeductions + employee.OneTimeDeductions);
        rows.Add(Recon(payRunId, ReconciliationGl, debit, credit, new { debit, credit }));
        await AddStatutoryReconciliationsAsync(connection, transaction, payRunId, rows);
        // Keep large payroll reviews in the same transaction without a round trip for each check.
        foreach (var batch in rows.Chunk(250))
        {
            var args = new DynamicParameters(new { PayRunId = payRunId });
            var values = new string[batch.Length];
            for (var index = 0; index < batch.Length; index++)
            {
                var row = batch[index];
                args.Add($"CheckName{index}", row.CheckName);
                args.Add($"ExpectedAmount{index}", row.ExpectedAmount);
                args.Add($"ActualAmount{index}", row.ActualAmount);
                args.Add($"DifferenceAmount{index}", row.DifferenceAmount);
                args.Add($"Status{index}", row.Status);
                args.Add($"DetailsJson{index}", row.DetailsJson);
                values[index] = $"(@PayRunId,@CheckName{index},@ExpectedAmount{index},@ActualAmount{index},@DifferenceAmount{index},@Status{index},@DetailsJson{index})";
            }
            await connection.ExecuteAsync($"""
                INSERT INTO payroll_reconciliation_results (PayRunId,CheckName,ExpectedAmount,ActualAmount,DifferenceAmount,Status,DetailsJson)
                VALUES {string.Join(",", values)};
                """, args, transaction);
        }
    }

    private static async Task AddStatutoryReconciliationsAsync(MySqlConnection connection, MySqlTransaction transaction, int payRunId, List<PayrollReconciliationResult> rows)
    {
        var lineRows = (await connection.QueryAsync<StatutoryLineTotal>(@"
SELECT l.ComponentCode, COALESCE(l.StatutoryType,'None') StatutoryType, COALESCE(SUM(l.Amount),0) Amount
FROM payrunemployeelines l JOIN payrunemployees p ON p.Id=l.PayRunEmployeeId
WHERE l.PayRunId=@PayRunId AND p.IsSkipped=FALSE
GROUP BY l.ComponentCode, l.StatutoryType;", new { PayRunId = payRunId }, transaction)).ToList();
        var snapshots = await connection.QueryAsync<string>("SELECT CAST(DetailsJson AS CHAR) FROM payrunemployees WHERE PayRunId=@PayRunId AND IsSkipped=FALSE", new { PayRunId = payRunId }, transaction);
        var expected = new List<StatutoryLineTotal>();
        foreach (var json in snapshots)
        {
            using var document = JsonDocument.Parse(json);
            expected.AddRange(document.RootElement.EnumerateArray().Select(line => new StatutoryLineTotal(Text(line, "Id"), Text(line, "StatutoryType", "None"), NumberFrom(Text(line, "amount")))));
        }
        foreach (var check in StatutoryReconciliationChecks)
        {
            rows.Add(Recon(payRunId, check.Name, expected.Where(check.Matches).Sum(row => row.Amount), lineRows.Where(check.Matches).Sum(row => row.Amount),
                new { source = "Frozen calculation DetailsJson versus payrunemployeelines; not statutory eligibility certification" }));
        }
        var taxRows = (await connection.QueryAsync<(int EmployeeId, decimal Expected, decimal Actual, long SnapshotId)>(@"
SELECT t.employee_id, t.monthly_tds, COALESCE(SUM(CASE WHEN l.StatutoryType='TDS' OR l.ComponentCode='TDS' THEN l.Amount ELSE 0 END),0),t.id
FROM tax_computation_snapshots t
JOIN (SELECT employee_id,MAX(id) id FROM tax_computation_snapshots WHERE pay_run_id=@PayRunId GROUP BY employee_id) latest ON latest.id=t.id
JOIN payrunemployees p ON p.PayRunId=t.pay_run_id AND p.EmployeeId=t.employee_id AND p.IsSkipped=FALSE
LEFT JOIN payrunemployeelines l ON l.PayRunEmployeeId=p.Id
GROUP BY t.id,t.employee_id,t.monthly_tds", new { PayRunId = payRunId }, transaction)).ToArray();
        var withholding = taxRows.Length == 0 ? new Dictionary<long, string?>() :
            (await connection.QueryAsync<(long Id, string? Json)>(@"SELECT id Id,CAST(JSON_EXTRACT(snapshot_json,'$.payrollWithholding') AS CHAR) Json
FROM tax_computation_snapshots WHERE pay_run_id=@PayRunId AND id IN @Ids",
                new { PayRunId = payRunId, Ids = taxRows.Select(row => row.SnapshotId).ToArray() }, transaction)).ToDictionary(row => row.Id, row => row.Json);
        foreach (var row in taxRows)
        {
            var json = withholding.GetValueOrDefault(row.SnapshotId);
            var source = string.IsNullOrEmpty(json) || json == "null" ? null : JsonSerializer.Deserialize<ReviewedSourceTdsEvidence>(json, ExcelPayslipRepository.JsonOptions);
            if (source is null) rows.Add(Recon(payRunId, ReconciliationTdsEmployeePrefix + row.EmployeeId, row.Expected, row.Actual, new { row.EmployeeId }));
            else
            {
                if (source.EmployeeId != row.EmployeeId || decimal.Round(source.Amount, 2, MidpointRounding.AwayFromZero) != row.Expected)
                    throw new InvalidOperationException("The reviewed source withholding differs from the native tax snapshot. Review the draft before approval.");
                rows.Add(Recon(payRunId, ReconciliationWithholdingEmployeePrefix + row.EmployeeId, row.Expected, row.Actual,
                    new { row.EmployeeId, source.Amount, source.ProjectedMonthlyTds, source.SourceBatchId, source.SourceRowId, source.ImportId }));
            }
        }
    }

    private static async Task EnsureReconciledAsync(MySqlConnection connection, MySqlTransaction transaction, int payRunId)
    {
        await WriteReconciliationResultsAsync(connection, transaction, payRunId);
        var failed = (await connection.QueryAsync<string>("SELECT CheckName FROM payroll_reconciliation_results WHERE PayRunId=@PayRunId AND Status='Failed'", new { PayRunId = payRunId }, transaction)).ToList();
        if (failed.Count > 0) throw new InvalidOperationException("Payroll reconciliation failed: " + string.Join("; ", failed.Take(5)) + ". Review diagnostics before approval.");
    }

    private static PayrollReconciliationResult Recon(int payRunId, string name, decimal expected, decimal actual, object details)
    {
        var difference = decimal.Round(actual - expected, 2);
        return new PayrollReconciliationResult
        {
            PayRunId = payRunId,
            CheckName = name,
            ExpectedAmount = decimal.Round(expected, 2),
            ActualAmount = decimal.Round(actual, 2),
            DifferenceAmount = difference,
            Status = Math.Abs(difference) <= 0.01m ? "Passed" : "Failed",
            DetailsJson = JsonSerializer.Serialize(details)
        };
    }

    private static Task RefreshTotalsAsync(MySqlConnection connection, MySqlTransaction transaction, int payRunId) =>
        connection.ExecuteAsync(@"
UPDATE payruns r
JOIN (SELECT PayRunId, COALESCE(SUM(GrossPay + OneTimeEarnings), 0) AS PayrollCost, COALESCE(SUM(NetPay), 0) AS NetPay FROM payrunemployees WHERE PayRunId = @PayRunId GROUP BY PayRunId) e ON e.PayRunId = r.Id
SET r.PayrollCost = e.PayrollCost, r.NetPay = e.NetPay
WHERE r.Id = @PayRunId;", new { PayRunId = payRunId }, transaction);

    private static async Task ApplyPreviousRunComparisonAsync(MySqlConnection connection, PayRun payRun)
    {
        if (PreviousRegularPayrollPeriods(payRun) is not { } periods || payRun.Employees.Count == 0) return;
        var employeeIds = payRun.Employees.Where(employee => !employee.IsSkipped).Select(employee => employee.EmployeeId).Distinct().ToArray();
        var snapshots = employeeIds.Length == 0 ? [] : (await connection.QueryAsync<PriorRegularNetSnapshot>(@"
SELECT p.EmployeeId, r.PayPeriod, r.Id RunId, p.Id ResultId, r.Status, p.NetPay,
       p.PayableDays, p.GrossPay, p.OneTimeEarnings, p.StatutoryDeductions, p.OneTimeDeductions,
       CASE WHEN r.PayPeriod = @Last THEN CAST(p.DetailsJson AS CHAR) END AS DetailsJson
FROM payrunemployees p JOIN payruns r ON r.Id = p.PayRunId AND r.ClientId = p.ClientId
WHERE r.ClientId = @ClientId AND r.RunType = 'Regular' AND p.IsSkipped = FALSE
  AND r.PayPeriod IN @Periods AND p.EmployeeId IN @EmployeeIds
  AND r.Status IN ('Draft', 'Pending Approval', 'Approved', 'Partially Paid', 'Paid');",
            new { payRun.ClientId, periods.Last, Periods = new[] { periods.Last, periods.SecondLast }, EmployeeIds = employeeIds })).AsList();
        ApplyPreviousRunComparison(payRun, snapshots);
    }

    internal sealed record PriorRegularNetSnapshot(int EmployeeId, string PayPeriod, int RunId, int ResultId, string Status, decimal NetPay)
    {
        public PriorRegularNetSnapshot() : this(0, "", 0, 0, "", 0) { }
        public decimal? PayableDays { get; init; }
        public decimal GrossPay { get; init; }
        public decimal OneTimeEarnings { get; init; }
        public decimal StatutoryDeductions { get; init; }
        public decimal OneTimeDeductions { get; init; }
        public string? DetailsJson { get; init; }
    }

    private static (string Last, string SecondLast)? PreviousRegularPayrollPeriods(PayRun payRun)
    {
        if (payRun.RunType != "Regular" || !DateTime.TryParseExact(payRun.PayPeriod + "-01", "yyyy-MM-dd",
            CultureInfo.InvariantCulture, DateTimeStyles.None, out var month) || month < new DateTime(1, 3, 1)) return null;
        return (month.AddMonths(-1).ToString("yyyy-MM", CultureInfo.InvariantCulture),
            month.AddMonths(-2).ToString("yyyy-MM", CultureInfo.InvariantCulture));
    }

    internal static void ApplyPreviousRunComparison(PayRun payRun, IReadOnlyCollection<PriorRegularNetSnapshot> snapshots)
    {
        if (PreviousRegularPayrollPeriods(payRun) is not { } periods) return;
        var saved = snapshots.GroupBy(snapshot => (snapshot.EmployeeId, snapshot.PayPeriod))
            .ToDictionary(group => group.Key, group => group.OrderByDescending(snapshot => snapshot.Status switch
            {
                "Approved" or "Partially Paid" or "Paid" => 2,
                "Pending Approval" => 1,
                _ => 0
            }).ThenByDescending(snapshot => snapshot.RunId).ThenByDescending(snapshot => snapshot.ResultId).First());
        foreach (var employee in payRun.Employees)
        {
            if (employee.IsSkipped)
            {
                employee.VarianceReason = "Excluded from current run";
                continue;
            }

            var hasLast = saved.TryGetValue((employee.EmployeeId, periods.Last), out var previous);
            var hasSecond = saved.TryGetValue((employee.EmployeeId, periods.SecondLast), out var older);
            var last = previous?.NetPay ?? 0;
            var second = older?.NetPay ?? 0;
            var average = hasLast && hasSecond ? decimal.Round((last + second) / 2, 2)
                : hasLast ? last : hasSecond ? second : (decimal?)null;
            employee.PreviousNetPay = hasLast ? last : null;
            employee.PreviousSecondNetPay = hasSecond ? second : null;
            employee.PreviousTwoMonthAverageNetPay = average;
            employee.NetPayVariance = hasLast ? employee.NetPay - last : null;
            employee.TwoMonthAverageVariance = employee.NetPay - average;
            employee.VariancePercent = hasLast && last != 0 ? decimal.Round((employee.NetPay - last) / last * 100, 2) : null;
            employee.TwoMonthAverageVariancePercent = average is null or 0 ? null : decimal.Round((employee.NetPay - average.Value) / average.Value * 100, 2);
            employee.VarianceReason = !hasLast ? "No saved regular payroll for the previous month" :
                employee.NetPay == last ? "No change" :
                ExplainNetPayChange(previous!, employee);
        }
    }

    internal static async Task ApplyLeaveBreakdownAsync(MySqlConnection connection, PayRun payRun)
    {
        if (payRun.RunType == "Off Cycle" || payRun.Employees.Count == 0)
            return;

        var employeeIds = payRun.Employees.Select(employee => employee.EmployeeId).Distinct().ToArray();
        var cycleRows = await connection.QueryAsync<EmployeeCycleRow>(@"
SELECT e.Id AS EmployeeId,
       " + EmployeeEmploymentRules.AssignedCycleDaySql("e", "@PayPeriod") + @" AS StartDay,
       " + EmployeeEmploymentRules.AssignedCycleDaySql("e", "@PayPeriod", true) + @" AS EndDay
FROM employees e
LEFT JOIN (
    SELECT age.employee_id, MIN(g.id) AS group_id
    FROM attendance_group_employees age
    JOIN attendance_groups g ON g.id=age.attendance_group_id AND g.client_id=@ClientId AND g.is_active=TRUE
    GROUP BY age.employee_id
) employee_group ON employee_group.employee_id=e.Id
LEFT JOIN attendance_groups g ON g.id=employee_group.group_id
WHERE e.ClientId=@ClientId AND e.Id IN @EmployeeIds;", new { payRun.ClientId, payRun.PayPeriod, EmployeeIds = employeeIds });
        var ranges = cycleRows.ToDictionary(row => row.EmployeeId, row => CycleRangeFor(payRun.PayPeriod, (int)row.StartDay, (int)row.EndDay));
        if (ranges.Count == 0) return;
        var minStart = ranges.Values.Min(row => row.Start);
        var maxEnd = ranges.Values.Max(row => row.End);
        var rows = await connection.QueryAsync<LeaveDailyBreakdownRow>(@"
SELECT a.employee_id AS EmployeeId,
       a.attendance_date AS AttendanceDate,
       a.status AS Code,
       COALESCE(lt.name, a.status) AS Name,
       COALESCE(lt.type, '') AS Type,
       a.payable_value AS PayableValue
FROM employee_daily_attendance a
LEFT JOIN leave_types lt ON lt.client_id = a.client_id AND lt.code = a.status
WHERE a.client_id = @ClientId
  AND a.attendance_date BETWEEN @StartDate AND @EndDate
  AND a.employee_id IN @EmployeeIds
  AND a.status <> 'Present';", new { payRun.ClientId, EmployeeIds = employeeIds, StartDate = minStart, EndDate = maxEnd });

        var scopedRows = rows.Where(row => ranges.TryGetValue(row.EmployeeId, out var range) && row.AttendanceDate.Date >= range.Start && row.AttendanceDate.Date <= range.End);
        var byEmployee = scopedRows.GroupBy(row => row.EmployeeId).ToDictionary(group => group.Key, group => group
            .GroupBy(row => new { row.Code, row.Name, row.Type })
            .Select(row => new PayRunLeaveBreakdown { Code = row.Key.Code, Name = row.Key.Name, Type = string.IsNullOrWhiteSpace(row.Key.Type) ? row.Sum(item => item.PayableValue) > 0 ? "Paid" : "Unpaid" : row.Key.Type, Days = row.Count(), PayableDays = row.Sum(item => item.PayableValue) })
            .ToList());

        foreach (var employee in payRun.Employees)
        {
            if (byEmployee.TryGetValue(employee.EmployeeId, out var breakdown))
                employee.LeaveBreakdown = breakdown;
        }
    }

    private static AttendanceCycleRange CycleRangeFor(string payPeriod, int startDay, int endDay)
    {
        var (start, end) = MonthlyPayrollCalendar.CycleRange(payPeriod, startDay, endDay);
        return new AttendanceCycleRange(start, end);
    }

    private static AttendanceCycleRange RecordedCycleRangeFor(string payPeriod, int startDay, int endDay)
    {
        var endMonth = DateTime.ParseExact(payPeriod + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture);
        var startMonth = startDay > 1 ? endMonth.AddMonths(-1) : endMonth;
        return new AttendanceCycleRange(startMonth.AddDays(ClampDay(startMonth, startDay) - 1),
            endMonth.AddDays(ClampDay(endMonth, endDay) - 1));
    }

    private static int ClampDay(DateTime month, int day) =>
        Math.Min(Math.Max(1, day), DateTime.DaysInMonth(month.Year, month.Month));

    private static async Task<List<PayRunAttendance>> GetPayRunAttendanceAsync(MySqlConnection connection, MySqlTransaction transaction,
        int clientId, string payPeriod, int? employeeId = null, bool includeApprovalState = true, bool usePolicyDivisor = false, bool includeOvertime = false)
    {
        var rows = await GetPayRunAttendanceCoreAsync(connection, transaction, clientId, payPeriod, employeeId, null, includeApprovalState,
            usePolicyCycle: usePolicyDivisor);
        if (usePolicyDivisor) await ApplyAttendanceCycleDivisorsAsync(connection, transaction, clientId, rows, payPeriod, includeApprovalState);
        if (includeOvertime) await LoadPayrollOvertimeAsync(connection, transaction, clientId, payPeriod, rows);
        return rows;
    }

    private static Task<List<PayRunAttendance>> GetSelectedPayRunAttendanceAsync(MySqlConnection connection,MySqlTransaction transaction,
        int clientId,string payPeriod,IReadOnlyList<int> employeeIds,bool includeApprovalState = true)
    {
        if(employeeIds.Count is <1 or >100 || employeeIds.Any(id=>id<=0) || employeeIds.Distinct().Count()!=employeeIds.Count)
            throw new InvalidOperationException("Select 1–100 distinct employee attendance inputs.");
        return GetPayRunAttendanceCoreAsync(connection,transaction,clientId,payPeriod,null,employeeIds,includeApprovalState);
    }

    private static async Task<List<PayRunAttendance>> GetPayRunAttendanceCoreAsync(MySqlConnection connection,MySqlTransaction transaction,
        int clientId,string payPeriod,int? employeeId,IReadOnlyList<int>? selectedEmployeeIds,bool includeApprovalState = true, bool usePolicyCycle = false)
    {
        var rows = await GetRawPayRunAttendanceCoreAsync(connection, transaction, clientId, payPeriod, employeeId, selectedEmployeeIds, usePolicyCycle);
        // What-if calculations keep native attendance validation without requiring
        // a final approval. Actual run creation, processing and approval stay gated.
        if (!includeApprovalState) return rows;
        // Keep unconfigured clients' existing attendance and payroll path unchanged.
        var approvalStates = await AttendanceApprovalStore.StatesAsync(connection, transaction, clientId, payPeriod, rows.Select(r => r.EmployeeId));
        if (approvalStates.Count > 0)
        {
            foreach (var row in rows)
            {
                if (approvalStates.TryGetValue(row.EmployeeId, out var state) && state != "Approved")
                    row.PolicyError = $"Attendance approval: {state}. PI and Project Cell approval are required before payroll. " + row.PolicyError;
            }
        }
        return rows;
    }

    private static async Task RequireAttendanceApprovalForRunAsync(MySqlConnection connection, MySqlTransaction transaction, int runId)
    {
        var run = await connection.QuerySingleAsync<PayRun>("SELECT * FROM payruns WHERE Id=@Id", new { Id = runId }, transaction);
        if (run.RunType == "Off Cycle") return;
        var ids = await connection.QueryAsync<int>("SELECT EmployeeId FROM payrunemployees WHERE PayRunId=@Id AND IsSkipped=FALSE", new { Id = runId }, transaction);
        await AttendanceApprovalStore.RequireApprovedAsync(connection, transaction, run.ClientId, run.PayPeriod, ids);
    }

    private static async Task<List<PayRunAttendance>> GetRawPayRunAttendanceCoreAsync(MySqlConnection connection,MySqlTransaction transaction,
        int clientId,string payPeriod,int? employeeId,IReadOnlyList<int>? selectedEmployeeIds,bool usePolicyCycle)
    {
        // Only the explicit batch-proof path filters a selected roster. Null
        // preserves the original SQL and client-level monthly/daily choice.
        var monthlySelection=selectedEmployeeIds is null?"":" AND employee_id IN @SelectedEmployeeIds";
        var monthlyRows = (await connection.QueryAsync<PayRunAttendance>(@"SELECT employee_id AS EmployeeId, working_days AS WorkingDays, TRUE AS FromMonthlySnapshot, present_days AS PresentDays, payable_days AS PayableDays, source_type AS SourceType,COALESCE(remarks,'') AS Remarks, 'Monthly snapshot' AS InputSource
FROM employee_monthly_attendance WHERE client_id=@ClientId AND attendance_month=@Month AND (@EmployeeId IS NULL OR employee_id=@EmployeeId)"+monthlySelection, new { ClientId = clientId, Month = payPeriod, EmployeeId = employeeId, SelectedEmployeeIds=selectedEmployeeIds }, transaction)).ToList();
        if(selectedEmployeeIds is null)
        {
            foreach(var monthly in monthlyRows)ReadPayableOnlyAttendance(monthly,clientId,payPeriod);
            var sourceValidation=new SourcePayableValidationCache();
            foreach (var monthly in monthlyRows) await ValidateSourcePayableOverrideAsync(connection, transaction, clientId, payPeriod, monthly,sourceValidation);
        }
        else foreach(var selectedId in selectedEmployeeIds)
        {
            // Match the singleton oracle's first failure in requested-ID order,
            // including different invalid source/provenance branches.
            var selectedRows=monthlyRows.Where(row=>row.EmployeeId==selectedId).ToArray();
            foreach(var monthly in selectedRows)ReadPayableOnlyAttendance(monthly,clientId,payPeriod);
            var sourceValidation=new SourcePayableValidationCache();
            foreach(var monthly in selectedRows)await ValidateSourcePayableOverrideAsync(connection,transaction,clientId,payPeriod,monthly,sourceValidation);
        }
        // Preserve the regular engine's client-level monthly/daily source choice when previewing one employee.
        var hasMonthly = monthlyRows.Count > 0 || (employeeId.HasValue||selectedEmployeeIds is not null) && await connection.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM employee_monthly_attendance WHERE client_id=@ClientId AND attendance_month=@Month)", new { ClientId = clientId, Month = payPeriod }, transaction);
        var periodStart = PayPeriodStart(payPeriod);
        var periodEnd = periodStart.AddMonths(1).AddDays(-1);
        var woVersions = (await AttendanceIntegrationRepository.ReadAsync(connection, transaction, clientId)).WeeklyOffRuleVersions;
        var applicable = woVersions.Any(v => v.EffectiveFrom.Date <= periodEnd.Date);
        if (hasMonthly && !applicable) return monthlyRows;
        // Proof callers retain their historical legacy range. Current calculations
        // must sum the same effective dates used for their denominator.
        const string assignedPolicy = @"EXISTS(SELECT 1 FROM attendance_group_employees m JOIN attendance_groups g ON g.id=m.attendance_group_id
 WHERE m.employee_id=e.Id AND g.client_id=e.ClientId AND g.is_active=TRUE)";
        var legacyCycle = usePolicyCycle ? EmployeeEmploymentRules.PolicyCycleSql("e", "@Month") : EmployeeEmploymentRules.AttendanceCycleDatesSql("@Month",
            $"IF({assignedPolicy},1,COALESCE({EmployeeEmploymentRules.AttendanceCyclePreferenceSql("e")},1))",
            $"IF({assignedPolicy},31,COALESCE({EmployeeEmploymentRules.AttendanceCyclePreferenceSql("e", endDay: true)},31))");
        List<PayRunAttendance> legacyDaily = hasMonthly ? [] : (await connection.QueryAsync<PayRunAttendance>(@"
 SELECT d.employee_id AS EmployeeId,
       COUNT(*) AS WorkingDays,
       COALESCE(SUM(CASE WHEN status='Present' THEN payable_value ELSE 0 END), 0) AS PresentDays,
       COALESCE(SUM(CASE WHEN status IN ('WO','H') THEN 1 ELSE payable_value END), 0) AS PayableDays,
       'Legacy daily attendance' AS InputSource,
       COALESCE(SUM(CASE WHEN status='WO' THEN 1 ELSE 0 END),0) AS WeeklyOffPayableUnits,
       COALESCE(SUM(CASE WHEN status='H' THEN 1 ELSE 0 END),0) AS HolidayPayableUnits
 FROM employee_daily_attendance d JOIN employees e ON e.Id=d.employee_id AND e.ClientId=d.client_id
 WHERE d.client_id=@ClientId AND d.attendance_date BETWEEN "+legacyCycle.Start+" AND "+legacyCycle.End+@"
 AND (@EmployeeId IS NULL OR d.employee_id=@EmployeeId)"+monthlySelection+@"
 GROUP BY d.employee_id;", new { ClientId = clientId, Month = payPeriod, EmployeeId = employeeId, SelectedEmployeeIds=selectedEmployeeIds }, transaction)).ToList();
        if (!applicable) return legacyDaily;

        var cycles = (await connection.QueryAsync<EmployeeCycleRow>(@"
 SELECT e.Id AS EmployeeId, " + EmployeeEmploymentRules.AssignedCycleDaySql("e", "@PayPeriod") + @" AS StartDay,
 " + EmployeeEmploymentRules.AssignedCycleDaySql("e", "@PayPeriod", true) + @" AS EndDay
FROM employees e
LEFT JOIN (SELECT membership.employee_id,MIN(g.id) AS group_id FROM attendance_group_employees membership
JOIN attendance_groups g ON g.id=membership.attendance_group_id AND g.client_id=@ClientId AND g.is_active=TRUE GROUP BY membership.employee_id) current_group ON current_group.employee_id=e.Id
LEFT JOIN attendance_groups g ON g.id=current_group.group_id
WHERE e.ClientId=@ClientId AND " + EmployeeEmploymentRules.EligibleInPolicyCycle("e", "@PayPeriod") + " AND (@EmployeeId IS NULL OR e.Id=@EmployeeId)"+(selectedEmployeeIds is null?"":" AND e.Id IN @SelectedEmployeeIds"), new { ClientId = clientId, PayPeriod = payPeriod, EmployeeId = employeeId, SelectedEmployeeIds=selectedEmployeeIds }, transaction)).ToList();
        if (cycles.Count == 0) return monthlyRows.Count > 0 ? monthlyRows : legacyDaily;
        var ranges = cycles.ToDictionary(c => c.EmployeeId, c => usePolicyCycle
            ? CycleRangeFor(payPeriod, (int)c.StartDay, (int)c.EndDay)
            : RecordedCycleRangeFor(payPeriod, (int)c.StartDay, (int)c.EndDay));
        var resolved = await WeeklyOffAttendanceService.ResolveAsync(connection, transaction, clientId, cycles.Select(c => c.EmployeeId).ToArray(), ranges.Values.Min(r => r.Start), ranges.Values.Max(r => r.End));
        var monthlyById = monthlyRows.ToDictionary(r => r.EmployeeId);
        var dailyById = legacyDaily.ToDictionary(r => r.EmployeeId);
        var result = new List<PayRunAttendance>();
        foreach (var cycle in cycles)
        {
            var range = ranges[cycle.EmployeeId];
            var saved = monthlyById.GetValueOrDefault(cycle.EmployeeId);
            // Explicit source authority replaces salary payable only for its bound month.
            // Do not add weekly-off/leave credits again or rewrite the dated presence ledger.
            if (saved?.SourceType == SourcePayableOverride.SourceType) { result.Add(saved); continue; }
            if(saved is {PresentDays:null} && woVersions.Any(v=>v.EffectiveFrom.Date<=range.End.Date))
            {
                saved.PolicyError="A published weekly-off policy requires recorded dated attendance. Reviewed payable-only source totals do not establish actual presence or weekly-off eligibility.";
                result.Add(saved);continue;
            }
            if (!woVersions.Any(v => v.EffectiveFrom.Date <= range.End.Date))
            {
                var legacy = hasMonthly ? saved : dailyById.GetValueOrDefault(cycle.EmployeeId);
                if (legacy is not null) result.Add(legacy);
                continue;
            }
            var days = resolved.Days.Where(d => d.EmployeeId == cycle.EmployeeId && d.Date >= range.Start && d.Date <= range.End).ToArray();
            var row = saved ?? new PayRunAttendance { EmployeeId = cycle.EmployeeId, WorkingDays = days.Length, PresentDays = days.Where(d => d.Status == "Present").Sum(d => d.PayableValue), PayableDays = days.Sum(d => d.PayableValue) };
            row.InputSource = saved is null ? "Dated daily attendance" : "Monthly snapshot validated against dated attendance";
            row.WeeklyOffPayableUnits = days.Where(d => d.Status == "WO").Sum(d => d.PayableValue);
            row.HolidayPayableUnits = days.Where(d => d.Status == "H").Sum(d => d.PayableValue);
            row.PolicyError = AttendancePolicyError(range.Start, range.End, days, saved?.PresentDays,
                usePolicyCycle ? null : saved?.PayableDays);
            row.PolicySnapshot = new(1, DateOnly.FromDateTime(range.Start), DateOnly.FromDateTime(range.End), saved is null ? "Date-wise" : "Monthly validated against dated attendance",
                woVersions.Where(v => v.EffectiveFrom.Date <= range.End.Date).ToArray(),
                days.Select(d => new PayrollAttendanceDaySnapshot(DateOnly.FromDateTime(d.Date), d.Status, d.PayableValue, d.RuleVersionId, d.RuleVersionNumber, d.Reason, d.WorkWeek, d.WorkWeekConfig,
                    d.PreviousWorkingDate is DateTime before ? DateOnly.FromDateTime(before) : null, d.NextWorkingDate is DateTime after ? DateOnly.FromDateTime(after) : null)).ToArray());
            result.Add(row);
        }
        return result;
    }

    internal static string AttendancePolicyError(DateTime start, DateTime end, IReadOnlyList<WeeklyOffResolvedDay> days, decimal? savedPresentDays, decimal? savedPayableDays)
    {
        if (days.Any(d => d.Pending)) return "Weekly-off attendance is unresolved; complete the adjacent attendance before payroll.";
        var expected = (end.Date - start.Date).Days + 1;
        if (days.Count != expected || days.Select(d => d.Date.Date).Distinct().Count() != expected)
            return "The published weekly-off policy needs recorded attendance for every day in the payroll cycle; monthly totals cannot identify weekly-off eligibility.";
        if (savedPayableDays.HasValue && days.Sum(d => d.PayableValue) != savedPayableDays.Value || savedPresentDays.HasValue && days.Where(d => d.Status == "Present").Sum(d => d.PayableValue) != savedPresentDays.Value)
            return "Stored monthly attendance does not match the effective weekly-off rules. Review and save the dated attendance before payroll; publishing a version does not rewrite attendance.";
        return "";
    }

    private static int AttendanceWorkingDays(PayRunAttendance? row, int fallback) =>
        Math.Max(1, (int)Math.Ceiling(row is not null && row.WorkingDays > 0 ? row.WorkingDays : fallback));

    // Both callers pass SQL parameters or column names from the enclosing payroll query.
    internal static string SavedEmployeePayrollDivisorSql(string runId, string employeeId) => $"""
        SELECT MAX(CAST(JSON_UNQUOTE(JSON_EXTRACT(t.InputJson,'$.TotalWorkingDays')) AS SIGNED)) AS Divisor
        FROM payroll_calculation_traces t WHERE t.PayRunId={runId} AND t.EmployeeId={employeeId}
        HAVING COUNT(DISTINCT JSON_UNQUOTE(JSON_EXTRACT(t.InputJson,'$.TotalWorkingDays'))) = 1
           AND Divisor BETWEEN 1 AND 31
        """;

    private static async Task<int> SavedEmployeePayrollDivisorAsync(MySqlConnection db, MySqlTransaction tx,
        int runId, int employeeId, int fallback) =>
        await db.ExecuteScalarAsync<int?>(SavedEmployeePayrollDivisorSql("@RunId", "@EmployeeId"),
            new { RunId = runId, EmployeeId = employeeId }, tx) ?? fallback;

    private static async Task<Dictionary<int, int>> ReadAttendanceCycleDivisorsAsync(MySqlConnection db, MySqlTransaction tx,
        int clientId, string payPeriod, int[] ids)
    {
        if (ids.Length == 0 || !MonthlyPayrollCalendar.TryGetDays(payPeriod, out _)) return [];
        var cycle = EmployeeEmploymentRules.PolicyCycleDaysSql("e", "@Month");
        var rows = await db.QueryAsync<AttendanceCycleDivisorRow>($@"SELECT e.Id EmployeeId,{cycle.StartDay} StartDay,{cycle.EndDay} EndDay
FROM employees e WHERE e.ClientId=@ClientId AND e.Id IN @Ids", new { ClientId = clientId, Month = payPeriod, Ids = ids }, tx);
        return rows.Where(row => row.StartDay is >= 1 and <= 31 && row.EndDay is >= 1 and <= 31)
            .Select(row => (row.EmployeeId, Days: MonthlyPayrollCalendar.CycleDays(payPeriod, row.StartDay.GetValueOrDefault(), row.EndDay.GetValueOrDefault())))
            .Where(row => row.Days is >= 1 and <= 31).ToDictionary(row => row.EmployeeId, row => row.Days);
    }

    private static async Task ApplyAttendanceCycleDivisorsAsync(MySqlConnection db, MySqlTransaction tx, int clientId,
        IReadOnlyList<PayRunAttendance> rows, string payPeriod, bool validateDayBounds = true)
    {
        var ids = rows.Where(row => row.WorkingDays > 0 && (MonthlyPayrollCalendar.UsesCalendarDivisor(row.SourceType) || row.SourceType == SalaryDivisorRules.OverrideSource))
            .Select(row => row.EmployeeId).Distinct().ToArray();
        var bases = await WeeklyOffAttendanceService.ReadSalaryDivisorsAsync(db, tx, clientId, payPeriod, ids);
        var overrides = rows.Where(row => row.SourceType == SalaryDivisorRules.OverrideSource).ToArray();
        var legacyIds = ids.Where(id => !bases.ContainsKey(id)).Concat(overrides.Select(row => row.EmployeeId)).Distinct().ToArray();
        var cycles = await ReadAttendanceCycleDivisorsAsync(db, tx, clientId, payPeriod, legacyIds);
        ApplyAttendanceCycleDivisors(rows.Where(row => !bases.ContainsKey(row.EmployeeId)), cycles, validateDayBounds);
        foreach (var row in overrides)
        {
            var cycleDays = cycles.GetValueOrDefault(row.EmployeeId, (int)row.WorkingDays);
            row.ActualCycleDays = cycleDays;
            row.AllowPayableAbovePayrollDays = bases.GetValueOrDefault(row.EmployeeId)?.AllowPayableAbovePayrollDays == true;
            if (validateDayBounds && (row.PresentDays.GetValueOrDefault() > cycleDays || row.PayableDays > row.PayableLimit))
                AppendAttendanceError(row, "Review Present and Payable days against the saved payroll divisor and attendance cycle.");
            ValidateDatedPayable(row);
        }

        foreach (var row in rows.Where(row => row.SourceType != SalaryDivisorRules.OverrideSource && !bases.ContainsKey(row.EmployeeId)))
            ValidateDatedPayable(row);

        var datedBases = rows.Where(row => !row.FromMonthlySnapshot || row.SourceType == "Date-wise")
            .Where(row => row.PolicySnapshot is null && bases.ContainsKey(row.EmployeeId))
            .ToDictionary(row => row.EmployeeId, row => bases[row.EmployeeId]);
        var scheduledPayable = await WeeklyOffAttendanceService.ReadScheduledPayableDaysAsync(db, tx, clientId, datedBases);
        foreach (var row in rows.Where(row => MonthlyPayrollCalendar.UsesCalendarDivisor(row.SourceType)))
        {
            if (!bases.TryGetValue(row.EmployeeId, out var basis)) continue;
            if (basis.Issue.Length > 0) { AppendAttendanceError(row, basis.Issue); continue; }
            if (!row.FromMonthlySnapshot || row.SourceType == "Date-wise")
                row.PayableDays = row.PolicySnapshot is { } snapshot ? basis.FromResolvedDays(snapshot.Days)
                    : basis.ScheduledDates is not null ? scheduledPayable.GetValueOrDefault(row.EmployeeId)
                    : basis.FromCalendarPayable(row.PayableDays);
            else if (basis.Mode != SalaryDivisorRules.Actual && row.WorkingDays != basis.Days)
                AppendAttendanceError(row, $"The salary basis now uses {basis.Days} payroll days. Review and save the monthly attendance before calculating payroll.");
            row.ActualCycleDays = basis.CycleDays;
            row.AllowPayableAbovePayrollDays = basis.AllowPayableAbovePayrollDays && row.SourceType == "Monthly";
            row.WorkingDays = basis.Days;
            row.EffectivePolicyDivisor = basis.Days;
            ValidateDatedPayable(row, basis);
            if (validateDayBounds && (row.PresentDays.GetValueOrDefault() > basis.CycleDays || row.PayableDays > row.PayableLimit))
                AppendAttendanceError(row, $"Present cannot exceed {basis.CycleDays} cycle days and Payable cannot exceed {row.PayableLimit} days.");
        }
    }

    private static void ValidateDatedPayable(PayRunAttendance row, AttendanceSalaryDivisor? basis = null)
    {
        if (!row.FromMonthlySnapshot || row.PolicySnapshot is not { } snapshot || row.PolicyError.Length > 0
            || basis is not null && row.SourceType == "Date-wise") return;
        var paid = basis is null ? snapshot.Days.Sum(day => day.PayableValue) : basis.FromResolvedDays(snapshot.Days);
        if (paid != row.PayableDays && !(row.AllowPayableAbovePayrollDays && row.PayableDays > row.WorkingDays && paid == row.WorkingDays))
            AppendAttendanceError(row, "Stored monthly attendance does not match the effective weekly-off rules. Review and save the dated attendance before payroll; publishing a version does not rewrite attendance.");
    }

    internal static void ApplyAttendanceCycleDivisors(IEnumerable<PayRunAttendance> rows, IReadOnlyDictionary<int, int> cycleDays, bool validateDayBounds = true)
    {
        foreach (var row in rows.Where(row => row.WorkingDays > 0 && MonthlyPayrollCalendar.UsesCalendarDivisor(row.SourceType)))
        {
            if (!cycleDays.TryGetValue(row.EmployeeId, out var days))
            {
                AppendAttendanceError(row, "An effective attendance cycle could not be resolved for this employee. Review the attendance policy before calculating payroll.");
                continue;
            }
            row.WorkingDays = days;
            row.EffectivePolicyDivisor = days;
            if (!validateDayBounds || row.PresentDays.GetValueOrDefault() <= days && row.PayableDays <= days) continue;
            AppendAttendanceError(row, $"Present and payable days cannot exceed {days} days in this attendance cycle. Review attendance before calculating payroll.");
        }
    }

    private static void AppendAttendanceError(PayRunAttendance row, string error) =>
        row.PolicyError = string.IsNullOrWhiteSpace(row.PolicyError) ? error : row.PolicyError + " " + error;

    private static async Task<List<PayrollAdjustment>> GetApplicableAdjustmentsAsync(MySqlConnection connection, MySqlTransaction transaction, int clientId, string payPeriod, string runType, int[] adjustmentIds, int? employeeId = null)
    {
        var sql = adjustmentIds.Length > 0
            ? @"SELECT * FROM payrolladjustments WHERE ClientId=@ClientId AND PayPeriod=@PayPeriod AND Status='Approved' AND Id IN @AdjustmentIds"
            : @"SELECT * FROM payrolladjustments WHERE ClientId=@ClientId AND PayPeriod=@PayPeriod AND Status='Approved' AND PayRunType=@RunType";
        sql += " AND (@EmployeeId IS NULL OR EmployeeId=@EmployeeId)";
        var rows = await connection.QueryAsync<PayrollAdjustment>(sql, new { ClientId = clientId, PayPeriod = payPeriod, RunType = runType, AdjustmentIds = adjustmentIds, EmployeeId = employeeId }, transaction);
        return rows.ToList();
    }

    private static bool IsDeduction(PayrollAdjustment adjustment) =>
        adjustment.AdjustmentType.Equals("Deduction", StringComparison.OrdinalIgnoreCase) || adjustment.AdjustmentType.Equals("Recovery", StringComparison.OrdinalIgnoreCase);

    private static bool IsCashAdjustmentEarning(PayrollAdjustment adjustment) => !IsDeduction(adjustment) && !adjustment.AdjustmentType.Equals("Benefit",StringComparison.OrdinalIgnoreCase);

    private static string NormalizeAdjustmentType(string value) =>
        value.Equals("Deduction", StringComparison.OrdinalIgnoreCase) || value.Equals("Recovery", StringComparison.OrdinalIgnoreCase) ? "Deduction" :
        value.Equals("Reimbursement", StringComparison.OrdinalIgnoreCase) ? "Reimbursement" : value.Equals("Benefit",StringComparison.OrdinalIgnoreCase) ? "Benefit" : "Earning";

    private static string RegularRunCode(CreatePayRunRequest request)
    {
        var employeeScope = request.IncludedEmployeeIds.Count > 0
            ? $"-E-{StableRunHash(string.Join(",", request.IncludedEmployeeIds.Distinct().Order()))}"
            : "";
        if (!string.IsNullOrWhiteSpace(request.AttendancePolicyBatchId))
            return $"REG-B-{StableRunHash(request.AttendancePolicyBatchId.Trim())}{employeeScope}";
        return $"{LegacyRegularRunCode(request)}{employeeScope}";
    }

    private static string LegacyRegularRunCode(CreatePayRunRequest request)
    {
        var ids = (request.AttendanceGroupIds.Count > 0 ? request.AttendanceGroupIds : request.AttendanceGroupId > 0 ? [request.AttendanceGroupId] : [])
            .Where(id => id > 0)
            .Distinct()
            .Order()
            .ToArray();
        if (ids.Length == 0) return "REGULAR";
        if (ids.Length == 1) return $"REG-G{ids[0]}";
        return $"REG-M-{StableRunHash(string.Join(",", ids))}";
    }

    private static async Task<ExistingPayRunRow?> FindExistingRegularRunAsync(MySqlConnection connection, MySqlTransaction transaction, CreatePayRunRequest request, string runCode)
    {
        var runCodes = new[] { runCode }
            .Where(code => !string.IsNullOrWhiteSpace(code))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
        return await connection.QueryFirstOrDefaultAsync<ExistingPayRunRow>(@"
SELECT Id, Status
FROM payruns
WHERE PayPeriod=@PayPeriod
AND ClientId=@ClientId
AND RunCode IN @RunCodes
ORDER BY
    CASE
        WHEN RunCode=@RunCode THEN 0
        ELSE 2
    END,
    Id DESC
LIMIT 1;", new { request.PayPeriod, request.ClientId, RunCode = runCode, RunCodes = runCodes, AttendancePolicyBatchId = request.AttendancePolicyBatchId }, transaction);
    }

    private static async Task<ExistingPayRunRow?> FindRunningRegularRunAsync(MySqlConnection connection, MySqlTransaction transaction, CreatePayRunRequest request)
    {
        return await connection.QueryFirstOrDefaultAsync<ExistingPayRunRow>(@"
SELECT Id, Status
FROM payruns
WHERE PayPeriod=@PayPeriod
AND ClientId=@ClientId
AND RunType='Regular'
AND Status IN ('AwaitingProcessing','Queued','Processing')
ORDER BY Id DESC
LIMIT 1;", new { request.PayPeriod, request.ClientId }, transaction);
    }

    private static async Task<HashSet<int>> NormalizeRegularEmployeeScopeAsync(MySqlConnection connection, MySqlTransaction transaction, CreatePayRunRequest request, List<PayRunSourceEmployee> employees, int currentPayRunId = 0)
    {
        var defaultScope = RequireDefaultRegularScopeSelection(request);
        var requestedIncludedIds = request.IncludedEmployeeIds.Distinct().ToHashSet();
        var activeEmployeeIds = employees.Select(employee => employee.Id).ToHashSet();
        foreach (var id in requestedIncludedIds.Except(activeEmployeeIds))
            if (await BeforeJoiningEmployeeErrorAsync(connection, transaction, request.ClientId, id, request.PayPeriod) is { } joiningError)
                throw new InvalidOperationException(joiningError);
        if (defaultScope)
        {
            var unassigned = (await connection.QueryAsync<int>(@"SELECT e.Id FROM employees e
WHERE e.ClientId=@ClientId AND e.Id IN @EmployeeIds AND " + DefaultPayrollAttendanceScope.UnassignedSql("e") + " ORDER BY e.Id FOR UPDATE",
                new { request.ClientId, EmployeeIds = requestedIncludedIds.ToArray() }, transaction)).ToHashSet();
            if (!requestedIncludedIds.IsSubsetOf(activeEmployeeIds) || !unassigned.SetEquals(requestedIncludedIds))
                throw new InvalidOperationException("A selected employee is no longer eligible for this client's Default Attendance Policy. Refresh the selected employees before running payroll.");
        }
        var includedEmployeeIds = requestedIncludedIds.Count > 0
            ? activeEmployeeIds.Where(requestedIncludedIds.Contains).ToHashSet()
            : activeEmployeeIds.Except(request.ExcludedEmployeeIds).ToHashSet();
        includedEmployeeIds = await ReadPayrollEligibleIdsAsync(connection, transaction, request, includedEmployeeIds);

        if (includedEmployeeIds.Count == 0)
        {
            if (await BeforeJoiningTemplateErrorAsync(connection, transaction, request.ClientId, null, request.PayPeriod, "") is { } joiningError)
                throw new InvalidOperationException(joiningError);
            request.IncludedEmployeeIds = [];
            request.ExcludedEmployeeIds = [];
            return [];
        }

        var alreadyProcessedIds = (await connection.QueryAsync<int>(@"
SELECT DISTINCT pe.EmployeeId
FROM payrunemployees pe
JOIN payruns r ON r.Id=pe.PayRunId
WHERE r.ClientId=@ClientId
AND r.PayPeriod=@PayPeriod
AND r.RunType='Regular'
AND r.Id<>@CurrentPayRunId
AND r.Status IN ('Draft','Pending Approval','Approved','Partially Paid','Paid')
AND pe.IsSkipped=FALSE
AND pe.EmployeeId IN @EmployeeIds;", new { request.ClientId, request.PayPeriod, CurrentPayRunId = currentPayRunId, EmployeeIds = includedEmployeeIds.ToArray() }, transaction)).ToHashSet();

        if (defaultScope && alreadyProcessedIds.Count > 0)
            throw new InvalidOperationException("A selected employee is already covered by another payroll for this client and month. Review the saved run or update your selection.");
        includedEmployeeIds.ExceptWith(alreadyProcessedIds);
        request.IncludedEmployeeIds = includedEmployeeIds.Order().ToList();
        request.ExcludedEmployeeIds = [];
        return includedEmployeeIds;
    }

    private static async Task<string> ResolveAttendancePolicyBatchIdAsync(MySqlConnection connection, MySqlTransaction transaction, CreatePayRunRequest request)
    {
        var batchId = request.AttendancePolicyBatchId?.Trim() ?? string.Empty;
        if (RequireDefaultRegularScopeSelection(request))
        {
            request.RunType = "Regular";
            return DefaultPayrollAttendanceScope.Key(request.ClientId);
        }
        if (!string.IsNullOrWhiteSpace(batchId)) return batchId;
        var groupIds = (request.AttendanceGroupIds.Count > 0 ? request.AttendanceGroupIds : request.AttendanceGroupId > 0 ? [request.AttendanceGroupId] : [])
            .Where(id => id > 0)
            .Distinct()
            .ToArray();
        if (groupIds.Length == 0) return string.Empty;
        return await connection.ExecuteScalarAsync<string?>(@"SELECT COALESCE(policy_batch_id, '')
FROM attendance_groups
WHERE client_id=@ClientId AND id IN @GroupIds AND COALESCE(policy_batch_id, '')<>''
ORDER BY id
LIMIT 1;", new { request.ClientId, GroupIds = groupIds }, transaction) ?? string.Empty;
    }

    internal static bool RequireDefaultRegularScopeSelection(CreatePayRunRequest request)
    {
        if (!DefaultPayrollAttendanceScope.HasReservedPrefix(request.AttendancePolicyBatchId)) return false;
        if (!DefaultPayrollAttendanceScope.IsSelected(request.ClientId, request.AttendancePolicyBatchId)
            || !string.Equals(request.RunType, "Regular", StringComparison.OrdinalIgnoreCase)
            || request.AttendanceGroupId != 0 || request.AttendanceGroupIds is not { Count: 0 })
            throw new InvalidOperationException("Select this client's Default Attendance Policy without attendance group IDs for a Regular payroll.");
        if (request.IncludedEmployeeIds is not { Count: >= 1 and <= 10000 } || request.IncludedEmployeeIds.Any(id => id <= 0)
            || request.IncludedEmployeeIds.Distinct().Count() != request.IncludedEmployeeIds.Count || request.ExcludedEmployeeIds is not { Count: 0 })
            throw new InvalidOperationException("Select an explicit list of unique employees for Default Attendance Policy payroll.");
        return true;
    }

    private static void RequireStoredDefaultRegularScope(PayRun run, CreatePayRunRequest request)
    {
        var defaultScope = RequireDefaultRegularScopeSelection(request);
        if (!defaultScope && !DefaultPayrollAttendanceScope.HasReservedPrefix(run.AttendancePolicyBatchId)) return;
        if (!defaultScope || run.ClientId != request.ClientId || run.PayPeriod != request.PayPeriod || run.RunType != "Regular"
            || !DefaultPayrollAttendanceScope.IsSelected(run.ClientId, run.AttendancePolicyBatchId)
            || !string.Equals(run.RunCode, RegularRunCode(request), StringComparison.Ordinal))
            throw new InvalidOperationException("The saved Default Attendance Policy payroll does not match this exact client, month and employee selection.");
    }

    private static string StableRunHash(string value)
    {
        uint hash = 2166136261;
        foreach (var ch in value)
        {
            hash ^= ch;
            hash *= 16777619;
        }
        return hash.ToString("X8");
    }

    internal sealed class PayRunAttendance
    {
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
        public bool AllowPayableAbovePayrollDays { get; set; }
        [JsonIgnore] public decimal PayableLimit => AllowPayableAbovePayrollDays ? SalaryDivisorRules.MaximumPayableUnits : WorkingDays;
        // Origin for interactive simulation, excluded from serialized historical payroll evidence.
        [System.Text.Json.Serialization.JsonIgnore]
        public bool FromMonthlySnapshot { get; set; }
        [System.Text.Json.Serialization.JsonIgnore]
        public int? EffectivePolicyDivisor { get; set; }
        [JsonIgnore]
        public int? ActualCycleDays { get; set; }
        public string InputSource { get; set; } = "Unclassified native attendance";
        public decimal? WeeklyOffPayableUnits { get; set; }
        public decimal? HolidayPayableUnits { get; set; }
        public string PolicyError { get; set; } = "";
        public PayrollAttendanceSnapshot? PolicySnapshot { get; set; }

        public int EmployeeId { get; set; }
        public decimal WorkingDays { get; set; }
        public decimal? PresentDays { get; set; }
        public string SourceType { get; set; } = "";
        public string Remarks { get; set; } = "";
        public SourcePayableAttendanceEvidence? PayableOnlyEvidence { get; set; }
        public decimal PayableDays { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public PayrollOvertime? Overtime { get; set; }
    }
    private sealed class AttendanceCycleDivisorRow { public int EmployeeId { get; set; } public int? StartDay { get; set; } public int? EndDay { get; set; } }
    internal sealed record EmployeeCycleRow(int EmployeeId, long StartDay, long EndDay);
    private sealed record AttendanceCycleRange(DateTime Start, DateTime End);
    private sealed record LeaveDailyBreakdownRow(int EmployeeId, DateTime AttendanceDate, string Code, string Name, string Type, decimal PayableValue);
    private sealed record StatutoryLineTotal(string ComponentCode, string StatutoryType, decimal Amount);
    private sealed record ExistingPayRunRow(int Id, string Status);
    private sealed record TaxProjectionSetting(bool Enabled, bool ProjectMonthlyTds, string TaxDeductionComponentCode);
    private sealed record TdsProjectionResult(decimal Amount, string ComponentCode, bool Calculated = false, ReviewedSourceTdsEvidence? ReviewedSource = null);
    private sealed record EmployeeSalaryTableRow(int EmployeeId, string ComponentId, decimal Amount);
    internal sealed class EmployeeBasicPayInfotypeRow
    {
        public bool HasDatedProfiles { get; set; }
        public DateTime EffectiveFrom { get; set; }
        public DateTime? EffectiveTo { get; set; }
        public long Id { get; set; }
        public int EmployeeId { get; set; }
        public string SalaryStructureId { get; set; } = "";
        public decimal AnnualCtc { get; set; }
        public string SalaryJson { get; set; } = "{}";
        public bool IsBulkSalaryInput { get; set; }
        public string ActionType { get; set; } = "";
    }
    private sealed record EmployeePersonalPayrollRow(int EmployeeId, string State, string PanNumber, string UanNumber, string EsicNumber, decimal EsicEmployee, decimal PtLwfWorkmenComp, decimal Tds, decimal Recovery, string DateOfBirth);

    private static DateOnly? ReadBirthDate(string? saved, string? personalJson)
    {
        var value = saved ?? FirstText(JsonValue(personalJson ?? "", "dob"), JsonValue(personalJson ?? "", "dateOfBirth"));
        return EmployeeImportDate.TryNormalize(value, out var iso) && DateOnly.TryParseExact(iso, "yyyy-MM-dd",
            CultureInfo.InvariantCulture, DateTimeStyles.None, out var birth) ? birth : null;
    }

    private static bool IsBirthdayAllowance(string expression) =>
        Regex.IsMatch(expression, @"\bBIRTHDAY_MONTH_ELIGIBLE\b", RegexOptions.IgnoreCase)
        || Regex.IsMatch(expression, @"\bDOB_MONTH\b", RegexOptions.IgnoreCase)
            && Regex.IsMatch(expression, @"\bPAYROLL_MONTH\b", RegexOptions.IgnoreCase);

    private readonly record struct PayrollMonths(int Birth, int Period, bool Disabled)
    {
        private int Eligible => !Disabled && Birth > 0 && Birth == Period ? 1 : 0;

        public void SetValues(Dictionary<string, decimal> values)
        {
            values[PayrollValueCatalogue.DobMonth] = Birth;
            values[PayrollValueCatalogue.PayrollMonth] = Period;
            values[PayrollValueCatalogue.BirthdayMonth] = Eligible;
        }

        public void AddInputs(List<PayrollSimulationInput> inputs)
        {
            inputs.Add(new(PayrollValueCatalogue.BirthdayMonth, Eligible, "Employee Master / payroll month", "Flag"));
            inputs.Add(new(PayrollValueCatalogue.DobMonth, Birth, "Employee Master / date of birth", "Month"));
            inputs.Add(new(PayrollValueCatalogue.PayrollMonth, Period, "Payroll month", "Month"));
        }
    }

    private static PayrollMonths ResolvePayrollMonths(DateOnly? birth, string payPeriod, string? personalJson) =>
        new(birth?.Month ?? 0, DateOnly.TryParseExact(payPeriod + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture,
            DateTimeStyles.None, out var month) ? month.Month : 0,
            JsonValue(personalJson ?? "", PayrollDataTableStore.BirthdayAllowanceKey).Equals("false", StringComparison.OrdinalIgnoreCase));

    private sealed record EmployeePaymentPayrollRow(int EmployeeId, string BankAccountNo, string IfscCode);
    private sealed class PayRunSourceEmployee : Employee
    {
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
        public bool AllowPayableAbovePayrollDays { get; set; }
        [JsonIgnore] public SalaryProfileCycle? SalaryProfiles { get; set; }
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] public PayrollOvertime? Overtime { get; set; }
        [JsonIgnore] public string PayrollSkillCategory => FirstText(PersonalDetails.SkillCategory, JsonValue(PersonalJson, "skillCategory"));
        [JsonIgnore] public string PayrollEmploymentType => FirstText(PersonalDetails.EmploymentType, JsonValue(PersonalJson, "employmentType"));
        [JsonIgnore] public string? DateOfBirth { get; set; }
        [JsonIgnore] public DateOnly? PayrollDateOfBirth => ReadBirthDate(DateOfBirth ??
            (string.IsNullOrWhiteSpace(PersonalDetails.DateOfBirth) ? null : PersonalDetails.DateOfBirth), PersonalJson);
        internal PayRunSourceEmployee HistoricalContextClone()
        {
            var clone=(PayRunSourceEmployee)MemberwiseClone();
            clone.SalaryComponents=new Dictionary<string,decimal>(SalaryComponents,StringComparer.OrdinalIgnoreCase);
            if(NamedInputs is{} named)clone.NamedInputs=ReportedPeriodCalculationContext.Clone(named);
            return clone;
        }
        [JsonIgnore] public SourcePayableAttendanceEvidence? PayableOnlyAttendance { get; set; }
        [JsonIgnore] internal ExcelPayrollSetupRepository.HistoricalPayableOnlySeedPlan? ReportedPendingSeed { get; set; }
        [JsonIgnore] public decimal? SimulationAnnualCtc { get; set; }
        [JsonIgnore] public bool IsBulkSalaryInput { get; set; }
        // Keep the source of dated amounts available for validating reviewed period evidence.
        [JsonIgnore] public string? SalaryInputTemplateId { get; set; }
        [JsonIgnore] public bool UsesExplicitTemplateInputs => IsBulkSalaryInput || SalaryInputTemplateId is not null;
        [JsonIgnore] public bool UsesMatchingSalaryHistory => SalaryInputTemplateId is null || SalaryInputTemplateId == SalaryStructureId;
        [JsonIgnore] public PfPolicyPeriod? PfPolicyPeriod { get; set; }
        [JsonIgnore] public IReadOnlyDictionary<string, decimal>? MonthlyPfReferences { get; set; }
        [JsonIgnore] public decimal? PfFormulaCeiling { get; set; }
        [JsonIgnore] public PfFormulaInputs PfInputs => PfFormulaInputs.Resolve(PfExcluded, PfFormulaCeiling, PfPolicyPeriod);
        [JsonIgnore] public bool PfExcluded { get; set; }
        [JsonIgnore] public bool EsicCoveredEarlier { get; set; }
        [JsonIgnore] public bool DeferEsicToMonthly { get; set; }
        [JsonIgnore] public PayrollAttendanceSnapshot? AttendancePolicySnapshot { get; set; }
        [JsonIgnore] public PayrollLocationPartPeriod? LocationParts { get; set; }
        [JsonIgnore] public ManagedLocationSalaryContext? ManagedLocationContext { get; set; }
        [JsonIgnore] public List<MonthlySplitLine>? MonthlySplit { get; set; }
        [JsonIgnore] public bool DeferSplitLevies { get; set; }
        [JsonIgnore] public CategoryWages? Wages { get; set; }
        [JsonIgnore] public HardshipPayrollContext? Hardship { get; set; }
        [JsonIgnore] public int? HardshipSite { get; set; }
        [JsonIgnore] public decimal? SplitSiteRate { get; set; }
        [JsonIgnore] public bool HardshipWhatIf { get; set; }
        [JsonIgnore] public bool HardshipProjection { get; set; }
        [JsonIgnore] public string ManagedLocationMonth { get; set; } = "";
        [JsonIgnore] public Dictionary<string, decimal> LocationOperands { get; set; } = [];
        [JsonIgnore] public Dictionary<string, string> LocationFormulas { get; set; } = [];

        public string ClientName { get; set; } = string.Empty;
        public string WorkState { get; set; } = string.Empty;
        public string PersonalState { get; set; } = string.Empty;
        public bool HasPersonalDetails { get; set; }
        public decimal EsicEmployee { get; set; }
        public decimal PtLwfWorkmenComp { get; set; }
        public decimal Tds { get; set; }
        public decimal Recovery { get; set; }
        public string PanNumber { get; set; } = string.Empty;
        public string UanNumber { get; set; } = string.Empty;
        public string EsicNumber { get; set; } = string.Empty;
        public string BankAccountNo { get; set; } = string.Empty;
        public string IfscCode { get; set; } = string.Empty;
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public ReviewedProfessionalTaxControl? ReviewedProfessionalTax { get; set; }
        [JsonIgnore] public NamedFormulaInputContext? NamedInputs { get; set; }
        [JsonIgnore] public long EffectiveSalaryHistoryId { get; set; }
    }

    internal static bool HasPfPolicySnapshot(string? detailsJson)
    {
        if (string.IsNullOrWhiteSpace(detailsJson)) return false;
        using var document = JsonDocument.Parse(detailsJson);
        return document.RootElement.ValueKind == JsonValueKind.Array && document.RootElement.EnumerateArray().Any(line => line.TryGetProperty("pfPolicy", out var snapshot) && snapshot.ValueKind == JsonValueKind.Object);
    }

    internal static bool HasAttendancePolicySnapshot(string? detailsJson)
    {
        if (string.IsNullOrWhiteSpace(detailsJson)) return false;
        using var document = JsonDocument.Parse(detailsJson);
        return document.RootElement.ValueKind == JsonValueKind.Array && document.RootElement.EnumerateArray().Any(line => line.TryGetProperty("attendancePolicy", out var snapshot) && snapshot.ValueKind == JsonValueKind.Object);
    }

    internal static bool CanHardDeletePayrollStatus(string status) =>
        status is "Draft" or "Failed" or "AwaitingProcessing" or "Pending Approval";

    internal static async Task<Dictionary<int,EmployeeCycleRow>> ReadEmployeePayrollCyclesAsync(MySqlConnection connection, MySqlTransaction transaction,
        int clientId, int[] employeeIds, string payPeriod) =>
        (await connection.QueryAsync<EmployeeCycleRow>(@"
SELECT e.Id AS EmployeeId, " + EmployeeEmploymentRules.AssignedCycleDaySql("e", "@PayPeriod") + @" AS StartDay,
" + EmployeeEmploymentRules.AssignedCycleDaySql("e", "@PayPeriod", true) + @" AS EndDay
FROM employees e
LEFT JOIN (SELECT membership.employee_id,MIN(g.id) AS group_id FROM attendance_group_employees membership
JOIN attendance_groups g ON g.id=membership.attendance_group_id AND g.client_id=@ClientId AND g.is_active=TRUE GROUP BY membership.employee_id) current_group ON current_group.employee_id=e.Id
LEFT JOIN attendance_groups g ON g.id=current_group.group_id
WHERE e.ClientId=@ClientId AND e.Id IN @EmployeeIds", new { ClientId = clientId, PayPeriod = payPeriod, EmployeeIds = employeeIds }, transaction)).ToDictionary(c => c.EmployeeId);

    private static async Task LoadStatutoryPolicyPeriodsAsync(MySqlConnection connection, MySqlTransaction transaction, List<PayRunSourceEmployee> employees, string payPeriod, string setupJson,
        bool usePolicyCycle = false, PayrollSetupData? scenarioSetup = null, PfSimulationAttendance? previewAttendance = null)
    {
        if (employees.Count == 0) return;
        var setup = scenarioSetup ?? ReadPayrollSetup(setupJson);
        await LoadEsicCoverageAsync(connection, transaction, setup.Esic, employees, payPeriod);
        foreach (var employee in employees)
        {
            employee.PfExcluded = EmployeePfCoverage.IsExcluded(employee.PersonalJson);
            if (employee.PfExcluded) employee.PfPolicyPeriod = null;
        }
        var globalCeilings = await PfPolicyRepository.ReadGlobalCeilingsAsync(connection, transaction);
        var formulaCeiling = MonthlyPfCeiling(globalCeilings, payPeriod);
        foreach (var employee in employees) employee.PfFormulaCeiling = formulaCeiling;
        var applicableEmployees = employees.Where(employee => !employee.PfExcluded).ToList();
        if (applicableEmployees.Count == 0) return;
        var clientId = employees[0].ClientId;
        var allVersions = await PfPolicyRepository.ReadVersionsAsync(connection, transaction, clientId);
        if (globalCeilings.Count == 0 && !allVersions.Any(v => v.Status == "Published")) return;
        var globalByScope = new Dictionary<(string Template, DateOnly Start, DateOnly End), IReadOnlyList<PfPolicyVersion>>();
        var employeeIds = applicableEmployees.Select(e => e.Id).ToArray();
        var cycles = await ReadEmployeePayrollCyclesAsync(connection, transaction, clientId, employeeIds, payPeriod);
        foreach (var employee in applicableEmployees)
        {
            if(employee.LocationParts is { ManagedRules: false } allocation)
            {
                var allocationStructures=allocation.Parts.Select(part=>part.SalaryStructureId).ToHashSet(StringComparer.Ordinal);
                if(allVersions.Any(version=>version.Status=="Published"&&allocationStructures.Contains(version.SalaryStructureId)
                    &&version.EffectiveFrom<=DateOnly.FromDateTime(PayPeriodStart(payPeriod).AddMonths(1).AddDays(-1))))
                    throw new InvalidOperationException("A location salary template has a published PF policy. Review its combined monthly allocation policy before payroll; source-part formulas cannot override that policy.");
                continue; // An unrelated legacy primary template's PF policy is not this period's reviewed allocation template.
            }
            var structure = setup.Structures.FirstOrDefault(s => s.Active && s.Id == employee.SalaryStructureId)
                ?? setup.Structures.FirstOrDefault(s => s.Active && s.ClientId.Split(':')[0] == clientId.ToString(CultureInfo.InvariantCulture));
            if (structure is null) continue;
            var cycle = cycles.GetValueOrDefault(employee.Id);
            var startDay = cycle is null ? 1 : (int)cycle.StartDay;
            var endDay = cycle is null ? 31 : (int)cycle.EndDay;
            var range = usePolicyCycle && employee.PayableOnlyAttendance is null && employee.NamedInputs?.ReportedPeriodProof is null
                ? CycleRangeFor(payPeriod, startDay, endDay)
                : RecordedCycleRangeFor(payPeriod, startDay, endDay);
            var start = DateOnly.FromDateTime(range.Start); var end = DateOnly.FromDateTime(range.End);
            var versions = PfPolicyCalculator.ApplicableVersions(allVersions, structure.Id, start, end);
            if (versions.Count == 0 && !string.IsNullOrEmpty(employee.SalaryInputTemplateId) && employee.SalaryInputTemplateId != structure.Id
                && allVersions.Any(v => v.Status == "Published" && v.SalaryStructureId == employee.SalaryInputTemplateId && v.EffectiveFrom <= end))
                throw new InvalidOperationException($"{employee.EmployeeCode}: {payPeriod} has a published PF policy for the prior salary template. Review the PF policy on the selected salary template before calculating.");
            if (versions.Count == 0 && globalCeilings.Count > 0)
            {
                var key = (structure.Id, start, end);
                if (employee.ReviewedProfessionalTax is { Version: 2, SourceZeroStatutoryColumns: { } zeros })
                    versions = ApplicableGlobalPfVersions(setup, structure, globalCeilings, start, end, zeros);
                else if (!globalByScope.TryGetValue(key, out versions))
                    globalByScope[key] = versions = ApplicableGlobalPfVersions(setup, structure, globalCeilings, start, end);
            }
            if (versions.Count == 0) continue;
            employee.PfPolicyPeriod = ResolveGlobalPfSplit(new(start, end, versions, []), EmployeePfCoverage.Capping(employee.PersonalJson));
        }
        var splitEmployees = employees.Where(e => e.PfPolicyPeriod is { Versions.Count: > 1 } period
            && previewAttendance?.UsesScenario(period) != true).ToList();
        if (splitEmployees.Count == 0) return;
        if(splitEmployees.Any(employee=>employee.PayableOnlyAttendance is not null))
            throw new InvalidOperationException("Date-split PF requires dated attendance. Payable-only source totals with unknown actual presence cannot establish the split.");
        var first = splitEmployees.Min(e => e.PfPolicyPeriod!.Start).ToDateTime(TimeOnly.MinValue);
        var last = splitEmployees.Max(e => e.PfPolicyPeriod!.End).ToDateTime(TimeOnly.MinValue);
        var managedPfDays=splitEmployees.ToDictionary(e=>e.Id,e=>ManagedPfAttendance(e,e.PfPolicyPeriod!));
        var fallbackIds=splitEmployees.Where(e=>managedPfDays[e.Id] is null).Select(e=>e.Id).ToArray();
        var resolved = fallbackIds.Length>0?await WeeklyOffAttendanceService.ResolveAsync(connection, transaction, clientId, fallbackIds, first, last):null;
        foreach (var employee in splitEmployees)
        {
            var period = employee.PfPolicyPeriod!;
            if(managedPfDays[employee.Id] is {} recorded){employee.PfPolicyPeriod=period with{Days=recorded};continue;}
            var days = resolved!.Days.Where(d => d.EmployeeId == employee.Id && DateOnly.FromDateTime(d.Date) >= period.Start && DateOnly.FromDateTime(d.Date) <= period.End).ToArray();
            if (days.Any(d => d.Pending)) throw new InvalidOperationException($"Date-split PF for {employee.EmployeeCode} has unresolved weekly-off attendance. Resolve the neighboring attendance before payroll.");
            employee.PfPolicyPeriod = period with { Days = days.Select(d => new PfPolicyAttendanceDay(DateOnly.FromDateTime(d.Date), d.PayableValue, d.Status, d.RuleVersionId)).ToArray() };
        }
    }

    private static void ValidateTemplatePolicyLocations(PayRunSourceEmployee employee)
    {
        if (employee.SalaryInputTemplateId is not null && employee.LocationParts?.Parts.Any(p => p.SalaryStructureId != employee.SalaryStructureId) == true)
            throw new InvalidOperationException($"{employee.EmployeeCode}: review this month's saved location allocation. It uses a different salary template from the employee's assignment.");
    }

    private async Task LoadEmployeeTablesAsync(MySqlConnection connection, MySqlTransaction transaction, List<PayRunSourceEmployee> employees, string payPeriod, bool loadReviewedProfessionalTax = true, bool applyTemplatePolicy = true)
    {
        if (employees.Count == 0) return;
        var employeeIds = employees.Select(employee => employee.Id).ToArray();
        await LoadEmployeeBasicPayAsync(connection, transaction, employees, payPeriod, applyTemplatePolicy);
        var personalRows = (await connection.QueryAsync<EmployeePersonalPayrollRow>(@"
SELECT
    EmployeeId,
    State,
    PanNumber,
    UanNumber,
    EsicNumber,
    CASE WHEN CAST(EsicEmployee AS CHAR) REGEXP '^-?[0-9]+(\\.[0-9]+)?$' THEN CAST(EsicEmployee AS DECIMAL(18,4)) ELSE 0 END EsicEmployee,
    PtLwfWorkmenComp,
    Tds,
    Recovery,
    DateOfBirth
FROM employeepersonaldetails
WHERE EmployeeId IN @EmployeeIds", new { EmployeeIds = employeeIds }, transaction)).ToDictionary(row => row.EmployeeId);
        var paymentRows = (await connection.QueryAsync<EmployeePaymentPayrollRow>(@"
SELECT
    base.EmployeeId,
    COALESCE(NULLIF(it9.BankAccountNo,''), base.BankAccountNo, '') BankAccountNo,
    COALESCE(NULLIF(it9.IfscCode,''), base.IfscCode, '') IfscCode
FROM (
    SELECT e.Id EmployeeId, COALESCE(p.BankAccountNo,'') BankAccountNo, COALESCE(p.IfscCode,'') IfscCode
    FROM employees e
    LEFT JOIN employeepaymentdetails p ON p.EmployeeId=e.Id
    WHERE e.Id IN @EmployeeIds
) base
LEFT JOIN (
    SELECT t.EmployeeId,t.BankAccountNo,t.IfscCode
    FROM employee_it0009_bank_details t
    JOIN (
        SELECT EmployeeId, MAX(Id) Id
        FROM employee_it0009_bank_details
        WHERE Status='Active' AND EmployeeId IN @EmployeeIds
        GROUP BY EmployeeId
    ) latest ON latest.Id=t.Id
) it9 ON it9.EmployeeId=base.EmployeeId", new { EmployeeIds = employeeIds }, transaction)).ToDictionary(row => row.EmployeeId);
        foreach (var employee in employees)
        {
            if (personalRows.TryGetValue(employee.Id, out var personal))
            {
                employee.HasPersonalDetails = true;
                employee.DateOfBirth = personal.DateOfBirth;
                employee.PersonalState = personal.State;
                employee.PanNumber = personal.PanNumber;
                employee.UanNumber = personal.UanNumber;
                employee.EsicNumber = personal.EsicNumber;
                employee.EsicEmployee = personal.EsicEmployee;
                employee.PtLwfWorkmenComp = personal.PtLwfWorkmenComp;
                employee.Tds = personal.Tds;
                employee.Recovery = personal.Recovery;
            }
            if (!paymentRows.TryGetValue(employee.Id, out var payment)) continue;
            employee.BankAccountNo = payment.BankAccountNo;
            employee.IfscCode = payment.IfscCode;
        }
        await LoadLocationPartPeriodsAsync(connection, transaction, employees, payPeriod, preferCurrentTemplateInputs: applyTemplatePolicy);
        await LoadHistoricalNamedInputsAsync(connection,transaction,employees,payPeriod);
        await LoadReportedPeriodInputsAsync(connection,transaction,employees,payPeriod);
        if (loadReviewedProfessionalTax) await LoadReviewedProfessionalTaxAsync(connection, transaction, employees, payPeriod);
        if (applyTemplatePolicy) await LoadManagedLocationSalaryContextAsync(connection, transaction, employees, payPeriod);
    }

    private static DateTime PayPeriodStart(string payPeriod) =>
        DateTime.TryParse($"{payPeriod}-01", CultureInfo.InvariantCulture, DateTimeStyles.None, out var start)
            ? start.Date
            : new DateTime(DateTime.Today.Year, DateTime.Today.Month, 1);

    private static Dictionary<string, decimal> ParseSalaryComponentMap(string salaryJson)
    {
        if (string.IsNullOrWhiteSpace(salaryJson)) return [];
        try
        {
            return JsonSerializer.Deserialize<Dictionary<string, decimal>>(salaryJson, new JsonSerializerOptions { NumberHandling = JsonNumberHandling.AllowReadingFromString }) ?? [];
        }
        catch
        {
            return [];
        }
    }

    private static async Task ClearPayRunDetailsAsync(MySqlConnection connection, MySqlTransaction transaction, int payRunId)
    {
        await SyncExpenseClaimPayrollStatusAsync(connection, transaction, payRunId, "Pending Payroll");
        await connection.ExecuteAsync("UPDATE payrolladjustments SET Status='Approved', PayRunId=NULL WHERE PayRunId=@PayRunId;DELETE FROM payrunemployeelines WHERE PayRunId=@PayRunId;DELETE FROM payrunemployees WHERE PayRunId=@PayRunId;DELETE FROM payrun_step_logs WHERE PayRunId=@PayRunId;DELETE FROM payroll_validation_issues WHERE PayRunId=@PayRunId;DELETE FROM payroll_calculation_traces WHERE PayRunId=@PayRunId;DELETE FROM payroll_reconciliation_results WHERE PayRunId=@PayRunId;UPDATE payruns SET PayrollCost=0, NetPay=0 WHERE Id=@PayRunId;", new { PayRunId = payRunId }, transaction);
    }

    private static async Task SyncExpenseClaimPayrollStatusAsync(MySqlConnection connection, MySqlTransaction transaction, int payRunId, string payrollStatus, IEnumerable<int>? employeeIds = null)
    {
        if (!await TableExistsAsync(connection, transaction, "ess_expense_claims") || !await TableExistsAsync(connection, transaction, "payroll_reimbursement_queue"))
            return;

        var employees = employeeIds?.Distinct().ToArray() ?? [];
        var employeeFilter = employees.Length > 0 ? "AND c.EmployeeId IN @EmployeeIds" : "";
        var queueEmployeeFilter = employees.Length > 0 ? "AND q.EmployeeId IN @EmployeeIds" : "";
        var claimStatus = payrollStatus == "Pending Payroll" ? "Pending Payroll" : payrollStatus;
        int? claimRunId = payrollStatus == "Pending Payroll" ? null : payRunId;
        await connection.ExecuteAsync(@$"
UPDATE ess_expense_claims c
JOIN payrolladjustments a ON a.ClientId=c.ClientId
    AND a.EmployeeId=c.EmployeeId
    AND a.ReasonCode='EXPENSE_CLAIM'
    AND a.PayRunId=@PayRunId
    AND a.Notes LIKE CONCAT('Expense claim ', c.ClaimNumber, ' line %')
SET c.PayrollStatus=@PayrollStatus,
    c.PayrollRunId=@ClaimRunId,
    c.UpdatedAt=CURRENT_TIMESTAMP
WHERE 1=1 {employeeFilter};", new { PayRunId = payRunId, PayrollStatus = claimStatus, ClaimRunId = claimRunId, EmployeeIds = employees }, transaction);

        await connection.ExecuteAsync(@$"
UPDATE payroll_reimbursement_queue q
JOIN payrolladjustments a ON a.ClientId=q.ClientId
    AND a.EmployeeId=q.EmployeeId
    AND a.ReasonCode='EXPENSE_CLAIM'
    AND a.PayRunId=@PayRunId
    AND a.Notes=CONCAT('Expense claim ', (SELECT c.ClaimNumber FROM ess_expense_claims c WHERE c.Id=q.ExpenseClaimId), ' line ', q.ExpenseLineId)
SET q.Status=@PayrollStatus,
    q.PayrollRunId=@ClaimRunId,
    q.UpdatedAt=CURRENT_TIMESTAMP
WHERE 1=1 {queueEmployeeFilter};", new { PayRunId = payRunId, PayrollStatus = claimStatus, ClaimRunId = claimRunId, EmployeeIds = employees }, transaction);
    }

    private static async Task<bool> TableExistsAsync(MySqlConnection connection, MySqlTransaction? transaction, string tableName) =>
        await connection.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=@TableName", new { TableName = tableName }, transaction) > 0;

    private static string Trunc(string? value, int max) =>
        string.IsNullOrEmpty(value) || value.Length <= max ? value ?? "" : value[..max];

    private static async Task EnsureColumnAsync(MySqlConnection connection, string tableName, string columnName, string definition)
    {
        var exists = await connection.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @TableName AND COLUMN_NAME = @ColumnName", new { TableName = tableName, ColumnName = columnName });
        if (exists == 0) await connection.ExecuteAsync($"ALTER TABLE `{tableName}` ADD COLUMN `{columnName}` {definition}");
    }

    private static async Task EnsureForeignKeyAsync(MySqlConnection connection, string tableName, string constraintName, string definition)
    {
        var exists = await connection.ExecuteScalarAsync<int>(@"
SELECT COUNT(*)
FROM INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = DATABASE()
  AND CONSTRAINT_NAME = @ConstraintName;", new { ConstraintName = constraintName });

        if (exists == 0)
            await connection.ExecuteAsync($"ALTER TABLE `{tableName}` ADD CONSTRAINT `{constraintName}` {definition}");
    }

    private static async Task EnsurePayRunIndexAsync(MySqlConnection connection)
    {
        var oldIndex = await connection.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payruns' AND INDEX_NAME = 'UX_PayRuns_PayPeriod'");
        if (oldIndex > 0) await connection.ExecuteAsync("ALTER TABLE payruns DROP INDEX UX_PayRuns_PayPeriod");
        var clientPeriodIndex = await connection.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payruns' AND INDEX_NAME = 'UX_PayRuns_Client_Period'");
        if (clientPeriodIndex > 0) await connection.ExecuteAsync("ALTER TABLE payruns DROP INDEX UX_PayRuns_Client_Period");
        var runCodeIndex = await connection.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payruns' AND INDEX_NAME = 'UX_PayRuns_Client_Period_Code'");
        if (runCodeIndex == 0) await connection.ExecuteAsync("ALTER TABLE payruns ADD UNIQUE KEY UX_PayRuns_Client_Period_Code (ClientId, PayPeriod, RunCode)");
    }

    private static async Task CleanupObsoletePayRunValidationIssuesAsync(MySqlConnection connection)
    {
        const string bankValidationMessage = "Bank account number or IFSC is missing.";
        const string panValidationMessage = "PAN is missing; income tax reporting may be incomplete.";
        const string uanValidationMessage = "UAN is missing while EPF is enabled.";
        await connection.ExecuteAsync(@"DELETE FROM payroll_validation_issues
WHERE StepName='Bank Details Validation'
   OR StepName='PAN Validation'
   OR StepName='Provident Fund'
   OR Message IN @Messages;", new { Messages = new[] { bankValidationMessage, panValidationMessage, uanValidationMessage } });
        await connection.ExecuteAsync(@"UPDATE payruns
SET ProcessingError = TRIM(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(ProcessingError, @BankTriple, ''), @BankDouble, ''), @Bank, ''), @Pan, ''), @Uan, ''))
WHERE ProcessingError LIKE @LikeBank
   OR ProcessingError LIKE @LikePan
   OR ProcessingError LIKE @LikeUan;", new
        {
            Bank = bankValidationMessage,
            BankDouble = $"{bankValidationMessage} {bankValidationMessage}",
            BankTriple = $"{bankValidationMessage} {bankValidationMessage} {bankValidationMessage}",
            Pan = panValidationMessage,
            Uan = uanValidationMessage,
            LikeBank = $"%{bankValidationMessage}%",
            LikePan = $"%{panValidationMessage}%",
            LikeUan = $"%{uanValidationMessage}%"
        });
    }
}
