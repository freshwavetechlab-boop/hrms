using System.Text.Json;
using Payroll.API.Models;
using static Payroll.API.Repositories.ReportingRepository;

namespace Payroll.API.Tests.Repositories;

public class ClientInvoiceBankTests
{
    private static readonly ClientInvoiceBank Bank = new(" Local Bank ", " 001234 ", " test0000001 ", " South ");
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    [Fact]
    public void Region_override_preserves_issuer_and_does_not_change_the_default_or_an_issued_copy()
    {
        var org = new OrganizationInvoiceIssuer
        {
            LegalName = "Provider", BankName = "Default", AccountNumber = "999",
            IfscCode = "ORGA0000001", BankBranchAddress = "HQ", BillingEmail = "invoice@example.org"
        };
        var original = JsonSerializer.Deserialize<ClientInvoiceTemplate>("""{"clientId":9,"revision":1}""", Json)!;
        Assert.DoesNotContain("bankOverride", JsonSerializer.Serialize(original, Json));
        var regional = original with { RegionName = "South", BankOverride = ResolveBankEdit(null, Bank, true, false) };
        var saved = JsonSerializer.Deserialize<ClientInvoiceTemplate>(JsonSerializer.Serialize(regional, Json), Json)!;
        Assert.Equal(new ClientInvoiceBank("Local Bank", "001234", "TEST0000001", "South"), saved.BankOverride);
        var issuer = BuildInvoiceIssuer(org, true, saved.BankOverride);
        var snapshot = JsonSerializer.Serialize(issuer, Json);
        Assert.Equal("Local Bank", issuer.BankName);
        Assert.Equal("001234", issuer.AccountNumber);
        Assert.Equal("South", issuer.BankAddress);
        Assert.Equal(org.LegalName, issuer.Name);
        Assert.Equal(org.BillingEmail, issuer.Email1);
        Assert.Equal("Default", BuildInvoiceIssuer(org, true, original.BankOverride).BankName);
        var reset = ResolveBankEdit(saved.BankOverride, null, true, true);
        org.AccountNumber = "222";
        Assert.Equal("222", BuildInvoiceIssuer(org, true, reset).AccountNumber);
        Assert.Equal("001234", JsonSerializer.Deserialize<ClientInvoiceIssuer>(snapshot, Json)!.AccountNumber);
    }

    [Fact]
    public void Older_and_restricted_editors_preserve_existing_bank_without_disclosing_or_replacing_it()
    {
        var template = new ClientInvoiceTemplate { BankOverride = Bank };
        Assert.Null(TemplateForEditor(template, false).BankOverride);
        Assert.Equal(Bank, TemplateForEditor(template, true).BankOverride);
        Assert.Equal(Bank, ResolveBankEdit(Bank, null, false, false));
        Assert.Equal(Bank, ResolveBankEdit(Bank, null, true, false));
        Assert.Throws<UnauthorizedAccessException>(() => ResolveBankEdit(null, Bank, false, false));
        Assert.Throws<UnauthorizedAccessException>(() => ResolveBankEdit(Bank, null, false, true));
        var hidden = BuildInvoiceIssuer(new OrganizationInvoiceIssuer { BankName = "Default" }, false, Bank);
        Assert.Equal("", hidden.BankName + hidden.AccountNumber + hidden.BankAddress + hidden.Ifsc);
    }

    [Fact]
    public void Rejects_invalid_bank_edits_and_never_mixes_two_banks()
    {
        Assert.Throws<ArgumentException>(() => ResolveBankEdit(null, Bank with { Ifsc = "ABC123" }, true, false));
        Assert.Throws<ArgumentException>(() => ResolveBankEdit(null, Bank with { BankName = " " }, true, false));
        Assert.Throws<ArgumentException>(() => ResolveBankEdit(null, Bank with { AccountNumber = "" }, true, false));
        Assert.Throws<ArgumentException>(() => ResolveBankEdit(null, Bank, true, true));
        var bank = ResolveBankEdit(null, Bank with { BankAddress = "" }, true, false);
        Assert.Empty(BuildInvoiceIssuer(new OrganizationInvoiceIssuer { BankBranchAddress = "HQ" }, true, bank).BankAddress);
    }
}
