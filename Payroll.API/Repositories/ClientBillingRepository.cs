using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using static Payroll.API.Models.ClientBillingServiceCharge;
using System.Collections.Concurrent;
using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Xml.Linq;

namespace Payroll.API.Repositories;

public class ClientBillingRepository(IConfiguration configuration)
{
    private static readonly ConcurrentDictionary<Guid, ClientImportJobStatus> ImportJobs = new();
    private static readonly string[] RateCardTypes = ["All", "Service Charge", "Reimbursement", "Bonus", "Statutory Compliance Charges"];
    private static readonly string[] RateTypes = ["Percentage", "Fixed"];
    private static readonly string[] AdvancedLineTypes = ["Base Amount", "Payroll Component", "Component Category", "Statutory Type", "Fixed Charge", "Commission", ClientBillingCostRuleLine.DeductionByReason];
    private static readonly string[] AdvancedRateTypes = ["Actual", "Percent", "Fixed"];
    private static readonly string[] AdvancedBaseTypes = ["Processed Amount", "Net Pay", "Gross Pay", "Employer Cost", "Billable Salary"];
    private static readonly string[] ImportHeaders = ["Client Id", "Work Location Id", "Rate Card Type", "Rate Type", "Value", "Tax Basis", "GST Rate %", "Effective From", "Effective To", "Active"];
    private MySqlConnection Connection() => new(configuration.GetConnectionString("Default"));

    public async Task InitializeAsync()
    {
        var migrationConnection = new MySqlConnectionStringBuilder(configuration.GetConnectionString("Default")) { AllowUserVariables = true };
        await using var db = new MySqlConnection(migrationConnection.ConnectionString);
        await db.OpenAsync();
        await EnsureTablesAsync(db);
        using var sql = typeof(ClientBillingRepository).Assembly.GetManifestResourceStream("Payroll.API.Database.ClientBillingInvoiceDocuments.sql")
            ?? throw new InvalidOperationException("The invoice document schema is missing.");
        using var reader = new StreamReader(sql);
        await db.ExecuteAsync(await reader.ReadToEndAsync());
        using var regionalSchema = typeof(ClientBillingRepository).Assembly.GetManifestResourceStream("Payroll.API.Database.ClientBillingInvoiceRegionScope.sql")
            ?? throw new InvalidOperationException("The regional invoice schema is missing.");
        using var regionalReader = new StreamReader(regionalSchema);
        await db.ExecuteAsync(await regionalReader.ReadToEndAsync());
    }

    public async Task<ClientBillingModule> GetModuleAsync()
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureTablesAsync(db);
        var enabled = await db.ExecuteScalarAsync<bool?>("SELECT IsEnabled FROM client_billing_settings WHERE Id=1");
        var advanced = await db.ExecuteScalarAsync<bool?>("SELECT AdvancedCostingEnabled FROM client_billing_settings WHERE Id=1");
        return new ClientBillingModule { IsEnabled = enabled ?? false, AdvancedCostingEnabled = advanced ?? false };
    }

    public async Task SaveModuleAsync(ClientBillingModule module)
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureTablesAsync(db);
        await db.ExecuteAsync(@"INSERT INTO client_billing_settings (Id,IsEnabled,AdvancedCostingEnabled) VALUES (1,@IsEnabled,@AdvancedCostingEnabled)
ON DUPLICATE KEY UPDATE IsEnabled=@IsEnabled, AdvancedCostingEnabled=@AdvancedCostingEnabled, UpdatedAt=CURRENT_TIMESTAMP", module);
    }

    public async Task<ClientBillingAdvancedSetup> GetAdvancedAsync(int? clientId = null)
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureTablesAsync(db);
        return new ClientBillingAdvancedSetup
        {
            Headers = await db.QueryAsync<ClientBillingCostRuleHeader>(@"SELECT h.*, c.Name ClientName, COALESCE(w.Name,'All locations') WorkLocationName
FROM client_billing_cost_rule_headers h
JOIN clients c ON c.Id=h.ClientId
LEFT JOIN worklocations w ON w.Id=h.WorkLocationId
WHERE (@ClientId IS NULL OR h.ClientId=@ClientId)
ORDER BY c.Name, WorkLocationName, h.EffectiveFrom DESC, h.Id DESC", new { ClientId = clientId }),
            Lines = await db.QueryAsync<ClientBillingCostRuleLine>(@"SELECT l.*, h.RuleName FROM client_billing_cost_rule_lines l JOIN client_billing_cost_rule_headers h ON h.Id=l.HeaderId WHERE (@ClientId IS NULL OR h.ClientId=@ClientId) ORDER BY h.RuleName,l.SortOrder,l.Id", new { ClientId = clientId }),
            Components = await db.QueryAsync<PayslipDesignCode>("SELECT Code,Name,Category FROM salarycomponents WHERE Active=TRUE ORDER BY Name,Code")
        };
    }

    public async Task<(long Id, string Error)> SaveAdvancedHeaderAsync(ClientBillingCostRuleHeader row, ClientBillingServiceCharge? serviceCharge = null)
    {
        var error = ValidateAdvancedHeader(row);
        if (!string.IsNullOrWhiteSpace(error)) return (0, error);
        await using var db = Connection(); await db.OpenAsync(); await EnsureTablesAsync(db);
        await using var tx = await db.BeginTransactionAsync();
        // Serialize rule creation for the same client, including when it has no rules yet.
        if (await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@ClientId AND IsActive=TRUE FOR UPDATE", row, tx) is null)
            return (0, "Select an active client.");
        row.WorkLocationId = row.WorkLocationId is > 0 ? row.WorkLocationId : null;
        if (row.WorkLocationId is > 0 && await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM worklocations WHERE Id=@WorkLocationId AND ClientId=@ClientId AND IsActive=TRUE", row, tx) == 0) return (0, "Select an active work location for the selected client.");
        var saved = row.Id > 0 ? await db.QuerySingleOrDefaultAsync<ClientBillingCostRuleHeader>(
            "SELECT * FROM client_billing_cost_rule_headers WHERE Id=@Id AND ClientId=@ClientId FOR UPDATE", row, tx) : null;
        if (row.Id > 0 && saved is null) return (0, "This client’s billing rule could not be found. Refresh and try again.");
        if (row.InvoiceItems is null) row.InvoiceItems = saved?.InvoiceItems;
        else
        {
            var codes = row.InvoiceItems.Select(InvoiceComponentCode).Where(code => !string.IsNullOrEmpty(code)).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
            var activeCodes = codes.Length == 0 ? [] : await db.QueryAsync<string>(
                "SELECT Code FROM salarycomponents WHERE Active=TRUE AND Code IN @Codes ORDER BY Id LOCK IN SHARE MODE", new { Codes = codes }, tx);
            error = NormalizeInvoiceItems(row, saved?.InvoiceItems, activeCodes);
            if (error.Length > 0) return (0, error);
        }
        if (row.IsActive && (saved is null || !saved.IsActive || saved.WorkLocationId != row.WorkLocationId
            || saved.EffectiveFrom.Date != row.EffectiveFrom.Date || saved.EffectiveTo?.Date != row.EffectiveTo?.Date))
        {
            var overlap = await db.ExecuteScalarAsync<string?>(@"SELECT RuleName FROM client_billing_cost_rule_headers
WHERE ClientId=@ClientId AND WorkLocationId <=> @WorkLocationId AND IsActive=TRUE AND Id<>@Id
AND (@EffectiveTo IS NULL OR EffectiveFrom<=@EffectiveTo) AND (EffectiveTo IS NULL OR EffectiveTo>=@EffectiveFrom) LIMIT 1", row, tx);
            if (overlap is not null) return (0, $"These dates overlap the active billing rule '{overlap}' for this client and work location.");
        }
        var id = row.Id;
        if (saved is null)
            id = await db.ExecuteScalarAsync<long>(@"INSERT INTO client_billing_cost_rule_headers (ClientId,WorkLocationId,RuleName,EffectiveFrom,EffectiveTo,GstRatePercent,InvoiceItemsJson,IsActive)
VALUES (@ClientId,@WorkLocationId,@RuleName,@EffectiveFrom,@EffectiveTo,@GstRatePercent,@InvoiceItemsJson,@IsActive); SELECT LAST_INSERT_ID();", row, tx);
        else
            await db.ExecuteAsync(@"UPDATE client_billing_cost_rule_headers SET WorkLocationId=@WorkLocationId,RuleName=@RuleName,EffectiveFrom=@EffectiveFrom,EffectiveTo=@EffectiveTo,GstRatePercent=@GstRatePercent,InvoiceItemsJson=@InvoiceItemsJson,IsActive=@IsActive,UpdatedAt=CURRENT_TIMESTAMP WHERE Id=@Id AND ClientId=@ClientId", row, tx);
        if (serviceCharge is not null)
        {
            var commissions = (await db.QueryAsync<ClientBillingCostRuleLine>(@"SELECT * FROM client_billing_cost_rule_lines
WHERE HeaderId=@Id AND LineType='Commission' AND IsActive=TRUE FOR UPDATE", new { Id = id }, tx)).AsList();
            error = ValidateServiceCharge(serviceCharge, commissions);
            if (error.Length > 0) return (0, error);
            var matchValue = commissions.FirstOrDefault() is { BaseType: not SalaryComponentBase } previous ? previous.MatchValue : "Service Charge";
            if (serviceCharge.BaseType == SalaryComponentBase)
            {
                var code = await ActiveComponentCodeAsync(db, tx, serviceCharge.ComponentCode);
                if (code is null) return (0, "Select an active salary component for the service charge.");
                matchValue = code;
            }
            if (saved is null) await db.ExecuteAsync(InsertAdvancedLine, StandardSalaryLines(id), tx);
            if (serviceCharge.LineId == 0)
            {
                var line = new ClientBillingCostRuleLine { HeaderId = id, LineType = "Commission", MatchValue = matchValue, BillingTreatment = "Add Percentage",
                    BaseType = serviceCharge.BaseType, RateType = "Percent", RateValue = serviceCharge.RatePercent, DisplayGroup = "Commission",
                    SortOrder = 90, TaxApplicable = serviceCharge.TaxApplicable, CommissionApplicable = false };
                await db.ExecuteAsync(InsertAdvancedLine, line, tx);
            }
            else
                await db.ExecuteAsync(@"UPDATE client_billing_cost_rule_lines SET BaseType=@BaseType,MatchValue=@MatchValue,RateValue=@RatePercent,TaxApplicable=@TaxApplicable
WHERE Id=@LineId AND HeaderId=@HeaderId", new { serviceCharge.BaseType, MatchValue = matchValue, serviceCharge.RatePercent, serviceCharge.TaxApplicable, serviceCharge.LineId, HeaderId = id }, tx);
        }
        await tx.CommitAsync();
        return (id, "");
    }

    private const string InsertAdvancedLine = @"INSERT INTO client_billing_cost_rule_lines (HeaderId,LineType,MatchValue,BillingTreatment,BaseType,RateType,RateValue,TaxApplicable,CommissionApplicable,DisplayGroup,SortOrder,IsActive)
VALUES (@HeaderId,@LineType,@MatchValue,@BillingTreatment,@BaseType,@RateType,@RateValue,@TaxApplicable,@CommissionApplicable,@DisplayGroup,@SortOrder,@IsActive)";

    private static Task<string?> ActiveComponentCodeAsync(MySqlConnection db, MySqlTransaction tx, string? code) =>
        db.ExecuteScalarAsync<string?>("SELECT Code FROM salarycomponents WHERE Code=@Code AND Active=TRUE LOCK IN SHARE MODE", new { Code = code?.Trim() }, tx);

    private static string? InvoiceComponentCode(string? token) =>
        token?.Trim() is string item && item.StartsWith("component:", StringComparison.OrdinalIgnoreCase) ? item["component:".Length..].Trim() : null;

    internal static string NormalizeInvoiceItems(ClientBillingCostRuleHeader row, string[]? savedItems, IEnumerable<string> activeCodes)
    {
        var knownCodes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var code in activeCodes) knownCodes[code] = code;
        foreach (var token in savedItems ?? [])
            if (InvoiceComponentCode(token) is { Length: > 0 } savedCode) knownCodes.TryAdd(savedCode, savedCode);
        var unique = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var normalized = new List<string>();
        foreach (var token in row.InvoiceItems ?? [])
        {
            var item = token?.Trim().ToLowerInvariant();
            if (InvoiceComponentCode(token) is string requestedCode && knownCodes.TryGetValue(requestedCode, out var code))
                item = "component:" + code;
            else if (item is not ("service-charge" or "gst"))
                return "Select a valid invoice item from the available salary components, service charge or GST.";
            if (!unique.Add(item)) return "Select each invoice item only once.";
            normalized.Add(item);
        }
        row.InvoiceItems = normalized.ToArray();
        return Encoding.UTF8.GetByteCount(row.InvoiceItemsJson ?? "") > 65535 ? "The invoice formula exceeds the storage limit." : "";
    }

    public Task<bool> DeleteAdvancedRuleAsync(long id, int clientId) => DeleteAdvancedAsync(id, clientId, null);

    public Task<bool> DeleteAdvancedLineAsync(long id, long headerId, int clientId) => DeleteAdvancedAsync(headerId, clientId, id);

    private async Task<bool> DeleteAdvancedAsync(long headerId, int clientId, long? lineId)
    {
        if (headerId <= 0 || clientId <= 0 || lineId is <= 0) return false;
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var scope = new { HeaderId = headerId, ClientId = clientId, LineId = lineId };
        // Use the same client, header, lines lock order as rule saves.
        if (await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@ClientId FOR UPDATE", scope, tx) is null) return false;
        if (await db.ExecuteScalarAsync<long?>("SELECT Id FROM client_billing_cost_rule_headers WHERE Id=@HeaderId AND ClientId=@ClientId FOR UPDATE", scope, tx) is null) return false;
        if (lineId.HasValue)
        {
            if (await db.ExecuteAsync("DELETE FROM client_billing_cost_rule_lines WHERE Id=@LineId AND HeaderId=@HeaderId", scope, tx) == 0) return false;
        }
        else
        {
            await db.ExecuteAsync("DELETE FROM client_billing_cost_rule_lines WHERE HeaderId=@HeaderId", scope, tx);
            await db.ExecuteAsync("DELETE FROM client_billing_cost_rule_headers WHERE Id=@HeaderId AND ClientId=@ClientId", scope, tx);
        }
        await tx.CommitAsync();
        return true;
    }

    public async Task<(long Id, string Error)> SaveAdvancedLineAsync(ClientBillingCostRuleLine row, int? clientId = null)
    {
        var error = ValidateAdvancedLine(row);
        if (!string.IsNullOrWhiteSpace(error)) return (0, error);
        await using var db = Connection(); await db.OpenAsync(); await EnsureTablesAsync(db);
        await using var tx = await db.BeginTransactionAsync();
        var owner = await db.ExecuteScalarAsync<int?>("SELECT ClientId FROM client_billing_cost_rule_headers WHERE Id=@HeaderId FOR UPDATE", row, tx);
        if (owner is null || (clientId.HasValue && owner != clientId)) return (0, "Select a valid advanced rule header.");
        if (row.LineType == ClientBillingCostRuleLine.DeductionByReason)
        {
            row.MatchValue = BillingReasonKey(row.MatchValue);
            if (row.IsActive)
            {
                var existingReasons = await db.QueryAsync<string>("""
                    SELECT MatchValue FROM client_billing_cost_rule_lines
                    WHERE HeaderId=@HeaderId AND Id<>@Id AND LineType=@LineType AND IsActive=TRUE
                    """, row, tx);
                if (existingReasons.Any(reason => BillingReasonKey(reason) == row.MatchValue))
                    return (0, "This adjustment reason is already deducted by the billing rule.");
            }
        }
        if (row.BaseType == SalaryComponentBase && (row.IsActive || row.Id <= 0))
        {
            var code = await ActiveComponentCodeAsync(db, tx, row.MatchValue);
            if (code is null) return (0, "Select an active salary component for the service charge.");
            row.MatchValue = code;
        }
        long id;
        if (row.Id <= 0)
        {
            id = await db.ExecuteScalarAsync<long>(InsertAdvancedLine + "; SELECT LAST_INSERT_ID();", row, tx);
        }
        else
        {
            var previousOwner = await db.ExecuteScalarAsync<int?>(@"SELECT h.ClientId FROM client_billing_cost_rule_lines l
JOIN client_billing_cost_rule_headers h ON l.HeaderId=h.Id WHERE l.Id=@Id FOR UPDATE", row, tx);
            if (!previousOwner.HasValue || (clientId.HasValue && previousOwner != clientId)) return (0, "The billing rule line could not be found.");
            await db.ExecuteAsync(@"UPDATE client_billing_cost_rule_lines SET HeaderId=@HeaderId,LineType=@LineType,MatchValue=@MatchValue,BillingTreatment=@BillingTreatment,BaseType=@BaseType,RateType=@RateType,RateValue=@RateValue,TaxApplicable=@TaxApplicable,CommissionApplicable=@CommissionApplicable,DisplayGroup=@DisplayGroup,SortOrder=@SortOrder,IsActive=@IsActive WHERE Id=@Id", row, tx);
            id = row.Id;
        }
        await tx.CommitAsync();
        return (id, "");
    }

    public Task<(long HeaderId, string Error)> CreateStandardAdvancedTemplateAsync(int clientId, int? workLocationId, decimal commissionPercent, decimal gstRatePercent) =>
        SaveAdvancedHeaderAsync(new ClientBillingCostRuleHeader { ClientId = clientId, WorkLocationId = workLocationId, RuleName = "Salary + employer statutory + commission", GstRatePercent = gstRatePercent },
            new ClientBillingServiceCharge(0, "Billable Salary", commissionPercent, true));

    private static ClientBillingCostRuleLine[] StandardSalaryLines(long headerId) =>
        [
            new ClientBillingCostRuleLine { HeaderId = headerId, LineType = "Component Category", MatchValue = "Earning", BillingTreatment = "Bill Actual", RateType = "Actual", DisplayGroup = "Salary", SortOrder = 10, TaxApplicable = true, CommissionApplicable = true },
            new ClientBillingCostRuleLine { HeaderId = headerId, LineType = "Component Category", MatchValue = "Reimbursement", BillingTreatment = "Bill Actual", RateType = "Actual", DisplayGroup = "Reimbursement", SortOrder = 20, TaxApplicable = true, CommissionApplicable = false },
            new ClientBillingCostRuleLine { HeaderId = headerId, LineType = "Statutory Type", MatchValue = "PF Employer", BillingTreatment = "Bill Actual", RateType = "Actual", DisplayGroup = "Employer Statutory", SortOrder = 30, TaxApplicable = true, CommissionApplicable = false },
            new ClientBillingCostRuleLine { HeaderId = headerId, LineType = "Statutory Type", MatchValue = "ESI Employer", BillingTreatment = "Bill Actual", RateType = "Actual", DisplayGroup = "Employer Statutory", SortOrder = 40, TaxApplicable = true, CommissionApplicable = false },
            new ClientBillingCostRuleLine { HeaderId = headerId, LineType = "Payroll Component", MatchValue = "EDLI", BillingTreatment = "Bill Actual", RateType = "Actual", DisplayGroup = "Employer Statutory", SortOrder = 50, TaxApplicable = true, CommissionApplicable = false },
            new ClientBillingCostRuleLine { HeaderId = headerId, LineType = "Payroll Component", MatchValue = "PF_ADMIN", BillingTreatment = "Bill Actual", RateType = "Actual", DisplayGroup = "Employer Statutory", SortOrder = 60, TaxApplicable = true, CommissionApplicable = false }
        ];

    public async Task<IEnumerable<ClientBillingConfiguration>> GetAsync(int? clientId = null)
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureTablesAsync(db);
        return await db.QueryAsync<ClientBillingConfiguration>(@"SELECT b.*, c.Name AS ClientName, COALESCE(w.Name,'All locations') AS WorkLocationName
FROM client_billing_configurations b
JOIN clients c ON c.Id=b.ClientId
LEFT JOIN worklocations w ON w.Id=b.WorkLocationId
WHERE (@ClientId IS NULL OR b.ClientId=@ClientId)
ORDER BY c.Name, WorkLocationName, b.RateCardType, b.EffectiveFrom DESC, b.Id DESC", new { ClientId = clientId });
    }

    public async Task<(long Id, string Error)> SaveAsync(ClientBillingConfiguration row)
    {
        var error = Validate(row);
        if (!string.IsNullOrWhiteSpace(error)) return (0, error);
        await using var db = Connection(); await db.OpenAsync(); await EnsureTablesAsync(db);
        var clientExists = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM clients WHERE Id=@ClientId AND IsActive=TRUE", row);
        if (clientExists == 0) return (0, "Select an active client.");
        if (row.WorkLocationId is > 0)
        {
            var locationExists = await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM worklocations WHERE Id=@WorkLocationId AND ClientId=@ClientId AND IsActive=TRUE", row);
            if (locationExists == 0) return (0, "Select an active work location for the selected client.");
        }
        row.WorkLocationId = row.WorkLocationId is > 0 ? row.WorkLocationId : null;
        if (row.Id <= 0)
        {
            var id = await db.ExecuteScalarAsync<long>(@"INSERT INTO client_billing_configurations (ClientId,WorkLocationId,RateCardType,RateType,Value,TaxInclusive,GstRatePercent,EffectiveFrom,EffectiveTo,IsActive)
VALUES (@ClientId,@WorkLocationId,@RateCardType,@RateType,@Value,@TaxInclusive,@GstRatePercent,@EffectiveFrom,@EffectiveTo,@IsActive); SELECT LAST_INSERT_ID();", row);
            return (id, "");
        }
        await db.ExecuteAsync(@"UPDATE client_billing_configurations SET ClientId=@ClientId,WorkLocationId=@WorkLocationId,RateCardType=@RateCardType,RateType=@RateType,Value=@Value,TaxInclusive=@TaxInclusive,GstRatePercent=@GstRatePercent,EffectiveFrom=@EffectiveFrom,EffectiveTo=@EffectiveTo,IsActive=@IsActive,UpdatedAt=CURRENT_TIMESTAMP WHERE Id=@Id", row);
        return (row.Id, "");
    }

    public async Task<byte[]> BuildImportTemplateAsync()
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureTablesAsync(db);
        var clients = (await db.QueryAsync<(int Id, string Name, string Code)>("SELECT Id, Name, COALESCE(Code, '') Code FROM clients WHERE IsActive=TRUE ORDER BY Name")).ToList();
        var locations = (await db.QueryAsync<(int Id, int ClientId, string Name)>("SELECT Id, ClientId, Name FROM worklocations WHERE IsActive=TRUE ORDER BY ClientId, Name")).ToList();
        var sampleClient = clients.FirstOrDefault();
        var sample = new[] { sampleClient.Id > 0 ? sampleClient.Id.ToString(CultureInfo.InvariantCulture) : "", "", "All", "Percentage", "0", "Excluding", "18", DateTime.Today.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), "", "TRUE" };
        var reference = new List<string[]>
        {
            new[] { "Clients", "", "" },
            new[] { "Client Id", "Client Name", "Client Code" }
        };
        reference.AddRange(clients.Select(client => new[] { client.Id.ToString(CultureInfo.InvariantCulture), client.Name, client.Code }));
        reference.Add(Array.Empty<string>());
        reference.AddRange(new[]
        {
            new[] { "Work Locations", "", "" },
            new[] { "Work Location Id", "Client Id", "Work Location Name" }
        });
        reference.AddRange(locations.Select(location => new[] { location.Id.ToString(CultureInfo.InvariantCulture), location.ClientId.ToString(CultureInfo.InvariantCulture), location.Name }));
        reference.Add(Array.Empty<string>());
        reference.AddRange(new[]
        {
            new[] { "Options", "Values", "Notes" },
            new[] { "Rate Card Type", string.Join(", ", RateCardTypes), "" },
            new[] { "Rate Type", string.Join(", ", RateTypes), "" },
            new[] { "Tax Basis", "Excluding, Inclusive", "" },
            new[] { "Active", "TRUE, FALSE", "" },
            new[] { "Work Location Id", "Blank or 0", "Applies to all locations for that client" }
        });
        return BuildXlsx(("Client Billing", new[] { ImportHeaders, sample }), ("Reference", reference));
    }

    public async Task<ClientImportJobStatus> StartImportJobAsync(IFormFile file)
    {
        var rows = await ParseImportFileAsync(file);
        var totalRows = Math.Max(0, rows.Skip(1).Count(row => row.Any(value => !string.IsNullOrWhiteSpace(value))));
        var job = new ClientImportJobStatus(Guid.NewGuid(), "Queued", totalRows, 0, 0, 0, []);
        ImportJobs[job.JobId] = job;
        _ = Task.Run(async () =>
        {
            SetImportJob(job.JobId, current => current with { State = "Processing" });
            try
            {
                var result = await ImportRowsAsync(rows, (completed, inserted, updated) => SetImportJob(job.JobId, current => current with { CompletedRows = completed, Inserted = inserted, Updated = updated }));
                SetImportJob(job.JobId, current => current with { State = result.Errors.Count > 0 ? "Failed" : "Completed", TotalRows = result.TotalRows, CompletedRows = result.TotalRows, Inserted = result.Inserted, Updated = result.Updated, Errors = result.Errors });
            }
            catch (Exception ex)
            {
                SetImportJob(job.JobId, current => current with { State = "Failed", Errors = [$"Import failed: {ex.Message}"] });
            }
        });
        return job;
    }

    public ClientImportJobStatus? GetImportJob(Guid jobId) => ImportJobs.TryGetValue(jobId, out var job) ? job : null;

    private async Task<ClientImportResult> ImportRowsAsync(List<List<string>> rows, Action<int, int, int>? progress = null)
    {
        await using var db = Connection(); await db.OpenAsync(); await EnsureTablesAsync(db);
        await using var tx = await db.BeginTransactionAsync();
        try
        {
            var totalRows = Math.Max(0, rows.Skip(1).Count(row => row.Any(value => !string.IsNullOrWhiteSpace(value))));
            if (rows.Count < 2 || totalRows == 0)
                return new ClientImportResult(0, 0, 0, ["Import file has no data rows."]);

            var header = rows[0].Select(Norm).ToList();
            var clients = (await db.QueryAsync<int>("SELECT Id FROM clients WHERE IsActive=TRUE", transaction: tx)).ToHashSet();
            var locations = (await db.QueryAsync<(int Id, int ClientId)>("SELECT Id, ClientId FROM worklocations WHERE IsActive=TRUE", transaction: tx)).ToDictionary(item => item.Id, item => item.ClientId);
            var inserted = 0;
            var updated = 0;
            var completed = 0;
            var errors = new List<string>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            for (var i = 1; i < rows.Count; i++)
            {
                var row = rows[i];
                if (row.All(string.IsNullOrWhiteSpace)) continue;

                string V(params string[] names)
                {
                    foreach (var name in names)
                    {
                        var ix = header.IndexOf(Norm(name));
                        if (ix >= 0 && ix < row.Count) return row[ix].Trim();
                    }
                    return "";
                }

                var rowNumber = i + 1;
                var rowErrors = new List<string>();
                var clientId = int.TryParse(V("Client Id"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedClientId) ? parsedClientId : 0;
                var locationId = int.TryParse(V("Work Location Id"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsedLocationId) ? parsedLocationId : 0;
                var rateCardType = NormalizeOption(V("Rate Card Type"), RateCardTypes);
                var rateType = NormalizeOption(V("Rate Type"), RateTypes);
                var valueText = V("Value");
                var gstText = V("GST Rate %");
                var taxText = V("Tax Basis");
                var activeText = V("Active");
                var effectiveFrom = ParseImportDate(V("Effective From"), out var fromOk);
                var effectiveTo = ParseOptionalImportDate(V("Effective To", "Effective To Date"), out var toOk);
                var value = ParseDecimal(valueText, out var valueOk);
                var gstOk = true;
                var gst = string.IsNullOrWhiteSpace(gstText) ? 18m : ParseDecimal(gstText, out gstOk);
                if (string.IsNullOrWhiteSpace(gstText)) gstOk = true;
                var taxInclusive = ParseTaxBasis(taxText, out var taxOk);
                var isActive = ParseImportFlag(activeText, true);

                if (clientId <= 0) rowErrors.Add($"Row {rowNumber}: Client Id is required.");
                else if (!clients.Contains(clientId)) rowErrors.Add($"Row {rowNumber}: Client Id {clientId} was not found.");
                if (locationId > 0 && (!locations.TryGetValue(locationId, out var locationClientId) || locationClientId != clientId)) rowErrors.Add($"Row {rowNumber}: Work Location Id {locationId} was not found for Client Id {clientId}.");
                if (!RateCardTypes.Contains(rateCardType)) rowErrors.Add($"Row {rowNumber}: Rate Card Type is invalid.");
                if (!RateTypes.Contains(rateType)) rowErrors.Add($"Row {rowNumber}: Rate Type is invalid.");
                if (!valueOk || value < 0) rowErrors.Add($"Row {rowNumber}: Value must be a non-negative number.");
                if (!taxOk) rowErrors.Add($"Row {rowNumber}: Tax Basis must be Excluding or Inclusive.");
                if (!gstOk || gst < 0 || gst > 100) rowErrors.Add($"Row {rowNumber}: GST Rate % must be between 0 and 100.");
                if (!fromOk) rowErrors.Add($"Row {rowNumber}: Effective From is required as a valid date.");
                if (!toOk) rowErrors.Add($"Row {rowNumber}: Effective To must be a valid date when filled.");
                if (fromOk && effectiveTo.HasValue && effectiveTo.Value.Date < effectiveFrom.Date) rowErrors.Add($"Row {rowNumber}: Effective To cannot be before Effective From.");
                if (!IsImportFlag(activeText)) rowErrors.Add($"Row {rowNumber}: Active must be TRUE/FALSE.");
                var key = $"{clientId}:{locationId}:{rateCardType}:{rateType}:{effectiveFrom:yyyy-MM-dd}";
                if (rowErrors.Count == 0 && !seen.Add(key)) rowErrors.Add($"Row {rowNumber}: Billing configuration duplicates an earlier row for the same client/location/type/effective date.");

                if (rowErrors.Count > 0)
                {
                    errors.AddRange(rowErrors);
                    completed++;
                    progress?.Invoke(completed, inserted, updated);
                    continue;
                }

                var args = new
                {
                    ClientId = clientId,
                    WorkLocationId = locationId > 0 ? locationId : (int?)null,
                    WorkLocationRef = locationId,
                    RateCardType = rateCardType,
                    RateType = rateType,
                    Value = value,
                    TaxInclusive = taxInclusive,
                    GstRatePercent = gst,
                    EffectiveFrom = effectiveFrom.Date,
                    EffectiveTo = effectiveTo?.Date,
                    IsActive = isActive
                };
                var existingId = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM client_billing_configurations
WHERE ClientId=@ClientId AND COALESCE(WorkLocationId,0)=@WorkLocationRef AND RateCardType=@RateCardType AND RateType=@RateType AND EffectiveFrom=@EffectiveFrom
ORDER BY Id LIMIT 1", args, tx);
                if (existingId is null)
                {
                    await db.ExecuteScalarAsync<long>(@"INSERT INTO client_billing_configurations (ClientId,WorkLocationId,RateCardType,RateType,Value,TaxInclusive,GstRatePercent,EffectiveFrom,EffectiveTo,IsActive)
VALUES (@ClientId,@WorkLocationId,@RateCardType,@RateType,@Value,@TaxInclusive,@GstRatePercent,@EffectiveFrom,@EffectiveTo,@IsActive); SELECT LAST_INSERT_ID();", args, tx);
                    inserted++;
                }
                else
                {
                    await db.ExecuteAsync(@"UPDATE client_billing_configurations SET Value=@Value,TaxInclusive=@TaxInclusive,GstRatePercent=@GstRatePercent,EffectiveTo=@EffectiveTo,IsActive=@IsActive,UpdatedAt=CURRENT_TIMESTAMP WHERE Id=@Id", new { Id = existingId.Value, args.Value, args.TaxInclusive, args.GstRatePercent, args.EffectiveTo, args.IsActive }, tx);
                    updated++;
                }

                completed++;
                progress?.Invoke(completed, inserted, updated);
            }

            if (errors.Count > 0)
            {
                await tx.RollbackAsync();
                return new ClientImportResult(totalRows, 0, 0, errors);
            }

            await tx.CommitAsync();
            return new ClientImportResult(totalRows, inserted, updated, []);
        }
        catch (Exception ex)
        {
            await tx.RollbackAsync();
            return new ClientImportResult(0, 0, 0, [$"Import failed: {ex.Message}"]);
        }
    }

    static string Validate(ClientBillingConfiguration row)
    {
        if (row.ClientId <= 0) return "Select a client.";
        if (!RateCardTypes.Contains(row.RateCardType)) return "Select a valid rate card type.";
        if (!RateTypes.Contains(row.RateType)) return "Select a valid rate type.";
        if (row.Value < 0) return "Value cannot be negative.";
        if (row.GstRatePercent < 0 || row.GstRatePercent > 100) return "GST rate must be between 0 and 100.";
        if (row.EffectiveFrom == default) return "Effective from date is required.";
        if (row.EffectiveTo.HasValue && row.EffectiveTo.Value.Date < row.EffectiveFrom.Date) return "Effective to date cannot be before effective from.";
        return "";
    }

    static string ValidateAdvancedHeader(ClientBillingCostRuleHeader row)
    {
        if (row.ClientId <= 0) return "Select a client.";
        if (string.IsNullOrWhiteSpace(row.RuleName)) return "Rule name is required.";
        if (row.RuleName.Trim().Length > 180 || row.Id < 0) return "Enter a valid billing rule.";
        row.RuleName = row.RuleName.Trim();
        row.EffectiveFrom = row.EffectiveFrom.Date;
        row.EffectiveTo = row.EffectiveTo?.Date;
        if (row.GstRatePercent < 0 || row.GstRatePercent > 100) return "GST rate must be between 0 and 100.";
        if (decimal.Round(row.GstRatePercent, 4) != row.GstRatePercent) return "Use up to four decimal places for GST.";
        if (row.EffectiveFrom == default) return "Effective from date is required.";
        if (row.EffectiveTo.HasValue && row.EffectiveTo.Value.Date < row.EffectiveFrom.Date) return "Effective to date cannot be before effective from.";
        return "";
    }

    internal static string ValidateServiceCharge(ClientBillingServiceCharge charge, List<ClientBillingCostRuleLine> activeCommissions)
    {
        if (!IsSimpleServiceChargeBase(charge.BaseType)) return "Select a valid service charge base.";
        if (charge.BaseType == SalaryComponentBase && string.IsNullOrWhiteSpace(charge.ComponentCode)) return "Select a salary component for the service charge.";
        if (charge.RatePercent is < 0 or > 100 || decimal.Round(charge.RatePercent, 4) != charge.RatePercent)
            return "Enter a service charge between 0 and 100 with up to four decimal places.";
        if (charge.LineId == 0 && activeCommissions.Count == 0) return "";
        if (activeCommissions.Count == 1 && charge.LineId == activeCommissions[0].Id && charge.LineId > 0
            && activeCommissions[0].RateType == "Percent" && IsSimpleServiceChargeBase(activeCommissions[0].BaseType)) return "";
        return "The service charge lines changed or use a custom calculation. Refresh and review the rule lines.";
    }

    private static bool IsSimpleServiceChargeBase(string baseType) =>
        baseType is "Basic Pay" or "Billable Salary" or SalaryComponentBase or MonthlyCtcBase;

    internal static string BillingReasonKey(string reason) => System.Text.RegularExpressions.Regex.Replace(reason.Trim().ToUpperInvariant(), @"[\s_]+", "_");

    static string ValidateAdvancedLine(ClientBillingCostRuleLine row)
    {
        if (row.HeaderId <= 0) return "Select a rule header.";
        if (!AdvancedLineTypes.Contains(row.LineType)) return "Select a valid line type.";
        if (!AdvancedRateTypes.Contains(row.RateType)) return "Select a valid rate type.";
        if (!AdvancedBaseTypes.Contains(row.BaseType) && !(row.LineType == "Commission" && row.RateType == "Percent" && IsSimpleServiceChargeBase(row.BaseType))) return "Select a valid base type.";
        if (row.BaseType == SalaryComponentBase && (string.IsNullOrWhiteSpace(row.MatchValue) || row.RateValue > 100 || decimal.Round(row.RateValue, 4) != row.RateValue)) return "Select a salary component and enter a percentage between 0 and 100 with up to four decimal places.";
        if (row.BaseType == MonthlyCtcBase && (row.RateValue > 100 || decimal.Round(row.RateValue, 4) != row.RateValue)) return "Enter a service charge between 0 and 100 with up to four decimal places.";
        if (row.LineType is not ("Base Amount" or "Fixed Charge" or "Commission") && string.IsNullOrWhiteSpace(row.MatchValue)) return "Match value is required.";
        if (row.LineType == ClientBillingCostRuleLine.DeductionByReason &&
            (row.BaseType != "Processed Amount" || row.RateType != "Actual" || row.MatchValue.Trim().Length > 80))
            return "Use a valid adjustment reason with Processed Amount and Actual for a billing deduction.";
        if (row.RateValue < 0) return "Rate value cannot be negative.";
        return "";
    }

    static async Task EnsureTablesAsync(MySqlConnection db)
    {
        await db.ExecuteAsync(@"
CREATE TABLE IF NOT EXISTS client_billing_settings (
    Id TINYINT PRIMARY KEY,
    IsEnabled BOOLEAN NOT NULL DEFAULT FALSE,
    AdvancedCostingEnabled BOOLEAN NOT NULL DEFAULT FALSE,
    UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS client_billing_configurations (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    ClientId INT NOT NULL,
    WorkLocationId INT NULL,
    RateCardType VARCHAR(80) NOT NULL,
    RateType VARCHAR(30) NOT NULL,
    Value DECIMAL(18,4) NOT NULL DEFAULT 0,
    TaxInclusive BOOLEAN NOT NULL DEFAULT FALSE,
    GstRatePercent DECIMAL(8,4) NOT NULL DEFAULT 18,
    EffectiveFrom DATE NOT NULL,
    EffectiveTo DATE NULL,
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX IX_ClientBilling_Client (ClientId, IsActive, EffectiveFrom),
    INDEX IX_ClientBilling_Location (WorkLocationId, IsActive, EffectiveFrom),
    INDEX IX_ClientBilling_Type (RateCardType, RateType)
);
CREATE TABLE IF NOT EXISTS client_billing_cost_rule_headers (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    ClientId INT NOT NULL,
    WorkLocationId INT NULL,
    RuleName VARCHAR(180) NOT NULL,
    EffectiveFrom DATE NOT NULL,
    EffectiveTo DATE NULL,
    GstRatePercent DECIMAL(8,4) NOT NULL DEFAULT 18,
    InvoiceItemsJson TEXT NULL,
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX IX_CostRuleHeader_Client (ClientId, WorkLocationId, IsActive, EffectiveFrom)
);
CREATE TABLE IF NOT EXISTS client_billing_cost_rule_lines (
    Id BIGINT PRIMARY KEY AUTO_INCREMENT,
    HeaderId BIGINT NOT NULL,
    LineType VARCHAR(60) NOT NULL,
    MatchValue VARCHAR(120) NOT NULL DEFAULT '',
    BillingTreatment VARCHAR(60) NOT NULL DEFAULT 'Bill Actual',
    BaseType VARCHAR(60) NOT NULL DEFAULT 'Processed Amount',
    RateType VARCHAR(30) NOT NULL DEFAULT 'Actual',
    RateValue DECIMAL(18,4) NOT NULL DEFAULT 0,
    TaxApplicable BOOLEAN NOT NULL DEFAULT TRUE,
    CommissionApplicable BOOLEAN NOT NULL DEFAULT TRUE,
    DisplayGroup VARCHAR(80) NOT NULL DEFAULT '',
    SortOrder INT NOT NULL DEFAULT 100,
    IsActive BOOLEAN NOT NULL DEFAULT TRUE,
    INDEX IX_CostRuleLine_Header (HeaderId, IsActive, SortOrder),
    INDEX IX_CostRuleLine_Match (LineType, MatchValue)
);");
        await EnsureColumnAsync(db, "client_billing_configurations", "GstRatePercent", "DECIMAL(8,4) NOT NULL DEFAULT 18 AFTER TaxInclusive");
        await EnsureColumnAsync(db, "client_billing_settings", "AdvancedCostingEnabled", "BOOLEAN NOT NULL DEFAULT FALSE AFTER IsEnabled");
        await EnsureColumnAsync(db, "client_billing_cost_rule_headers", "InvoiceItemsJson", "TEXT NULL AFTER GstRatePercent");
    }

    static async Task EnsureColumnAsync(MySqlConnection db, string tableName, string columnName, string definition)
    {
        var exists = await db.ExecuteScalarAsync<int>(@"SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = @TableName AND COLUMN_NAME = @ColumnName", new { TableName = tableName, ColumnName = columnName });
        if (exists != 0) return;
        try { await db.ExecuteAsync($"ALTER TABLE `{tableName}` ADD COLUMN `{columnName}` {definition}"); }
        catch (MySqlException ex) when (ex.Number == 1060) { /* Another instance added this column during startup. */ }
    }

    static void SetImportJob(Guid jobId, Func<ClientImportJobStatus, ClientImportJobStatus> update) =>
        ImportJobs.AddOrUpdate(jobId, _ => update(new ClientImportJobStatus(jobId, "Processing", 0, 0, 0, 0, [])), (_, current) => update(current));

    static string NormalizeOption(string value, string[] options) =>
        options.FirstOrDefault(option => option.Equals(value.Trim(), StringComparison.OrdinalIgnoreCase)) ?? value.Trim();

    static bool IsImportFlag(string value) =>
        string.IsNullOrWhiteSpace(value) ||
        new[] { "true", "yes", "active", "1" }.Contains(value.Trim(), StringComparer.OrdinalIgnoreCase) ||
        new[] { "false", "no", "inactive", "0" }.Contains(value.Trim(), StringComparer.OrdinalIgnoreCase);

    static bool ParseImportFlag(string value, bool defaultValue) =>
        string.IsNullOrWhiteSpace(value) ? defaultValue :
        new[] { "true", "yes", "active", "1" }.Contains(value.Trim(), StringComparer.OrdinalIgnoreCase) ? true :
        new[] { "false", "no", "inactive", "0" }.Contains(value.Trim(), StringComparer.OrdinalIgnoreCase) ? false : defaultValue;

    static bool ParseTaxBasis(string value, out bool ok)
    {
        var clean = value.Trim();
        ok = true;
        if (string.IsNullOrWhiteSpace(clean) || new[] { "excluding", "exclusive", "exclude", "false", "no", "0" }.Contains(clean, StringComparer.OrdinalIgnoreCase)) return false;
        if (new[] { "inclusive", "including", "include", "true", "yes", "1" }.Contains(clean, StringComparer.OrdinalIgnoreCase)) return true;
        ok = false;
        return false;
    }

    static decimal ParseDecimal(string value, out bool ok)
    {
        ok = decimal.TryParse(value, NumberStyles.Any, CultureInfo.InvariantCulture, out var result);
        if (!ok) ok = decimal.TryParse(value, NumberStyles.Any, CultureInfo.CurrentCulture, out result);
        return result;
    }

    static DateTime ParseImportDate(string value, out bool ok)
    {
        ok = TryParseImportDate(value, out var date);
        return date;
    }

    static DateTime? ParseOptionalImportDate(string value, out bool ok)
    {
        if (string.IsNullOrWhiteSpace(value)) { ok = true; return null; }
        ok = TryParseImportDate(value, out var date);
        return ok ? date : null;
    }

    static bool TryParseImportDate(string value, out DateTime date)
    {
        if (double.TryParse(value, NumberStyles.Any, CultureInfo.InvariantCulture, out var serial) && serial > 0)
        {
            date = DateTime.FromOADate(serial).Date;
            return true;
        }
        return DateTime.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.None, out date) || DateTime.TryParse(value, CultureInfo.CurrentCulture, DateTimeStyles.None, out date);
    }

    static string Norm(string value) => value.Replace(" ", "").Replace("_", "").Replace("-", "").Replace("%", "").ToLowerInvariant();

    static async Task<List<List<string>>> ParseImportFileAsync(IFormFile file)
    {
        using var ms = new MemoryStream();
        await file.CopyToAsync(ms);
        var bytes = ms.ToArray();
        return file.FileName.EndsWith(".xlsx", StringComparison.OrdinalIgnoreCase) ? ParseXlsx(bytes) : ParseCsv(Encoding.UTF8.GetString(bytes));
    }

    static List<List<string>> ParseCsv(string text)
    {
        var rows = new List<List<string>>();
        var row = new List<string>();
        var cell = new StringBuilder();
        var quoted = false;
        for (var i = 0; i < text.Length; i++)
        {
            var ch = text[i];
            if (quoted && ch == '"' && i + 1 < text.Length && text[i + 1] == '"') { cell.Append('"'); i++; }
            else if (ch == '"') quoted = !quoted;
            else if (!quoted && ch == ',') { row.Add(cell.ToString()); cell.Clear(); }
            else if (!quoted && (ch == '\n' || ch == '\r'))
            {
                if (ch == '\r' && i + 1 < text.Length && text[i + 1] == '\n') i++;
                row.Add(cell.ToString()); cell.Clear(); rows.Add(row); row = [];
            }
            else cell.Append(ch);
        }
        row.Add(cell.ToString());
        if (row.Any(value => value.Length > 0)) rows.Add(row);
        return rows;
    }

    static List<List<string>> ParseXlsx(byte[] bytes)
    {
        using var zip = new ZipArchive(new MemoryStream(bytes), ZipArchiveMode.Read);
        var shared = ReadSharedStrings(zip);
        var sheet = zip.GetEntry("xl/worksheets/sheet1.xml") ?? throw new InvalidDataException("Import sheet not found.");
        using var stream = sheet.Open();
        var doc = XDocument.Load(stream);
        XNamespace ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        var rows = new List<List<string>>();
        foreach (var row in doc.Descendants(ns + "row"))
        {
            var values = new List<string>();
            foreach (var cell in row.Elements(ns + "c"))
            {
                var index = CellIndex((string?)cell.Attribute("r") ?? "A1");
                while (values.Count < index) values.Add("");
                var type = (string?)cell.Attribute("t") ?? "";
                var raw = type == "inlineStr" ? cell.Descendants(ns + "t").FirstOrDefault()?.Value ?? "" : cell.Element(ns + "v")?.Value ?? "";
                values.Add(type == "s" && int.TryParse(raw, out var sharedIndex) && sharedIndex >= 0 && sharedIndex < shared.Count ? shared[sharedIndex] : raw);
            }
            rows.Add(values);
        }
        return rows;
    }

    static List<string> ReadSharedStrings(ZipArchive zip)
    {
        var entry = zip.GetEntry("xl/sharedStrings.xml");
        if (entry is null) return [];
        using var stream = entry.Open();
        var doc = XDocument.Load(stream);
        XNamespace ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        return doc.Descendants(ns + "si").Select(item => string.Concat(item.Descendants(ns + "t").Select(text => text.Value))).ToList();
    }

    static int CellIndex(string reference)
    {
        var n = 0;
        foreach (var ch in reference.TakeWhile(char.IsLetter)) n = n * 26 + char.ToUpperInvariant(ch) - 'A' + 1;
        return Math.Max(0, n - 1);
    }

    static byte[] BuildXlsx(params (string Name, IEnumerable<string[]> Rows)[] sheets) =>
        PackWorkbook(sheets.Select(sheet => (sheet.Name, Xml: SheetXml(sheet.Rows))).ToArray());

    internal static byte[] PackWorkbook((string Name, string Xml)[] sheets, string? styles = null)
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, true))
        {
            var sheetOverrides = string.Concat(sheets.Select((_, index) => $"""<Override PartName="/xl/worksheets/sheet{index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"""));
            var sheetRelationships = string.Concat(sheets.Select((_, index) => $"""<Relationship Id="rId{index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{index + 1}.xml"/>"""));
            Add(zip, "[Content_Types].xml", $"""<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>{sheetOverrides}</Types>""");
            Add(zip, "_rels/.rels", """<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>""");
            Add(zip, "xl/_rels/workbook.xml.rels", $"""<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{sheetRelationships}<Relationship Id="rId{sheets.Length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>""");
            Add(zip, "xl/styles.xml", styles ?? """<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf/></cellXfs></styleSheet>""");
            Add(zip, "xl/workbook.xml", WorkbookXml(sheets.Select((sheet, index) => (sheet.Name, index + 1))));
            foreach (var (sheet, index) in sheets.Select((sheet, index) => (sheet, index + 1)))
                Add(zip, $"xl/worksheets/sheet{index}.xml", sheet.Xml);
        }
        return ms.ToArray();
    }

    static void Add(ZipArchive zip, string path, string text)
    {
        var entry = zip.CreateEntry(path);
        using var writer = new StreamWriter(entry.Open(), Encoding.UTF8);
        writer.Write(text);
    }

    static string WorkbookXml(IEnumerable<(string Name, int Index)> sheets) =>
        new XDocument(new XElement(XName.Get("workbook", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"),
            new XAttribute(XNamespace.Xmlns + "r", "http://schemas.openxmlformats.org/officeDocument/2006/relationships"),
            new XElement(XName.Get("sheets", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"),
                sheets.Select(sheet => new XElement(XName.Get("sheet", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"),
                    new XAttribute("name", sheet.Name),
                    new XAttribute("sheetId", sheet.Index),
                    new XAttribute(XName.Get("id", "http://schemas.openxmlformats.org/officeDocument/2006/relationships"), $"rId{sheet.Index}")))))).ToString(SaveOptions.DisableFormatting);

    static string SheetXml(IEnumerable<string[]> rows) =>
        new XDocument(new XElement(XName.Get("worksheet", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"),
            new XElement(XName.Get("sheetData", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"),
                rows.Select((row, rowIndex) => new XElement(XName.Get("row", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"),
                    new XAttribute("r", rowIndex + 1),
                    row.Select((cell, colIndex) => new XElement(XName.Get("c", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"),
                        new XAttribute("r", $"{Col(colIndex + 1)}{rowIndex + 1}"),
                        new XAttribute("t", "inlineStr"),
                        new XElement(XName.Get("is", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"),
                            new XElement(XName.Get("t", "http://schemas.openxmlformats.org/spreadsheetml/2006/main"), cell ?? ""))))))))).ToString(SaveOptions.DisableFormatting);

    internal static string Col(int n)
    {
        var value = "";
        while (n > 0)
        {
            n--;
            value = (char)('A' + n % 26) + value;
            n /= 26;
        }
        return value;
    }
}
