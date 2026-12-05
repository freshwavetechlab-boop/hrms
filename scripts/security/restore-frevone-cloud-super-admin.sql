-- MySQL 8.4. Run as a script on the frevone-cloud connection, with stop on error.
-- Source: the 21 granted permission codes in the supplied payroll export.
-- Expected from the supplied target snapshot: add 6 grants and remove 48.
-- Save the BEFORE result as a record of the previous grants.
-- This transaction stays open for review. See the COMMIT/ROLLBACK at the end.

SET @restore_codes = JSON_ARRAY(
    'audit.view',
    'clients.manage',
    'dashboard.approvals.view',
    'dashboard.attendance.view',
    'dashboard.payroll.view',
    'dashboard.view',
    'dashboard.workforce.view',
    'employee.communication.send',
    'employee.communication.view',
    'employees.manage',
    'ess.self',
    'hiring.manage',
    'payroll.approve',
    'payroll.payments',
    'payroll.run',
    'reports.view',
    'security.manage',
    'settings.manage',
    'tax.statutory.manage',
    'workflow.approve',
    'workflow.manage'
);

SET @restore_role_id = NULL;
SET @restore_ready = 0;
SET @restore_can_remove = 0;
START TRANSACTION;

SELECT Id INTO @restore_role_id
FROM authroles
WHERE BINARY DATABASE() = BINARY 'frevone-cloud'
  AND Code = 'super_admin' AND ClientId IS NULL AND IsSystem = TRUE
FOR UPDATE;

SELECT 'BEFORE' AS Stage, p.Code AS PermissionCode
FROM authrolepermissions rp
JOIN authpermissions p ON p.Id = rp.PermissionId
WHERE rp.RoleId = @restore_role_id
ORDER BY p.Code
FOR UPDATE;

-- Measure before/after grants directly. ROW_COUNT() can report -1 if the SQL
-- client runs a result-producing statement between the write and the counter.
SELECT COUNT(*), COUNT(wanted.Code)
INTO @restore_before_total, @restore_before_matching
FROM authrolepermissions rp
LEFT JOIN authpermissions p ON p.Id = rp.PermissionId
LEFT JOIN JSON_TABLE(@restore_codes, '$[*]' COLUMNS (Code VARCHAR(120) PATH '$')) AS wanted
    ON BINARY p.Code = BINARY wanted.Code
WHERE rp.RoleId = @restore_role_id;

SELECT COUNT(DISTINCT p.Id) INTO @restore_catalog_count
FROM JSON_TABLE(@restore_codes, '$[*]' COLUMNS (Code VARCHAR(120) PATH '$')) AS wanted
JOIN authpermissions p ON BINARY p.Code = BINARY wanted.Code;

SET @restore_ready = (@restore_role_id IS NOT NULL AND @restore_catalog_count = 21);

INSERT INTO authrolepermissions (RoleId, PermissionId)
SELECT @restore_role_id, p.Id
FROM JSON_TABLE(@restore_codes, '$[*]' COLUMNS (Code VARCHAR(120) PATH '$')) AS wanted
JOIN authpermissions p ON BINARY p.Code = BINARY wanted.Code
LEFT JOIN authrolepermissions existing
    ON existing.RoleId = @restore_role_id AND existing.PermissionId = p.Id
WHERE @restore_ready = 1 AND existing.PermissionId IS NULL;

-- Confirm every source grant is in place before removing any extra grant.
SELECT COUNT(DISTINCT p.Id) INTO @restore_present_count
FROM authrolepermissions rp
JOIN authpermissions p ON p.Id = rp.PermissionId
JOIN JSON_TABLE(@restore_codes, '$[*]' COLUMNS (Code VARCHAR(120) PATH '$')) AS wanted
    ON BINARY p.Code = BINARY wanted.Code
WHERE rp.RoleId = @restore_role_id;

SET @restore_can_remove = (@restore_ready = 1 AND @restore_present_count = 21);

DELETE rp
FROM authrolepermissions rp
LEFT JOIN authpermissions p ON p.Id = rp.PermissionId
LEFT JOIN JSON_TABLE(@restore_codes, '$[*]' COLUMNS (Code VARCHAR(120) PATH '$')) AS wanted
    ON BINARY p.Code = BINARY wanted.Code
WHERE @restore_can_remove = 1 AND rp.RoleId = @restore_role_id AND wanted.Code IS NULL;

SELECT 'AFTER' AS Stage, p.Code AS PermissionCode
FROM authrolepermissions rp
JOIN authpermissions p ON p.Id = rp.PermissionId
WHERE rp.RoleId = @restore_role_id
ORDER BY p.Code;

SELECT COUNT(*), COUNT(wanted.Code)
INTO @restore_final_count, @restore_final_matching
FROM authrolepermissions rp
LEFT JOIN authpermissions p ON p.Id = rp.PermissionId
LEFT JOIN JSON_TABLE(@restore_codes, '$[*]' COLUMNS (Code VARCHAR(120) PATH '$')) AS wanted
    ON BINARY p.Code = BINARY wanted.Code
WHERE rp.RoleId = @restore_role_id;

SET @restore_added = @restore_final_matching - @restore_before_matching;
SET @restore_removed = @restore_before_total + @restore_added - @restore_final_count;

SELECT DATABASE() AS DatabaseName, @restore_role_id AS TargetRoleId,
       @restore_added AS Added, @restore_removed AS Removed,
       @restore_final_count AS FinalGrantCount,
       CASE WHEN @restore_can_remove = 1 AND @restore_final_count = 21 AND @restore_final_matching = 21
            THEN 'READY_TO_COMMIT' ELSE 'ROLLBACK_REQUIRED' END AS Status;

-- If the result is READY_TO_COMMIT and the grants are correct, run this
-- separately in the SAME SQL session to save the change:
-- COMMIT;
-- On any error, unexpected result, or to cancel, run in the same session:
-- ROLLBACK;
