-- NULL preserves each legacy contribution's own formula and ceiling.
SET @pf_ddl = IF(EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'salarystructures' AND column_name = 'PfCappingEnabled'
), 'SELECT 1', 'ALTER TABLE salarystructures ADD COLUMN PfCappingEnabled BOOLEAN NULL DEFAULT NULL');
PREPARE pf_stmt FROM @pf_ddl;
EXECUTE pf_stmt;
DEALLOCATE PREPARE pf_stmt;
