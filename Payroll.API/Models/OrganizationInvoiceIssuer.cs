using System.Text.Json.Serialization;

namespace Payroll.API.Models;

public class OrganizationInvoicePaymentDetails
{
    public string BankName { get; set; } = "";
    public string AccountNumber { get; set; } = "";
    public string IfscCode { get; set; } = "";
    public string BankBranchAddress { get; set; } = "";
    public string BillingEmail { get; set; } = "";
    public string SecondaryBillingEmail { get; set; } = "";
    public long Revision { get; set; }
}

public sealed class OrganizationInvoiceIssuer : OrganizationInvoicePaymentDetails
{
    public string Name { get; set; } = "";
    public string LegalName { get; set; } = "";
    public string RegisteredOfficeAddress { get; set; } = "";
    public string Pan { get; set; } = "";
    public string Gstin { get; set; } = "";
    public string State { get; set; } = "";
    public bool HasSeal { get; set; }
    [JsonIgnore] public byte[]? SealBytes { get; set; }
    [JsonIgnore] public string? SealContentType { get; set; }
}

public sealed class OrganizationInvoiceSettingsEdit : OrganizationInvoicePaymentDetails
{
    public byte[]? NewSeal { get; set; }
    public bool RemoveSeal { get; set; }
}
