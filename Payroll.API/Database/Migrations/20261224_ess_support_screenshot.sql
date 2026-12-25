-- Each support ticket may include one screenshot with its opening message.
SET @ticket_ddl = IF(EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = DATABASE() AND table_name = 'ess_message_threads' AND column_name = 'Screenshot'
), 'SELECT 1', 'ALTER TABLE ess_message_threads ADD COLUMN Screenshot MEDIUMBLOB NULL');
PREPARE ticket_stmt FROM @ticket_ddl;
EXECUTE ticket_stmt;
DEALLOCATE PREPARE ticket_stmt;
