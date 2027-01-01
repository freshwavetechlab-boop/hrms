-- Existing HRMS installations. Select the HRMS database and run the whole script once.
-- NULL denotes a full-room recording, including all earlier recordings.
SET @answer_audio_columns = (
    SELECT CONCAT_WS(', ',
        IF(COUNT(CASE WHEN COLUMN_NAME = 'AnswerEventId' THEN 1 END) = 0, 'ADD COLUMN AnswerEventId BIGINT NULL', NULL),
        IF(COUNT(CASE WHEN COLUMN_NAME = 'ClipIndex' THEN 1 END) = 0, 'ADD COLUMN ClipIndex INT NULL', NULL))
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'recruitment_internal_interview_recordings'
);
SET @answer_audio_upgrade = IF(@answer_audio_columns = '', 'SELECT 1 AS AlreadyInstalled',
    CONCAT('ALTER TABLE recruitment_internal_interview_recordings ', @answer_audio_columns));
PREPARE answer_audio_statement FROM @answer_audio_upgrade;
EXECUTE answer_audio_statement;
DEALLOCATE PREPARE answer_audio_statement;
SHOW COLUMNS FROM recruitment_internal_interview_recordings WHERE Field IN ('AnswerEventId','ClipIndex');
