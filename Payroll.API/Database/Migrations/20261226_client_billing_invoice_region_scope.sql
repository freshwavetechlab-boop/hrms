-- WorkLocationId already distinguishes regional invoices. Normalize NULL for the client-wide invoice key.
SET @invoice_region_ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns
    WHERE table_schema=DATABASE() AND table_name='client_billing_invoices' AND column_name='BillingLocationScope'),
    'SELECT 1',
    'ALTER TABLE client_billing_invoices ADD COLUMN BillingLocationScope INT GENERATED ALWAYS AS (COALESCE(WorkLocationId,0)) STORED, DROP INDEX UX_ClientBillingInvoice_PayrollMonth, ADD UNIQUE INDEX UX_ClientBillingInvoice_PayrollMonth (ClientId,PayrollMonth,BillingLocationScope)');
PREPARE invoice_region_stmt FROM @invoice_region_ddl;
EXECUTE invoice_region_stmt;
DEALLOCATE PREPARE invoice_region_stmt;
