CREATE TABLE IF NOT EXISTS employee_payroll_tax_inputs (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    employee_id INT NOT NULL,
    client_id INT NOT NULL,
    financial_year VARCHAR(10) NOT NULL,
    resident BOOLEAN NOT NULL DEFAULT TRUE,
    reconciled_taxable_salary DECIMAL(18,4) NOT NULL DEFAULT 0,
    reconciled_tds DECIMAL(18,4) NOT NULL DEFAULT 0,
    reconciled_through DATE NULL,
    other_ordinary_income DECIMAL(18,4) NOT NULL DEFAULT 0,
    source_reference VARCHAR(500) NOT NULL DEFAULT '',
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY UX_employee_payroll_tax_scope (employee_id, client_id, financial_year),
    KEY IX_employee_payroll_tax_client_year (client_id, financial_year),
    CONSTRAINT FK_employee_payroll_tax_employee FOREIGN KEY (employee_id) REFERENCES employees(Id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS employee_payroll_tax_hra_periods (
    tax_input_id BIGINT NOT NULL,
    period_from DATE NOT NULL,
    period_to DATE NOT NULL,
    hra DECIMAL(18,4) NOT NULL,
    eligible_salary DECIMAL(18,4) NOT NULL,
    rent_paid DECIMAL(18,4) NOT NULL,
    metro BOOLEAN NOT NULL,
    PRIMARY KEY (tax_input_id, period_from),
    CONSTRAINT FK_employee_payroll_tax_hra FOREIGN KEY (tax_input_id) REFERENCES employee_payroll_tax_inputs(id) ON DELETE CASCADE,
    CONSTRAINT CK_employee_payroll_tax_hra_dates CHECK (period_from <= period_to)
) ENGINE=InnoDB;

-- Copy pre-existing JSON once, including its HRA periods. Existing normalized rows win on a rerun.
DROP TEMPORARY TABLE IF EXISTS frevo_tax_inputs_backfill;
CREATE TEMPORARY TABLE frevo_tax_inputs_backfill (
    employee_id INT NOT NULL, client_id INT NOT NULL, financial_year VARCHAR(10) NOT NULL, payload JSON NOT NULL,
    PRIMARY KEY (employee_id, client_id, financial_year)
) ENGINE=InnoDB;

START TRANSACTION;
SET @frevo_tax_inputs_backfill_sql := IF(EXISTS(
    SELECT 1 FROM information_schema.columns
    WHERE table_schema=DATABASE() AND table_name='employee_tax_regime_selections' AND column_name='payroll_tax_inputs_json'
), 'INSERT INTO frevo_tax_inputs_backfill
    SELECT s.employee_id, s.client_id, s.financial_year, s.payroll_tax_inputs_json
    FROM employee_tax_regime_selections s JOIN employees e ON e.Id=s.employee_id
    LEFT JOIN employee_payroll_tax_inputs p ON p.employee_id=s.employee_id AND p.client_id=s.client_id AND p.financial_year=s.financial_year
    WHERE p.id IS NULL AND JSON_TYPE(s.payroll_tax_inputs_json)=''OBJECT''', 'DO 0');
PREPARE frevo_tax_inputs_backfill_stmt FROM @frevo_tax_inputs_backfill_sql;
EXECUTE frevo_tax_inputs_backfill_stmt;
DEALLOCATE PREPARE frevo_tax_inputs_backfill_stmt;

INSERT INTO employee_payroll_tax_inputs (employee_id,client_id,financial_year,resident,reconciled_taxable_salary,reconciled_tds,
    reconciled_through,other_ordinary_income,source_reference)
SELECT s.employee_id,s.client_id,s.financial_year,COALESCE(j.resident,TRUE),COALESCE(j.salary,0),COALESCE(j.tds,0),
       j.cutoff,COALESCE(j.other_income,0),COALESCE(j.source_reference,'')
FROM frevo_tax_inputs_backfill s, JSON_TABLE(s.payload, '$' COLUMNS (
    resident BOOLEAN PATH '$.resident' ERROR ON ERROR,
    salary DECIMAL(18,4) PATH '$.reconciledTaxableSalary' ERROR ON ERROR,
    tds DECIMAL(18,4) PATH '$.reconciledTds' ERROR ON ERROR,
    cutoff DATE PATH '$.reconciledThrough' ERROR ON ERROR,
    other_income DECIMAL(18,4) PATH '$.otherOrdinaryIncome' ERROR ON ERROR,
    source_reference VARCHAR(500) PATH '$.sourceReference' ERROR ON ERROR
)) j;

INSERT INTO employee_payroll_tax_hra_periods (tax_input_id,period_from,period_to,hra,eligible_salary,rent_paid,metro)
SELECT p.id,j.period_from,j.period_to,j.hra,j.eligible_salary,j.rent_paid,j.metro
FROM frevo_tax_inputs_backfill s
JOIN employee_payroll_tax_inputs p ON p.employee_id=s.employee_id AND p.client_id=s.client_id AND p.financial_year=s.financial_year
JOIN JSON_TABLE(s.payload, '$.hraPeriods[*]' COLUMNS (
    period_from DATE PATH '$.from' ERROR ON EMPTY ERROR ON ERROR,
    period_to DATE PATH '$.to' ERROR ON EMPTY ERROR ON ERROR,
    hra DECIMAL(18,4) PATH '$.hra' ERROR ON EMPTY ERROR ON ERROR,
    eligible_salary DECIMAL(18,4) PATH '$.eligibleSalary' ERROR ON EMPTY ERROR ON ERROR,
    rent_paid DECIMAL(18,4) PATH '$.rentPaid' ERROR ON EMPTY ERROR ON ERROR,
    metro BOOLEAN PATH '$.metro' ERROR ON EMPTY ERROR ON ERROR
)) j;
COMMIT;
DROP TEMPORARY TABLE frevo_tax_inputs_backfill;
