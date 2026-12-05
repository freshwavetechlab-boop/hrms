-- READ ONLY. Run this entire file separately on the payroll connection and
-- the frevone-cloud connection. Export/save each result with its database name.
-- No passwords, password hashes, session tokens or application data are selected.
-- Compare role/permission Code, never the database-specific numeric IDs.

-- 1. Confirm the actual server/database and the GROUP_CONCAT session limit.
SELECT DATABASE() AS DatabaseName, @@hostname AS ServerName, @@port AS ServerPort,
       VERSION() AS DatabaseVersion,
       @@session.group_concat_max_len AS GroupConcatMaxBytes;

-- 2. Role metadata, including optional menu visibility columns when present.
-- SELECT r.* intentionally applies only to authroles (never authusers).
SELECT DATABASE() AS DatabaseName, r.*
FROM authroles r
WHERE r.Code = 'super_admin';

-- 3. Role existence/count plus the bytes needed by the current roles API list.
-- Compare bytes, not character count: GROUP_CONCAT is limited in bytes.
SELECT DATABASE() AS DatabaseName,
       EXISTS(SELECT 1 FROM authroles WHERE Code = 'super_admin') AS RoleExists,
       COUNT(p.Id) AS GrantedPermissionCount,
       COALESCE(SUM(OCTET_LENGTH(p.Code)), 0)
           + (GREATEST(COUNT(p.Id), 1) - 1) AS PermissionListBytes,
       @@session.group_concat_max_len AS ThisConnectionGroupConcatMaxBytes,
       CASE WHEN COALESCE(SUM(OCTET_LENGTH(p.Code)), 0)
                      + (GREATEST(COUNT(p.Id), 1) - 1) > @@session.group_concat_max_len
            THEN 'EXCEEDS_THIS_CONNECTION_LIMIT'
            ELSE 'WITHIN_THIS_CONNECTION_LIMIT' END AS PermissionListCheck
FROM authroles r
LEFT JOIN authrolepermissions rp ON rp.RoleId = r.Id
LEFT JOIN authpermissions p ON p.Id = rp.PermissionId
WHERE r.Code = 'super_admin';

-- 4. Full catalog and grant status, one row per Code: no GROUP_CONCAT truncation.
-- A Code missing entirely from the target catalog needs separate catalog repair;
-- a Code present with GrantedToSuperAdmin=0 is a missing role grant.
SELECT DATABASE() AS DatabaseName, p.Code AS PermissionCode,
       p.Name AS PermissionName, p.Module,
       EXISTS(SELECT 1 FROM authrolepermissions rp
              JOIN authroles r ON r.Id = rp.RoleId
              WHERE r.Code = 'super_admin' AND rp.PermissionId = p.Id)
           AS GrantedToSuperAdmin
FROM authpermissions p
ORDER BY p.Code;

-- 5. Counts by module (actual grants only).
SELECT DATABASE() AS DatabaseName, p.Module, COUNT(*) AS GrantedPermissionCount
FROM authroles r
JOIN authrolepermissions rp ON rp.RoleId = r.Id
JOIN authpermissions p ON p.Id = rp.PermissionId
WHERE r.Code = 'super_admin'
GROUP BY p.Module
ORDER BY p.Module;

-- 6. Accounts still assigned Super Admin, without any credential columns.
-- ClientId=NULL + ClientAccessMode='Legacy' is the unrestricted client scope.
SELECT DATABASE() AS DatabaseName, u.Id AS LocalUserId, u.Email, u.DisplayName,
       u.IsActive, u.MustChangePassword, u.ClientId, u.ClientAccessMode,
       u.RecruitmentScopeMode, r.Code AS RoleCode
FROM authroles r
JOIN authuserroles ur ON ur.RoleId = r.Id
JOIN authusers u ON u.Id = ur.UserId
WHERE r.Code = 'super_admin'
ORDER BY u.Email;

-- 7. Available access-related columns. HiddenNavigationJson is optional on older
-- deployments. Its absence is not a missing API permission.
SELECT TABLE_NAME AS TableName, COLUMN_NAME AS ColumnName, COLUMN_TYPE AS ColumnType
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND ((TABLE_NAME = 'authroles' AND COLUMN_NAME IN
        ('ClientId', 'Code', 'Name', 'IsSystem', 'HiddenNavigationJson'))
       OR (TABLE_NAME = 'authusers' AND COLUMN_NAME IN
           ('ClientId', 'ClientAccessMode', 'RecruitmentScopeMode')))
ORDER BY TABLE_NAME, ORDINAL_POSITION;
