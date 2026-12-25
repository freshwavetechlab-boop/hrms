-- Nullable message attributes keep existing tickets and text conversations valid.
SET @chat_ddl = IF(EXISTS (
    SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
    AND table_name='ess_thread_messages' AND column_name='CallState'
), 'SELECT 1', 'ALTER TABLE ess_thread_messages
    ADD COLUMN CallState VARCHAR(16) NULL,
    ADD COLUMN CallSeconds INT NULL,
    ADD COLUMN CallUpdatedUtc DATETIME(6) NULL,
    ADD COLUMN MissedAction VARCHAR(12) NULL,
    ADD COLUMN ChatAttachmentId BIGINT NULL,
    ADD INDEX IX_EssMessage_Calls (CallState, MissedAction, ThreadId, Id),
    ADD INDEX IX_EssMessage_CallExpiry (CallState, CallUpdatedUtc)');
PREPARE chat_stmt FROM @chat_ddl;
EXECUTE chat_stmt;
DEALLOCATE PREPARE chat_stmt;
