using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class OrganizationRepository
{
    public async Task<OrganizationInvoiceIssuer?> GetInvoiceIssuerAsync(bool includeSeal = false)
    {
        await using var db = CreateConnection();
        return await GetInvoiceIssuerAsync(db, null, includeSeal);
    }

    public static Task<OrganizationInvoiceIssuer?> GetInvoiceIssuerAsync(MySqlConnection db, MySqlTransaction? tx, bool includeSeal)
        => db.QuerySingleOrDefaultAsync<OrganizationInvoiceIssuer>("""
            SELECT o.Name, o.LegalName, COALESCE(NULLIF(TRIM(o.RegisteredOfficeAddress),''),
                     CONCAT_WS(', ',NULLIF(o.AddressLine1,''),NULLIF(o.AddressLine2,''),NULLIF(o.City,''),NULLIF(o.State,''),NULLIF(o.PostalCode,''))) RegisteredOfficeAddress,
                   o.Pan, o.Gstin, o.State, o.BankName, o.AccountNumber, o.IFSCCode IfscCode,
                   o.BankBranchAddress, o.BillingEmail, o.SecondaryBillingEmail, o.InvoiceDetailsRevision Revision,
                   (o.InvoiceSealBytes IS NOT NULL) HasSeal,
                   IF(@IncludeSeal,o.InvoiceSealBytes,NULL) SealBytes, IF(@IncludeSeal,o.InvoiceSealContentType,NULL) SealContentType
            FROM organizations o
            ORDER BY o.Id LIMIT 1
            """, new { includeSeal }, tx);

    public async Task<OrganizationInvoiceIssuer> SaveInvoiceDetailsAsync(OrganizationInvoiceSettingsEdit details, DocumentSigningImageData? seal)
    {
        await using var db = CreateConnection();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync();
        var id = await db.QueryFirstOrDefaultAsync<int?>("SELECT Id FROM organizations ORDER BY Id LIMIT 1 FOR UPDATE", transaction: tx)
            ?? throw new KeyNotFoundException("Save Organization basic details first.");
        var updated = await db.ExecuteAsync("""
            UPDATE organizations SET BankName=@BankName, AccountNumber=@AccountNumber, IFSCCode=@IfscCode,
                BankBranchAddress=@BankBranchAddress, BillingEmail=@BillingEmail, SecondaryBillingEmail=@SecondaryBillingEmail,
                InvoiceSealBytes=IF(@ChangeSeal,@Image,InvoiceSealBytes),
                InvoiceSealContentType=IF(@ChangeSeal,@ContentType,InvoiceSealContentType),
                InvoiceDetailsRevision=InvoiceDetailsRevision+1
            WHERE Id=@Id AND InvoiceDetailsRevision=@Revision
            """, new { id, details.BankName, details.AccountNumber, details.IfscCode, details.Revision,
                details.BankBranchAddress, details.BillingEmail, details.SecondaryBillingEmail, Image = seal?.Bytes,
                ContentType = seal?.ContentType, ChangeSeal = details.RemoveSeal || seal is not null }, tx);
        if (updated == 0)
            throw new InvalidOperationException("Invoice details have changed. Reload the current settings before saving.");
        var result = await GetInvoiceIssuerAsync(db, tx, false) ?? throw new KeyNotFoundException("Organization was not found.");
        await tx.CommitAsync();
        return result;
    }
}
