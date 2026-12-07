-- Keep the original invoice header and detail schema on installations that still have it.
-- A fresh database also needs these two legacy tables.
CREATE TABLE IF NOT EXISTS client_billing_invoices (
    Id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    InvoiceNo VARCHAR(80) NOT NULL,
    ClientId INT NOT NULL,
    WorkLocationId INT NULL,
    PayRunId INT NULL,
    BillingSource VARCHAR(30) NOT NULL DEFAULT 'Manual',
    InvoiceDate DATE NOT NULL,
    PeriodFrom DATE NOT NULL,
    PeriodTo DATE NOT NULL,
    SubTotal DECIMAL(18,2) NOT NULL DEFAULT 0,
    TaxTotal DECIMAL(18,2) NOT NULL DEFAULT 0,
    GrandTotal DECIMAL(18,2) NOT NULL DEFAULT 0,
    Status VARCHAR(30) NOT NULL DEFAULT 'Draft',
    Notes VARCHAR(500) NOT NULL DEFAULT '',
    CreatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UpdatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY UX_ClientBillingInvoice_No (InvoiceNo),
    KEY IX_ClientBillingInvoice_Client (ClientId, InvoiceDate),
    KEY IX_ClientBillingInvoice_PayRun (PayRunId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS client_billing_invoice_lines (
    Id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    InvoiceId BIGINT NOT NULL,
    LineItemType VARCHAR(80) NOT NULL,
    Description VARCHAR(300) NOT NULL DEFAULT '',
    BaseAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
    RateType VARCHAR(30) NOT NULL DEFAULT 'Fixed',
    RateValue DECIMAL(18,4) NOT NULL DEFAULT 0,
    Amount DECIMAL(18,2) NOT NULL DEFAULT 0,
    TaxRatePercent DECIMAL(8,4) NOT NULL DEFAULT 0,
    TaxInclusive BOOLEAN NOT NULL DEFAULT FALSE,
    TaxAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
    TotalAmount DECIMAL(18,2) NOT NULL DEFAULT 0,
    KEY IX_ClientBillingLine_Invoice (InvoiceId)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

SET @invoice_ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns
    WHERE table_schema=DATABASE() AND table_name='clients' AND column_name='InvoiceTemplateJson'),
    'SELECT 1', 'ALTER TABLE clients ADD COLUMN InvoiceTemplateJson JSON NULL');
PREPARE invoice_stmt FROM @invoice_ddl;
EXECUTE invoice_stmt;
DEALLOCATE PREPARE invoice_stmt;

-- Combine the needed header changes in one ALTER. A NULL payroll month leaves manual invoices unrestricted.
SELECT COALESCE(CONCAT('ALTER TABLE client_billing_invoices ',GROUP_CONCAT(change_sql ORDER BY n SEPARATOR ', ')), 'SELECT 1')
INTO @invoice_ddl
FROM (
    SELECT f.n, CONCAT('ADD COLUMN ', f.col, ' ', f.definition) AS change_sql
    FROM (
        SELECT 1 n, 'PayrollMonth' col, 'CHAR(7) NULL' definition
        UNION ALL SELECT 2, 'SnapshotJson', 'LONGTEXT NULL'
        UNION ALL SELECT 3, 'SnapshotHash', 'CHAR(64) CHARACTER SET ascii NULL'
        UNION ALL SELECT 4, 'PayRunIdsJson', 'JSON NULL'
        UNION ALL SELECT 5, 'IssuedByUserId', 'INT NULL'
        UNION ALL SELECT 6, 'InvoiceSealBytes', 'MEDIUMBLOB NULL INVISIBLE'
        UNION ALL SELECT 7, 'InvoiceSealContentType', 'VARCHAR(32) NULL'
        UNION ALL SELECT 8, 'InvoiceSealAppliedByUserId', 'INT NULL'
        UNION ALL SELECT 9, 'InvoiceSealAppliedAtUtc', 'DATETIME(6) NULL'
    ) f
    WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema=DATABASE()
        AND c.table_name='client_billing_invoices' AND c.column_name=f.col)
    UNION ALL SELECT 10, 'MODIFY COLUMN InvoiceNo VARCHAR(80) NOT NULL'
    WHERE EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
        AND table_name='client_billing_invoices' AND column_name='InvoiceNo' AND character_maximum_length<80)
    UNION ALL SELECT 11, 'ADD UNIQUE KEY UX_ClientBillingInvoice_PayrollMonth (ClientId,PayrollMonth)'
    WHERE NOT EXISTS (SELECT 1 FROM information_schema.statistics WHERE table_schema=DATABASE()
        AND table_name='client_billing_invoices' AND index_name='UX_ClientBillingInvoice_PayrollMonth')
) changes_to_apply;
PREPARE invoice_stmt FROM @invoice_ddl;
EXECUTE invoice_stmt;
DEALLOCATE PREPARE invoice_stmt;

-- Bring forward any data already saved under the short-lived separate-table layout.
SET @invoice_ddl = IF(EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE()
    AND table_name='client_billing_invoice_templates'),
    'UPDATE clients c JOIN client_billing_invoice_templates t ON t.ClientId=c.Id
     SET c.InvoiceTemplateJson=t.TemplateJson WHERE c.InvoiceTemplateJson IS NULL', 'SELECT 1');
PREPARE invoice_stmt FROM @invoice_ddl;
EXECUTE invoice_stmt;
DEALLOCATE PREPARE invoice_stmt;

SET @old_invoice_docs = EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE()
    AND table_name='client_billing_issued_documents');
SET @invoice_ddl = IF(@old_invoice_docs,
    'INSERT INTO client_billing_invoices
        (ClientId,InvoiceNo,InvoiceDate,PeriodFrom,PeriodTo,BillingSource,Status,PayRunId,SubTotal,TaxTotal,GrandTotal,
         PayrollMonth,SnapshotJson,SnapshotHash,PayRunIdsJson,IssuedByUserId,CreatedAt,UpdatedAt)
     SELECT d.ClientId,d.InvoiceNumber,j.invoice_date,CONCAT(d.PayrollMonth,''-01''),LAST_DAY(CONCAT(d.PayrollMonth,''-01'')),
         ''PayrollFinalReport'',''Issued'',IF(JSON_LENGTH(d.PayRunIdsJson)=1,JSON_UNQUOTE(JSON_EXTRACT(d.PayRunIdsJson,''$[0]'')),NULL),
         j.subtotal,j.grand_total-j.subtotal,j.grand_total,
         d.PayrollMonth,d.SnapshotJson,d.SnapshotHash,d.PayRunIdsJson,d.IssuedByUserId,d.IssuedAtUtc,d.IssuedAtUtc
     FROM client_billing_issued_documents d
     JOIN JSON_TABLE(d.SnapshotJson,''$'' COLUMNS (
         invoice_date DATE PATH ''$.invoiceDate'' ERROR ON EMPTY ERROR ON ERROR,
         subtotal DECIMAL(18,2) PATH ''$.subtotal'' ERROR ON EMPTY ERROR ON ERROR,
         grand_total DECIMAL(18,2) PATH ''$.grandTotal'' ERROR ON EMPTY ERROR ON ERROR)) j ON TRUE
     LEFT JOIN client_billing_invoices i ON i.ClientId=d.ClientId AND i.PayrollMonth=d.PayrollMonth
         AND i.InvoiceNo=d.InvoiceNumber AND i.SnapshotHash=d.SnapshotHash
     WHERE i.Id IS NULL', 'SELECT 1');
PREPARE invoice_stmt FROM @invoice_ddl;
EXECUTE invoice_stmt;
DEALLOCATE PREPARE invoice_stmt;

-- Old snapshots already contain the issued numbers. Materialize those exact values in the original detail table.
SET @invoice_ddl = IF(@old_invoice_docs,
    'INSERT INTO client_billing_invoice_lines
        (InvoiceId,LineItemType,Description,RateType,RateValue,BaseAmount,Amount,TaxRatePercent,TaxAmount,TotalAmount)
     SELECT h.Id,p.kind,LEFT(p.label,300),
         CASE p.kind WHEN ''Wages'' THEN ''Monthly'' WHEN ''Tax'' THEN ''Percent'' ELSE ''Actual'' END,
         COALESCE(p.rate,0),IF(p.kind=''Tax'',0,p.amount),IF(p.kind=''Tax'',0,p.amount),
         IF(p.kind=''Tax'',p.rate,0),IF(p.kind=''Tax'',p.amount,0),p.amount
     FROM (
         SELECT d.ClientId,d.PayrollMonth,''Wages'' kind,j.label,j.rate,j.amount
         FROM client_billing_issued_documents d JOIN JSON_TABLE(d.SnapshotJson,''$.groups[*]'' COLUMNS (
             label VARCHAR(300) PATH ''$.designation'',rate DECIMAL(18,4) PATH ''$.rate'',amount DECIMAL(18,2) PATH ''$.amount'')) j ON TRUE
         UNION ALL
         SELECT d.ClientId,d.PayrollMonth,''Charge'',j.label,0,j.amount
         FROM client_billing_issued_documents d JOIN JSON_TABLE(d.SnapshotJson,''$.charges[*]'' COLUMNS (
             label VARCHAR(300) PATH ''$.label'',amount DECIMAL(18,2) PATH ''$.amount'')) j ON TRUE
         UNION ALL
         SELECT d.ClientId,d.PayrollMonth,''Tax'',j.label,
             CAST(REPLACE(SUBSTRING_INDEX(j.label,'' '',-1),''%'','''') AS DECIMAL(8,4)),j.amount
         FROM client_billing_issued_documents d JOIN JSON_TABLE(d.SnapshotJson,''$.taxes[*]'' COLUMNS (
             label VARCHAR(300) PATH ''$.label'',amount DECIMAL(18,2) PATH ''$.amount'')) j ON TRUE
     ) p JOIN client_billing_invoices h ON h.ClientId=p.ClientId AND h.PayrollMonth=p.PayrollMonth
     LEFT JOIN client_billing_invoice_lines existing ON existing.InvoiceId=h.Id
     WHERE existing.Id IS NULL', 'SELECT 1');
PREPARE invoice_stmt FROM @invoice_ddl;
EXECUTE invoice_stmt;
DEALLOCATE PREPARE invoice_stmt;

SET @invoice_ddl = IF(@old_invoice_docs AND EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE()
    AND table_name='client_billing_invoice_seals'),
    'UPDATE client_billing_invoices h JOIN client_billing_invoice_seals s ON s.ClientId=h.ClientId AND s.PayrollMonth=h.PayrollMonth
     JOIN client_billing_issued_documents d ON d.ClientId=s.ClientId AND d.PayrollMonth=s.PayrollMonth AND d.SnapshotHash=h.SnapshotHash
     SET h.InvoiceSealBytes=s.ImageBytes,h.InvoiceSealContentType=s.ContentType,
         h.InvoiceSealAppliedByUserId=s.AppliedByUserId,h.InvoiceSealAppliedAtUtc=s.AppliedAtUtc,h.UpdatedAt=h.UpdatedAt
     WHERE h.InvoiceSealBytes IS NULL', 'SELECT 1');
PREPARE invoice_stmt FROM @invoice_ddl;
EXECUTE invoice_stmt;
DEALLOCATE PREPARE invoice_stmt;
