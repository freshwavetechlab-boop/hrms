SET @photo_ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='authusers' AND column_name='ProfilePhotoContentType'),
    'SELECT 1', 'ALTER TABLE authusers ADD COLUMN ProfilePhotoContentType VARCHAR(32) NULL');
PREPARE photo_column FROM @photo_ddl;
EXECUTE photo_column;
DEALLOCATE PREPARE photo_column;

SET @photo_ddl = IF(EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='authusers' AND column_name='ProfilePhotoBytes'),
    'SELECT 1', 'ALTER TABLE authusers ADD COLUMN ProfilePhotoBytes MEDIUMBLOB NULL');
PREPARE photo_column FROM @photo_ddl;
EXECUTE photo_column;
DEALLOCATE PREPARE photo_column;
