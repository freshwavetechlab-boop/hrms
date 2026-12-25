using System.Text.Json.Serialization;

namespace Payroll.API.Models;

public sealed record ClientInvoiceTemplate
{
    public int ClientId { get; init; }
    public long Revision { get; init; }
    public string BillToName { get; init; } = "";
    public string BillToAddress { get; init; } = "";
    public string PlaceOfSupply { get; init; } = "";
    public string Gstin { get; init; } = "";
    public string LoaNumber { get; init; } = "";
    public string? WorkOrderDate { get; init; }
    public string ServiceDescription { get; init; } = "";
    public string Sac { get; init; } = "";
    public string TaxMode { get; init; } = "";
    public string WageComponentCode { get; init; } = "BASIC";
    public string WageRateLabel { get; init; } = "";
    public bool RestrictChargeLines { get; init; }
    public List<ClientInvoiceChargeLabel> ChargeLabels { get; init; } = [];
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ClientInvoiceLayout? Layout { get; init; }
}

public sealed record ClientInvoiceChargeLabel(string ComponentCode, string Label, bool ShowWhenZero);
public sealed record ClientInvoiceLayout(string Name, bool ShowEmployeeBreakdown, string WageLabel, List<string> WageSources,
    List<ClientInvoiceLayoutLine> Lines, string BaseTotalLabel, string TaxableTotalLabel, string InvoiceTotalLabel,
    bool ShowAmountInWords, bool ShowPaymentDetails, string FooterNote);
public sealed record ClientInvoiceLayoutLine(string Label, List<string> Sources, bool ShowWhenZero);
public sealed record ClientInvoiceLayoutAmounts(decimal Wages, List<ClientInvoiceAmount> Charges, decimal BaseTotal,
    List<ClientInvoiceAmount> ServiceCharges, string? AmountInWords);
public sealed record ClientInvoiceRequest(string Month, string? InvoiceNumber, string? InvoiceDate, bool ApplySeal = false, string? PreviewKey = null);
public sealed record ClientInvoiceCopyRequest(string Month, bool ApplySeal = false);
public sealed record ClientInvoiceEmailRequest(string Month, string RecipientEmail, bool ApplySeal = false,
    List<string>? Cc = null, string? FromEmail = null);
public sealed record ClientInvoiceEmailReceipt(long QueueId, string Status, string RecipientEmail, bool ApplySeal,
    IReadOnlyList<string>? Cc = null);
public sealed record ClientInvoiceEmailOptions(string RecipientEmail, string FromEmail, string FromName, bool Ready,
    string Reason, ClientInvoiceEmailReceipt? Delivery, IReadOnlyList<string> SuggestedCc);
public sealed record ClientInvoiceIssuer(string Name, string Address, string Pan, string Gstin, string State, string StateCode,
    string BankName, string AccountNumber, string Ifsc, string BankAddress, string Email1, string Email2);
public sealed record ClientInvoiceGroup(string Designation, decimal? Rate, int Manpower, decimal Attendance, decimal Amount);
public sealed record ClientInvoiceAmount(string Label, decimal Amount);
public sealed record ClientInvoiceDocument(int ClientId, string ClientCode, string Month, string InvoiceNumber, string? InvoiceDate,
    ClientInvoiceIssuer Issuer, ClientInvoiceTemplate Template, List<ClientInvoiceGroup> Groups, int Manpower,
    decimal Attendance, decimal WageTotal, List<ClientInvoiceAmount> Charges, decimal Subtotal,
    List<ClientInvoiceAmount> Taxes, decimal GrandTotal, string? SealDataUrl)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public ClientInvoiceLayoutAmounts? LayoutAmounts { get; init; }
}
public sealed record ClientInvoiceResult(bool Issued, ClientInvoiceDocument? Invoice, IEnumerable<string> Missing, string PreviewKey);
