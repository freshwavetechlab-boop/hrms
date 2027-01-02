using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class ReportingRepository
{
    static readonly JsonSerializerOptions InvoiceJson = new(JsonSerializerDefaults.Web);
    sealed record InvoiceClient(string Code, string Name, string Address, string? TemplateJson);
    sealed record StoredInvoice(string SnapshotJson, string SnapshotHash);
    sealed record InvoiceSeal(string ContentType, byte[] ImageBytes);
    sealed record IssuedInvoiceLine(long InvoiceId, string LineItemType, string Description, string RateType,
        decimal RateValue, decimal Amount, decimal TaxRatePercent = 0, decimal TaxAmount = 0);

    static Task<InvoiceClient?> ReadInvoiceClient(MySqlConnection db, MySqlTransaction? tx, int clientId) =>
        db.QuerySingleOrDefaultAsync<InvoiceClient>("""
            SELECT c.Code,c.Name,COALESCE(c.Address,'') Address,CAST(c.InvoiceTemplateJson AS CHAR) TemplateJson
            FROM clients c
            WHERE c.Id=@clientId AND c.IsActive=TRUE
            """, new { clientId }, tx);

    static ClientInvoiceTemplate ResolveInvoiceTemplate(InvoiceClient client, int clientId)
    {
        var template = client.TemplateJson == null ? new ClientInvoiceTemplate() :
            JsonSerializer.Deserialize<ClientInvoiceTemplate>(client.TemplateJson, InvoiceJson)
                ?? throw new InvalidOperationException("The stored invoice template could not be read.");
        return template with { ClientId = clientId,
            BillToName = string.IsNullOrWhiteSpace(template.BillToName) ? client.Name : template.BillToName,
            BillToAddress = string.IsNullOrWhiteSpace(template.BillToAddress) ? client.Address : template.BillToAddress };
    }

    internal static ClientInvoiceTemplate TemplateForEditor(ClientInvoiceTemplate template, bool canManageBank) =>
        canManageBank ? template : template with { BankOverride = null };

    internal static ClientInvoiceBank? ResolveBankEdit(ClientInvoiceBank? previous, ClientInvoiceBank? requested,
        bool canManageBank, bool reset)
    {
        // An older or restricted editor can save the rest of the template without clearing its bank.
        if (!reset && requested == null) return previous;
        if (!canManageBank) throw new UnauthorizedAccessException("You cannot change invoice bank details.");
        if (requested == null) return null;
        if (reset) throw new ArgumentException("Choose either the organization bank or a template bank.");
        var bank = new ClientInvoiceBank(requested.BankName?.Trim() ?? "", requested.AccountNumber?.Trim() ?? "",
            requested.Ifsc?.Trim().ToUpperInvariant() ?? "", requested.BankAddress?.Trim() ?? "");
        if (bank.BankName.Length is 0 or > 200 || bank.AccountNumber.Length is 0 or > 100 || bank.BankAddress.Length > 1000)
            throw new ArgumentException("Check the bank name, account number and branch address.");
        if (!Regex.IsMatch(bank.Ifsc, @"^[A-Z]{4}0[A-Z0-9]{6}$"))
            throw new ArgumentException("Enter a valid 11-character IFSC code.");
        return bank;
    }

    public async Task<ClientInvoiceTemplate> GetInvoiceTemplateAsync(int clientId, int? regionId = null, bool canManageBank = false)
    {
        await using var db = Connection();
        var client = await ReadInvoiceClient(db, null, clientId) ?? throw new KeyNotFoundException("Select an active client.");
        var template = regionId is int id ? await ResolveRegionalTemplate(db, null, client, clientId, id) : ResolveInvoiceTemplate(client, clientId);
        return TemplateForEditor(template, canManageBank);
    }

    public async Task<ClientInvoiceTemplate> SaveInvoiceTemplateAsync(int clientId, ClientInvoiceTemplate template, int? regionId = null,
        bool canManageBank = false, bool resetBankOverride = false)
    {
        if (template.ClientId != 0 && template.ClientId != clientId) throw new ArgumentException("Select the same client for this template.");
        static string Field(string? value, int max)
        {
            value = value?.Trim() ?? "";
            if (value.Length > max) throw new ArgumentException($"An invoice template field exceeds {max} characters.");
            return value;
        }
        var cleaned = template with
        {
            ClientId = clientId, BillToName = Field(template.BillToName, 200), BillToAddress = Field(template.BillToAddress, 2000),
            PlaceOfSupply = Field(template.PlaceOfSupply, 160), Gstin = Field(template.Gstin, 15).ToUpperInvariant(),
            LoaNumber = Field(template.LoaNumber, 180), WorkOrderDate = InvoiceDate(template.WorkOrderDate, "Work order date"),
            ServiceDescription = Field(template.ServiceDescription, 500), Sac = Field(template.Sac, 20),
            TaxMode = Field(template.TaxMode, 16), WageComponentCode = Field(template.WageComponentCode, 100).ToUpperInvariant(),
            WageRateLabel = Field(template.WageRateLabel, 100),
            Layout = CleanLayout(template.Layout),
            RegionName = regionId.HasValue ? Field(template.RegionName, 120) : null,
            RegionLocationIds = regionId is int selectedRegion ? RegionLocations(selectedRegion, template) : null,
            RegionEmail = regionId.HasValue ? Field(template.RegionEmail, 220) : null,
            ChargeLabels = (template.ChargeLabels ?? []).Select(c => c == null ? throw new ArgumentException("Choose a salary component and label for each charge.") :
                new ClientInvoiceChargeLabel(Field(c.ComponentCode, 100).ToUpperInvariant(), Field(c.Label, 140), c.ShowWhenZero)).ToList()
        };
        if (cleaned.ChargeLabels.Count > 100 || cleaned.ChargeLabels.Any(c => c.ComponentCode.Length == 0 || c.Label.Length == 0)
            || cleaned.ChargeLabels.Select(c => c.ComponentCode).Distinct(StringComparer.OrdinalIgnoreCase).Count() != cleaned.ChargeLabels.Count
            || cleaned.ChargeLabels.Select(c => c.Label).Distinct(StringComparer.OrdinalIgnoreCase).Count() != cleaned.ChargeLabels.Count
            || cleaned.ChargeLabels.Any(c => c.ComponentCode == cleaned.WageComponentCode))
            throw new ArgumentException("Use distinct charge components and labels. The wage component already appears in total wages.");
        if (LayoutSources(cleaned.Layout).Contains($"component:{cleaned.WageComponentCode}", StringComparer.OrdinalIgnoreCase))
            throw new ArgumentException("The main wage component is already included in total wages.");
        if (cleaned.TaxMode is not ("" or "IGST" or "CGST_SGST")) throw new ArgumentException("Choose IGST or CGST and SGST.");
        if (cleaned.Gstin.Length > 0 && (cleaned.Gstin.Length != 15 || !cleaned.Gstin.All(char.IsAsciiLetterOrDigit)))
            throw new ArgumentException("Client GSTIN must contain 15 letters and digits.");
        if (!string.IsNullOrEmpty(cleaned.RegionEmail) && ClientEmailAddress(cleaned.RegionEmail).Length == 0)
            throw new ArgumentException("Enter a valid regional billing email.");
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
        var client = await ReadInvoiceClient(db, tx, clientId) ?? throw new KeyNotFoundException("Select an active client.");
        var previous = regionId is int id ? await ResolveRegionalTemplate(db, tx, client, clientId, id) : ResolveInvoiceTemplate(client, clientId);
        if (regionId is int anchor)
        {
            if (string.IsNullOrWhiteSpace(cleaned.RegionName)) throw new ArgumentException("Enter a billing region name.");
            await CheckRegionalMembership(db, tx, client, clientId, anchor, cleaned);
        }
        if (previous.Revision != template.Revision)
            throw new InvalidOperationException("This invoice template changed. Reload the template before saving.");
        // A saved template may still refer to a component that subsequently became inactive.
        var addedCodes = cleaned.ChargeLabels.Select(c => c.ComponentCode)
            .Except(previous.ChargeLabels.Select(c => c.ComponentCode), StringComparer.OrdinalIgnoreCase).ToList();
        var addedSources = LayoutSources(cleaned.Layout).Except(LayoutSources(previous.Layout), StringComparer.OrdinalIgnoreCase).ToList();
        addedCodes.AddRange(addedSources.Where(s => s.StartsWith("component:", StringComparison.Ordinal)).Select(s => s["component:".Length..]));
        if (cleaned.WageComponentCode.Length > 0 && (previous.Revision == 0
            || !string.Equals(cleaned.WageComponentCode, previous.WageComponentCode, StringComparison.OrdinalIgnoreCase)))
            addedCodes.Add(cleaned.WageComponentCode);
        if (addedCodes.Count > 0)
        {
            var configured = await ReadInvoiceDesignerComponentsAsync(db, tx, clientId);
            if (addedCodes.Except(configured.Select(c => c.Code), StringComparer.OrdinalIgnoreCase).Any())
                throw new ArgumentException("Choose components configured in this client's salary templates.");
        }
        var addedReasons = addedSources.Where(s => s.StartsWith("deduction:", StringComparison.Ordinal))
            .Select(s => s["deduction:".Length..]).ToList();
        if (addedReasons.Count > 0 && !addedReasons.All((await ReadInvoiceDeductionReasonsAsync(db, tx, clientId)).Contains))
            throw new ArgumentException("Choose deduction reasons configured in this client's billing rules.");
        cleaned = cleaned with { Revision = template.Revision + 1,
            BankOverride = ResolveBankEdit(previous.BankOverride, template.BankOverride, canManageBank, resetBankOverride),
            BillToName = !regionId.HasValue && cleaned.BillToName == client.Name.Trim() ? "" : cleaned.BillToName,
            BillToAddress = !regionId.HasValue && cleaned.BillToAddress == client.Address.Trim() ? "" : cleaned.BillToAddress };
        var json = JsonSerializer.Serialize(cleaned, InvoiceJson);
        if (regionId.HasValue)
        {
            var regions = ReadRegionTemplates(client);
            regions[regionId.Value] = cleaned;
            await db.ExecuteAsync("UPDATE clients SET InvoiceTemplateJson=JSON_SET(COALESCE(InvoiceTemplateJson,JSON_OBJECT()),'$.regionTemplates',CAST(@regionsJson AS JSON)) WHERE Id=@clientId",
                new { clientId, regionsJson = JsonSerializer.Serialize(regions, InvoiceJson) }, tx);
        }
        else await db.ExecuteAsync("UPDATE clients SET InvoiceTemplateJson=JSON_SET(CAST(@json AS JSON),'$.billingContacts',COALESCE(JSON_EXTRACT(InvoiceTemplateJson,'$.billingContacts'),JSON_OBJECT('revision',0,'contacts',JSON_ARRAY())),'$.regionTemplates',COALESCE(JSON_EXTRACT(InvoiceTemplateJson,'$.regionTemplates'),JSON_OBJECT())) WHERE Id=@clientId",
            new { clientId, json }, tx);
        await tx.CommitAsync();
        return TemplateForEditor(regionId.HasValue ? cleaned : ResolveInvoiceTemplate(client with { TemplateJson = json }, clientId), canManageBank);

        static ClientInvoiceLayout? CleanLayout(ClientInvoiceLayout? layout)
        {
            if (layout == null) return null;
            static List<string> Sources(List<string>? values) => (values ?? []).Select(value =>
            {
                var key = Field(value, 200).Split(':', 2);
                if (key.Length != 2 || key[1].Trim().Length == 0) throw new ArgumentException("Choose a billed source for each line.");
                return key[0].ToLowerInvariant() switch
                {
                    "component" => $"component:{key[1].Trim().ToUpperInvariant()}",
                    "deduction" => $"deduction:{BillingReasonKey(key[1])}",
                    _ => throw new ArgumentException("Choose a salary component or deduction reason.")
                };
            }).ToList();
            var output = layout with
            {
                Name = Field(layout.Name, 100), WageLabel = Field(layout.WageLabel, 100), WageSources = Sources(layout.WageSources),
                Lines = (layout.Lines ?? []).Select(line => line == null ? throw new ArgumentException("Complete each invoice line.") :
                    new ClientInvoiceLayoutLine(Field(line.Label, 140), Sources(line.Sources), line.ShowWhenZero)).ToList(),
                BaseTotalLabel = Field(layout.BaseTotalLabel, 100), TaxableTotalLabel = Field(layout.TaxableTotalLabel, 100),
                InvoiceTotalLabel = Field(layout.InvoiceTotalLabel, 100), FooterNote = Field(layout.FooterNote, 1000)
            };
            if (output.Name.Length == 0) throw new ArgumentException("Enter a name for the custom invoice template.");
            if (output.Lines.Count > 100 || output.Lines.Any(l => l.Label.Length == 0 || l.Sources.Count == 0)
                || output.Lines.Select(l => l.Label).Distinct(StringComparer.OrdinalIgnoreCase).Count() != output.Lines.Count)
                throw new ArgumentException("Enter a distinct label and billed sources for each custom line.");
            var sources = LayoutSources(output).ToList();
            if (sources.Count > 200 || sources.Distinct(StringComparer.OrdinalIgnoreCase).Count() != sources.Count)
                throw new ArgumentException("Each billed source can appear in only one custom line or in total wages.");
            return output;
        }
    }

    private static IEnumerable<string> LayoutSources(ClientInvoiceLayout? layout) => layout == null ? [] :
        layout.WageSources.Concat(layout.Lines.SelectMany(l => l.Sources));

    static string InvoiceMonth(string? value) => DateOnly.TryParseExact(value + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture,
        DateTimeStyles.None, out var date) ? date.ToString("yyyy-MM", CultureInfo.InvariantCulture) : throw new ArgumentException("Select a payroll month.");
    static string? InvoiceDate(string? value, string label) => string.IsNullOrWhiteSpace(value) ? null :
        DateOnly.TryParseExact(value, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
            ? date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : throw new ArgumentException($"{label} must be a valid date.");

    internal static void ValidateInvoiceIssueDate(string payrollMonth, string? invoiceDate)
    {
        if (invoiceDate is null || string.CompareOrdinal(invoiceDate, payrollMonth + "-01") < 0)
            throw new ArgumentException("Enter an invoice date on or after the start of the selected payroll month.");
    }

    static async Task<ClientInvoiceResult> ReadIssuedInvoice(MySqlConnection db, MySqlTransaction? tx, int clientId, string month, bool includeEmbeddedSeal = false, int? regionId = null)
    {
        var row = await db.QuerySingleOrDefaultAsync<StoredInvoice>("""
            SELECT SnapshotJson,SnapshotHash FROM client_billing_invoices
            WHERE ClientId=@clientId AND PayrollMonth=@month AND WorkLocationId <=> @regionId AND SnapshotJson IS NOT NULL
            """, new { clientId, month, regionId }, tx);
        if (row == null)
        {
            var previousNumber = await db.QueryFirstOrDefaultAsync<string>("""
                SELECT InvoiceNo FROM client_billing_invoices
                WHERE ClientId=@clientId AND PayrollMonth IS NULL AND WorkLocationId <=> @regionId AND PayRunId IS NULL
                  AND PeriodFrom=CAST(CONCAT(@month,'-01') AS DATE) AND PeriodTo=LAST_DAY(CONCAT(@month,'-01'))
                  AND Status IN ('Issued','Sent','Approved','Posted','Partially paid','Paid')
                ORDER BY Id LIMIT 1
                """, new { clientId, month, regionId }, tx);
            if (previousNumber != null)
                throw new InvalidOperationException($"Invoice {previousNumber} already covers this client and month in the earlier billing system.");
            return new(false, null, [], "");
        }
        var snapshot = JsonSerializer.Deserialize<ClientInvoiceDocument>(row.SnapshotJson, InvoiceJson)
            ?? throw new InvalidOperationException("The issued invoice could not be read.");
        // A previously issued document may carry its original seal inside the saved snapshot.
        return new(true, includeEmbeddedSeal ? snapshot : snapshot with { SealDataUrl = null }, [], row.SnapshotHash);
    }

    public async Task<ClientInvoiceResult> GetIssuedInvoiceAsync(int clientId, string month, int? regionId = null)
    {
        await using var db = Connection();
        return await ReadIssuedInvoice(db, null, clientId, InvoiceMonth(month), regionId: regionId);
    }

    static async Task SaveInvoiceSeal(MySqlConnection db, MySqlTransaction tx, int clientId, string month, int userId, string contentType, byte[] bytes, int? regionId)
    {
        var updated = await db.ExecuteAsync("""
            UPDATE client_billing_invoices
            SET InvoiceSealContentType=@contentType, InvoiceSealBytes=@bytes,
                InvoiceSealAppliedByUserId=@userId, InvoiceSealAppliedAtUtc=UTC_TIMESTAMP(6)
            WHERE ClientId=@clientId AND PayrollMonth=@month AND WorkLocationId <=> @regionId AND SnapshotJson IS NOT NULL AND InvoiceSealBytes IS NULL
            """, new { clientId, month, contentType, bytes, userId, regionId }, tx);
        if (updated != 1) throw new InvalidOperationException("The invoice seal has changed. Reopen the saved invoice.");
    }

    static async Task<ClientInvoiceResult> SealedCopy(MySqlConnection db, MySqlTransaction tx, ClientInvoiceResult saved,
        int userId, bool canApplySeal)
    {
        var document = saved.Invoice ?? throw new InvalidOperationException("Issue the invoice before exporting it.");
        if (document.SealDataUrl is string embedded && (embedded.StartsWith("data:image/png;base64,", StringComparison.Ordinal)
            || embedded.StartsWith("data:image/jpeg;base64,", StringComparison.Ordinal))) return saved;
        var image = await db.QuerySingleOrDefaultAsync<InvoiceSeal>("""
            SELECT InvoiceSealContentType ContentType, InvoiceSealBytes ImageBytes FROM client_billing_invoices
            WHERE ClientId=@ClientId AND PayrollMonth=@Month AND WorkLocationId <=> @RegionId AND InvoiceSealBytes IS NOT NULL
            """, new { document.ClientId, document.Month, document.RegionId }, tx);
        if (image == null)
        {
            if (!canApplySeal) throw new UnauthorizedAccessException("A billing manager can apply the organization seal to this invoice for the first time.");
            var org = await OrganizationRepository.GetInvoiceIssuerAsync(db, tx, true);
            if (org?.SealBytes is not { Length: > 0 } bytes || org.SealContentType is not ("image/png" or "image/jpeg"))
                throw new InvalidOperationException("Upload the authorized signature and seal in Organization, or export with Apply seal off.");
            image = new(org.SealContentType, bytes);
            await SaveInvoiceSeal(db, tx, document.ClientId, document.Month, userId, image.ContentType, image.ImageBytes, document.RegionId);
        }
        return saved with { Invoice = document with { SealDataUrl = $"data:{image.ContentType};base64,{Convert.ToBase64String(image.ImageBytes)}" } };
    }

    public async Task<ClientInvoiceResult> ExportInvoiceCopyAsync(int clientId, int userId, bool canApplySeal, ClientInvoiceCopyRequest request)
    {
        var month = InvoiceMonth(request.Month);
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        if (request.ApplySeal) await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
        var saved = await ReadIssuedInvoice(db, tx, clientId, month, request.ApplySeal, request.RegionId);
        if (!saved.Issued) throw new KeyNotFoundException("Issue the invoice before exporting it.");
        if (request.ApplySeal) saved = await SealedCopy(db, tx, saved, userId, canApplySeal);
        await tx.CommitAsync();
        return saved;
    }

    public async Task<ClientInvoiceResult> PrepareInvoiceAsync(int clientId, int userId, ClientInvoiceRequest request, bool issue)
    {
        var month = InvoiceMonth(request.Month);
        var number = request.InvoiceNumber?.Trim() ?? "";
        if (number.Length > 80 || number.Any(char.IsControl)) throw new ArgumentException("Use an invoice number of up to 80 printable characters.");
        var date = InvoiceDate(request.InvoiceDate, "Invoice date");
        await using var db = Connection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead);
        if (issue)
        {
            // Serialize issuance for a client, including two first requests for the same month.
            await db.ExecuteScalarAsync<int?>("SELECT Id FROM clients WHERE Id=@clientId FOR UPDATE", new { clientId }, tx);
        }
        var saved = await ReadIssuedInvoice(db, tx, clientId, month, issue && request.ApplySeal, request.RegionId);
        var periodStart = DateOnly.ParseExact(month + "-01", "yyyy-MM-dd", CultureInfo.InvariantCulture);
        var monthLabel = periodStart.ToString("MMMM yyyy", CultureInfo.InvariantCulture);
        if (!issue || !saved.Issued) ValidateInvoiceIssueDate(month, date);
        if (saved.Issued)
        {
            if (issue && (!string.Equals(request.PreviewKey, saved.PreviewKey, StringComparison.Ordinal)
                || saved.Invoice?.InvoiceNumber != number || saved.Invoice.InvoiceDate != date))
                throw new InvalidOperationException("An invoice has already been issued for this client and month. Reopen the saved invoice.");
            if (issue && request.ApplySeal)
            {
                saved = await SealedCopy(db, tx, saved, userId, true);
                await tx.CommitAsync();
            }
            return saved;
        }
        var client = await ReadInvoiceClient(db, tx, clientId) ?? throw new KeyNotFoundException("Select an active client.");
        var regions = ReadRegionTemplates(client);
        if (request.RegionId.HasValue && !regions.ContainsKey(request.RegionId.Value))
            throw new InvalidOperationException("Save the regional invoice template before preparing an invoice for this region.");
        if (!request.RegionId.HasValue && regions.Count > 0)
            throw new InvalidOperationException("Select a billing region. All regions are available in the consolidated report.");
        var template = request.RegionId is int region ? regions[region] : ResolveInvoiceTemplate(client, clientId);
        await CheckInvoiceCoverage(db, tx, clientId, month, request.RegionId, template);
        var org = await OrganizationRepository.GetInvoiceIssuerAsync(db, tx, request.ApplySeal);
        var issuer = BuildInvoiceIssuer(org, template.Layout?.ShowPaymentDetails != false, template.BankOverride);
        var ledger = new InvoiceLedger(template.WageComponentCode, template.ChargeLabels, template.Layout?.ShowEmployeeBreakdown != false);
        await ReadClientBillingAsync(db, tx, new ReportFilter { ClientId = clientId, Month = month, BillingRegionId = request.RegionId }, true, ledger);
        if (ledger.PayRunIds.Count == 0)
            throw new InvalidOperationException($"There are no approved payroll rows for {client.Name} in {monthLabel}. Approve payroll with included employees for this month, or select a month with approved payroll.");
        var missing = ledger.Missing;
        if (ledger.GrandTotal < 0) missing.Add("Review billing deductions. The invoice total cannot be negative.");
        void Need(string? value, string instruction) { if (string.IsNullOrWhiteSpace(value)) missing.Add(instruction); }
        Need(number, "Enter the invoice number.");
        Need(issuer.Name, "Organization: enter the company name.");
        Need(issuer.Address, "Organization: enter the registered office address.");
        Need(issuer.State, "Organization: enter the state.");
        Need(issuer.Pan, "Organization: enter the PAN.");
        Need(issuer.Gstin, "Organization: enter the GSTIN.");
        if (template.Layout?.ShowPaymentDetails != false)
        {
            Need(issuer.BankName, "Organization: enter the invoice bank name.");
            Need(issuer.AccountNumber, "Organization: enter the invoice bank account number.");
            Need(issuer.Ifsc, "Organization: enter the invoice bank IFSC.");
        }
        Need(template.BillToName, "Invoice Templates: enter the bill-to name.");
        Need(template.BillToAddress, "Invoice Templates: enter the bill-to address.");
        Need(template.PlaceOfSupply, "Invoice Templates: enter the place of supply.");
        Need(template.ServiceDescription, "Invoice Templates: enter the service description.");
        Need(template.Sac, "Invoice Templates: enter the SAC code.");
        Need(template.TaxMode, "Invoice Templates: select the GST presentation.");
        if (request.RegionId.HasValue) Need(template.Gstin, "Invoice Templates: enter the regional client GSTIN.");
        Need(template.WageComponentCode, "Invoice Templates: select the wage component.");
        string? seal = null;
        if (request.ApplySeal)
        {
            if (org?.SealBytes is { Length: > 0 } bytes && org.SealContentType is "image/png" or "image/jpeg")
                seal = $"data:{org.SealContentType};base64,{Convert.ToBase64String(bytes)}";
            else missing.Add("Organization: upload the authorized invoice signature and seal, or clear Apply seal.");
        }
        var groups = ledger.Groups();
        var taxLines = ledger.Taxes(template.TaxMode);
        var taxes = taxLines.Select(t => new ClientInvoiceAmount(t.Label, t.Amount)).ToList();
        // Freeze the resolved payment instructions once on the issuer for PDF, Excel and email copies.
        var document = new ClientInvoiceDocument(clientId, client.Code, month, number, date, issuer, template with { BankOverride = null }, groups, ledger.Manpower,
            groups.Sum(g => g.Attendance), groups.Sum(g => g.Amount), ledger.Charges(template.RestrictChargeLines), ledger.GrandTotal - taxes.Sum(t => t.Amount),
            taxes, ledger.GrandTotal, seal) { RegionId = request.RegionId };
        if (template.Layout is { } layout)
        {
            var words = layout.ShowAmountInWords ? InvoiceAmountInWords(document.GrandTotal) : null;
            document = document with { LayoutAmounts = ledger.LayoutAmounts(layout, document.WageTotal, document.Subtotal,
                template.RestrictChargeLines, words) };
        }
        // Persist the financial document once. A sealed copy is an independent, explicit export choice.
        var snapshot = JsonSerializer.Serialize(document with { SealDataUrl = null }, InvoiceJson);
        var runIds = JsonSerializer.Serialize(ledger.PayRunIds);
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(runIds + "\n" + snapshot + "\n" + seal)));
        if (!issue || missing.Count > 0) return new(false, document with { SealDataUrl = null }, missing, hash);
        if (!string.Equals(hash, request.PreviewKey, StringComparison.Ordinal))
            throw new InvalidOperationException("Invoice data changed since the preview. Refresh the preview before issuing.");
        try
        {
            var invoiceId = await db.ExecuteScalarAsync<long>("""
                INSERT INTO client_billing_invoices
                    (ClientId, InvoiceNo, WorkLocationId, PayRunId, BillingSource, InvoiceDate, PeriodFrom, PeriodTo, SubTotal, TaxTotal, GrandTotal, Status, Notes,
                     PayrollMonth, SnapshotJson, SnapshotHash, PayRunIdsJson, IssuedByUserId, CreatedAt)
                VALUES (@clientId, @number, @regionId, @payRunId, 'PayrollFinalReport', @date, CAST(CONCAT(@month,'-01') AS DATE), LAST_DAY(CONCAT(@month,'-01')),
                        @subtotal, @taxTotal, @grandTotal, 'Issued', '', @month, @snapshot, @hash, @runIds, @userId, UTC_TIMESTAMP(6));
                SELECT LAST_INSERT_ID();
                """, new { clientId, number, date, month, request.RegionId, subtotal = document.Subtotal, taxTotal = taxes.Sum(t => t.Amount),
                    grandTotal = document.GrandTotal, snapshot, hash, runIds, userId,
                    payRunId = ledger.PayRunIds.Count == 1 ? (int?)ledger.PayRunIds.Single() : null }, tx);
            var lines = new List<IssuedInvoiceLine>();
            foreach (var group in document.Groups)
                lines.Add(new(invoiceId, "Wages", group.Designation, "Monthly", group.Rate ?? 0, group.Amount));
            // Keep the accounting detail even when the template groups some lines on the printed copy.
            foreach (var charge in ledger.Charges())
                lines.Add(new(invoiceId, "Charge", charge.Label, "Actual", 0, charge.Amount));
            foreach (var tax in taxLines)
                lines.Add(new(invoiceId, "Tax", tax.Label, "Percent", tax.Rate, 0, tax.Rate, tax.Amount));
            await db.ExecuteAsync("""
                INSERT INTO client_billing_invoice_lines
                    (InvoiceId, LineItemType, Description, BaseAmount, RateType, RateValue, Amount, TaxRatePercent, TaxAmount, TotalAmount)
                VALUES (@InvoiceId, @LineItemType, @Description, @Amount, @RateType, @RateValue, @Amount, @TaxRatePercent,
                        @TaxAmount, @Amount+@TaxAmount)
                """, lines, tx);
            if (seal != null)
                await SaveInvoiceSeal(db, tx, clientId, month, userId, org!.SealContentType!, org.SealBytes!, request.RegionId);
        }
        catch (MySqlException ex) when (ex.Number == 1062)
        {
            throw new InvalidOperationException("This invoice number is already in use. Choose a unique number and preview again.");
        }
        await tx.CommitAsync();
        return new(true, document, [], hash);
    }

    private static string InvoiceAmountInWords(decimal amount)
    {
        var absolute = Math.Abs(amount);
        var words = absolute <= 999999999999m ? BrandedOfferPdfService.AmountInWords(absolute) : absolute.ToString("N2", CultureInfo.GetCultureInfo("en-IN")) + " only";
        return (amount < 0 ? "Minus rupees " : "Rupees ") + words;
    }
}
