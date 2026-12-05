-- READ ONLY / MySQL 8+. Use ONLY when the same SQL connection can SELECT from
-- BOTH schemas: payroll and frevone-cloud. A shared host/Coolify server alone
-- does not imply a shared MySQL instance. For separate instances use
-- inspect-super-admin-readonly.sql on each connection instead.
-- Run the entire file; no INSERT/UPDATE/DELETE/DDL/session changes are included.
-- Matching uses stable Code strings, never numeric role/permission IDs.

-- 1. Schema/table visibility. Expect all four tables under each schema.
SELECT TABLE_SCHEMA AS DatabaseName, TABLE_NAME AS TableName
FROM information_schema.TABLES
WHERE TABLE_SCHEMA IN ('payroll', 'frevone-cloud')
  AND TABLE_NAME IN ('authroles', 'authpermissions', 'authrolepermissions', 'authuserroles')
ORDER BY TABLE_SCHEMA, TABLE_NAME;

-- 2. Counts and GROUP_CONCAT byte size. RoleExists=0 means the role itself is absent.
SELECT 'payroll' AS DatabaseName,
       EXISTS(SELECT 1 FROM `payroll`.authroles WHERE Code = 'super_admin') AS RoleExists,
       COUNT(p.Id) AS GrantedPermissionCount,
       COALESCE(SUM(OCTET_LENGTH(p.Code)), 0) + (GREATEST(COUNT(p.Id), 1) - 1)
           AS PermissionListBytes,
       @@session.group_concat_max_len AS ThisConnectionGroupConcatMaxBytes
FROM `payroll`.authroles r
LEFT JOIN `payroll`.authrolepermissions rp ON rp.RoleId = r.Id
LEFT JOIN `payroll`.authpermissions p ON p.Id = rp.PermissionId
WHERE r.Code = 'super_admin'
UNION ALL
SELECT 'frevone-cloud',
       EXISTS(SELECT 1 FROM `frevone-cloud`.authroles WHERE Code = 'super_admin'),
       COUNT(p.Id),
       COALESCE(SUM(OCTET_LENGTH(p.Code)), 0) + (GREATEST(COUNT(p.Id), 1) - 1),
       @@session.group_concat_max_len
FROM `frevone-cloud`.authroles r
LEFT JOIN `frevone-cloud`.authrolepermissions rp ON rp.RoleId = r.Id
LEFT JOIN `frevone-cloud`.authpermissions p ON p.Id = rp.PermissionId
WHERE r.Code = 'super_admin';

-- 3. Role metadata, including optional HiddenNavigationJson. Separate result sets
-- allow additive columns to differ between database versions.
SELECT 'payroll' AS DatabaseName, r.*
FROM `payroll`.authroles r WHERE r.Code = 'super_admin';

SELECT 'frevone-cloud' AS DatabaseName, r.*
FROM `frevone-cloud`.authroles r WHERE r.Code = 'super_admin';

-- 4. Exact permission comparison. Binary UTF-8 comparison also avoids conflicts
-- between schemas with different default collations. MATCH is kept for a full
-- review; sort puts missing/extra grants first.
WITH SourceGrants AS (
    SELECT CONVERT(p.Code USING utf8mb4) COLLATE utf8mb4_bin AS PermissionCode
    FROM `payroll`.authroles r
    JOIN `payroll`.authrolepermissions rp ON rp.RoleId = r.Id
    JOIN `payroll`.authpermissions p ON p.Id = rp.PermissionId
    WHERE r.Code = 'super_admin'
), TargetGrants AS (
    SELECT CONVERT(p.Code USING utf8mb4) COLLATE utf8mb4_bin AS PermissionCode
    FROM `frevone-cloud`.authroles r
    JOIN `frevone-cloud`.authrolepermissions rp ON rp.RoleId = r.Id
    JOIN `frevone-cloud`.authpermissions p ON p.Id = rp.PermissionId
    WHERE r.Code = 'super_admin'
), Codes AS (
    SELECT PermissionCode FROM SourceGrants
    UNION SELECT PermissionCode FROM TargetGrants
), Comparison AS (
    SELECT c.PermissionCode,
           (s.PermissionCode IS NOT NULL) AS GrantedInPayroll,
           (t.PermissionCode IS NOT NULL) AS GrantedInFrevoneCloud,
           CASE WHEN s.PermissionCode IS NULL THEN 'EXTRA_IN_TARGET_ROLE'
                WHEN t.PermissionCode IS NOT NULL THEN 'MATCH'
                WHEN EXISTS(SELECT 1 FROM `frevone-cloud`.authpermissions p
                            WHERE CONVERT(p.Code USING utf8mb4) COLLATE utf8mb4_bin
                                  = c.PermissionCode)
                    THEN 'MISSING_IN_TARGET_ROLE'
                ELSE 'MISSING_IN_TARGET_CATALOG'
           END AS CompareStatus
    FROM Codes c
    LEFT JOIN SourceGrants s ON s.PermissionCode = c.PermissionCode
    LEFT JOIN TargetGrants t ON t.PermissionCode = c.PermissionCode
)
SELECT PermissionCode, GrantedInPayroll, GrantedInFrevoneCloud, CompareStatus
FROM Comparison
ORDER BY (CompareStatus = 'MATCH'), PermissionCode;

-- 5. Assigned users and client scope: no credential fields. LocalUserId/RoleId
-- are for diagnosis only; never copy them directly across databases. Separate
-- result sets also work when the schemas use different user-column collations.
SELECT 'payroll' AS DatabaseName, u.Id AS LocalUserId, u.Email, u.DisplayName,
       u.IsActive, u.MustChangePassword, u.ClientId, u.ClientAccessMode,
       u.RecruitmentScopeMode, r.Code AS RoleCode
FROM `payroll`.authroles r
JOIN `payroll`.authuserroles ur ON ur.RoleId = r.Id
JOIN `payroll`.authusers u ON u.Id = ur.UserId
WHERE r.Code = 'super_admin'
ORDER BY u.Email;

SELECT 'frevone-cloud' AS DatabaseName, u.Id AS LocalUserId, u.Email, u.DisplayName,
       u.IsActive, u.MustChangePassword, u.ClientId, u.ClientAccessMode,
       u.RecruitmentScopeMode, r.Code AS RoleCode
FROM `frevone-cloud`.authroles r
JOIN `frevone-cloud`.authuserroles ur ON ur.RoleId = r.Id
JOIN `frevone-cloud`.authusers u ON u.Id = ur.UserId
WHERE r.Code = 'super_admin'
ORDER BY u.Email;
