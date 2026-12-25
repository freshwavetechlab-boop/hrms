-- Identify the advance that funded a payroll deduction.
SET @travel_recovery_ddl = IF(EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'payrolladjustments' AND column_name = 'TravelAdvanceId'
), 'SELECT 1', 'ALTER TABLE payrolladjustments ADD COLUMN TravelAdvanceId BIGINT NULL');
PREPARE travel_recovery_stmt FROM @travel_recovery_ddl;
EXECUTE travel_recovery_stmt;
DEALLOCATE PREPARE travel_recovery_stmt;
