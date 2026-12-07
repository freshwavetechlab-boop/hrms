-- BankName, AccountNumber and IFSCCode already belong to organizations.
SELECT COALESCE(CONCAT('ALTER TABLE organizations ', GROUP_CONCAT(
    CONCAT('ADD COLUMN ', f.col, ' ', f.definition) ORDER BY f.col SEPARATOR ', ')), 'SELECT 1')
INTO @org_invoice_ddl
FROM (
    SELECT 'BankBranchAddress' AS col, 'VARCHAR(1000) NOT NULL DEFAULT ''''' AS definition
    UNION ALL SELECT 'BillingEmail', 'VARCHAR(254) NOT NULL DEFAULT '''''
    UNION ALL SELECT 'SecondaryBillingEmail', 'VARCHAR(254) NOT NULL DEFAULT '''''
    UNION ALL SELECT 'InvoiceSealBytes', 'MEDIUMBLOB NULL INVISIBLE'
    UNION ALL SELECT 'InvoiceSealContentType', 'VARCHAR(32) NULL'
    UNION ALL SELECT 'InvoiceDetailsRevision', 'BIGINT NOT NULL DEFAULT 0'
) f
WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c
                  WHERE c.table_schema=DATABASE() AND c.table_name='organizations' AND c.column_name=f.col);
PREPARE org_invoice_stmt FROM @org_invoice_ddl;
EXECUTE org_invoice_stmt;
DEALLOCATE PREPARE org_invoice_stmt;

-- Installations that used the earlier standalone table can carry their saved details forward once.
SET @org_invoice_ddl = IF(EXISTS(SELECT 1 FROM information_schema.tables
    WHERE table_schema=DATABASE() AND table_name='organization_invoice_details'),
    'UPDATE organizations o JOIN organization_invoice_details d ON d.OrganizationId=o.Id
     SET o.BankBranchAddress=d.BankBranchAddress, o.BillingEmail=d.BillingEmail,
         o.SecondaryBillingEmail=d.SecondaryBillingEmail, o.InvoiceSealBytes=d.SealBytes,
         o.InvoiceSealContentType=d.SealContentType, o.InvoiceDetailsRevision=GREATEST(d.Revision,1)
     WHERE o.InvoiceDetailsRevision=0', 'SELECT 1');
PREPARE org_invoice_stmt FROM @org_invoice_ddl;
EXECUTE org_invoice_stmt;
DEALLOCATE PREPARE org_invoice_stmt;
