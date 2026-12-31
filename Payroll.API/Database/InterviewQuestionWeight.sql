-- Existing FrevOne MySQL installations. Run together in the selected HRMS database.
SET @weight_upgrade = IF(
    EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME = 'recruitment_interview_questions' AND COLUMN_NAME = 'QuestionWeight'),
    'SELECT 1 AS AlreadyInstalled',
    'ALTER TABLE recruitment_interview_questions ADD COLUMN QuestionWeight INT NOT NULL DEFAULT 10'
);
PREPARE weight_statement FROM @weight_upgrade;
EXECUTE weight_statement;
DEALLOCATE PREPARE weight_statement;
SHOW COLUMNS FROM recruitment_interview_questions LIKE 'QuestionWeight';
