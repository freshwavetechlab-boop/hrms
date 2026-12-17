-- Seed Extra Duty once. Keep prior deletions and existing employee/payroll links intact.
START TRANSACTION;

INSERT INTO salarycomponents
    (Id, Code, Name, Category, ComponentType, ComponentRole, StatutoryType, PayType,
     CalculationType, ValueText, Formula, BaseComponent, Taxable, Ctc, ProRata,
     Fbp, RestrictFbp, Epf, Esi, Recurring, Scheduled, InvestmentType, CorrectionOf, Active, Priority)
SELECT FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3)) * 1000), 'EXTRA_DUTY', 'Extra Duty', 'Earning',
       'Extra Duty', 'Regular Earning', 'None', 'Variable Pay', 'Fixed Amount', '0', '', '',
       TRUE, FALSE, FALSE, FALSE, FALSE, 'Never', FALSE, TRUE, FALSE, '', '', TRUE, 100
WHERE NOT EXISTS (SELECT 1 FROM schema_migrations
                  WHERE MigrationKey IN ('20261218.salary-components.extra-duty.v1', '20261218.salary-components.overtime.v1'))
  -- The first relational component would hide an older JSON-only master.
  AND (EXISTS (SELECT 1 FROM salarycomponents)
       OR NOT EXISTS (SELECT 1 FROM payrollsetups WHERE JSON_LENGTH(SetupJson, '$.salaryComponents') > 0))
  AND NOT EXISTS (
      SELECT 1 FROM salarycomponents
      WHERE UPPER(TRIM(Code)) IN ('EXTRA_DUTY', 'OVERTIME')
         OR (Category = 'Earning' AND (
             UPPER(TRIM(Code)) IN ('EXTRADUTY', 'OT', 'OVER_TIME', 'OT_PAY', 'OVERTIME_PAY')
             OR UPPER(TRIM(Name)) IN ('EXTRA DUTY', 'EXTRA DUTY EARNING', 'OT', 'OT PAY', 'OVERTIME', 'OVER TIME', 'OVERTIME PAY')
         ))
  );

INSERT IGNORE INTO schema_migrations (MigrationKey)
SELECT '20261218.salary-components.extra-duty.v1'
WHERE EXISTS (SELECT 1 FROM salarycomponents WHERE UPPER(TRIM(Code)) = 'EXTRA_DUTY');
COMMIT;
