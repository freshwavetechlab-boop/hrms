-- Existing FrevOne MySQL installations only. Select the intended HRMS database before running.
-- Run as one script in one session. A NULL value preserves open-ended questions.
SET @interview_choice_upgrade = IF(
    EXISTS (SELECT 1 FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recruitment_interview_questions' AND COLUMN_NAME = 'ChoicesJson'),
    'SELECT 1 AS AlreadyInstalled',
    'ALTER TABLE recruitment_interview_questions ADD COLUMN ChoicesJson JSON NULL'
);
PREPARE interview_choice_statement FROM @interview_choice_upgrade;
EXECUTE interview_choice_statement;
DEALLOCATE PREPARE interview_choice_statement;
SHOW COLUMNS FROM recruitment_interview_questions LIKE 'ChoicesJson';
