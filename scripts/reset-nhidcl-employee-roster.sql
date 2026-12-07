-- Frevo HRMS / MySQL 8.4. One-time reset of the reviewed NHIDCL roster.
-- Execute the whole file as a script on a fresh connection to the target database,
-- while imports, payroll, Excel payslip jobs and roster edits for this client are paused.
-- After success, save the original_file_manifest result cell before closing the editor.
-- This is a stored procedure only so that a failed check can roll back the entire DML.
DROP PROCEDURE IF EXISTS reset_nhidcl_employee_roster_20261207;
DELIMITER $$
CREATE PROCEDURE reset_nhidcl_employee_roster_20261207()
SQL SECURITY INVOKER
BEGIN
  DECLARE v_client INT DEFAULT 42;
  DECLARE v_roster_count, v_result_count, v_attendance_count, v_ess_count INT;
  DECLARE v_min_id, v_max_id INT;
  DECLARE v_roster_signature BIGINT UNSIGNED;
  DECLARE v_safe_updates BOOLEAN DEFAULT @@session.sql_safe_updates;
  DECLARE v_lock_99, v_lock_101 INT DEFAULT 0;
  DECLARE v_lock_name_99, v_lock_name_101 VARCHAR(64);
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    SET SESSION sql_safe_updates=v_safe_updates;
    IF v_lock_99=1 THEN DO RELEASE_LOCK(v_lock_name_99); END IF;
    IF v_lock_101=1 THEN DO RELEASE_LOCK(v_lock_name_101); END IF;
    RESIGNAL;
  END;

  IF @@session.foreign_key_checks<>1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Enable foreign-key checks before running the NHIDCL reset.';
  END IF;
  SET v_lock_name_99=CONCAT('payroll:',MD5(DATABASE()),':99');
  SET v_lock_name_101=CONCAT('payroll:',MD5(DATABASE()),':101');
  SELECT GET_LOCK(v_lock_name_99,0) INTO v_lock_99;
  SELECT GET_LOCK(v_lock_name_101,0) INTO v_lock_101;
  IF COALESCE(v_lock_99,0)<>1 OR COALESCE(v_lock_101,0)<>1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='An NHIDCL payroll worker is using a reviewed run.';
  END IF;
  SET SESSION sql_safe_updates=0;
  SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;
  START TRANSACTION;
  IF NOT EXISTS (SELECT 1 FROM clients WHERE Id=v_client AND BINARY Code='NHIDCL' FOR UPDATE) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='The target database does not contain the reviewed NHIDCL client 42.';
  END IF;
  DROP TEMPORARY TABLE IF EXISTS tmp_nhidcl_employees, tmp_nhidcl_runs;
  CREATE TEMPORARY TABLE tmp_nhidcl_employees(id INT PRIMARY KEY, code VARCHAR(100) NOT NULL) ENGINE=InnoDB;
  INSERT INTO tmp_nhidcl_employees SELECT Id,EmployeeCode FROM employees WHERE ClientId=v_client FOR UPDATE;
  SELECT COUNT(*),MIN(id),MAX(id),BIT_XOR(CRC32(CONCAT_WS('/',id,code)))
    INTO v_roster_count,v_min_id,v_max_id,v_roster_signature FROM tmp_nhidcl_employees;
  IF v_roster_count<>296 OR v_min_id<>3497 OR v_max_id<>3825 OR v_roster_signature<>1687716994 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='NHIDCL employee IDs/codes differ from the reviewed roster, or the reset already ran.';
  END IF;
  CREATE TEMPORARY TABLE tmp_nhidcl_runs(id INT PRIMARY KEY) ENGINE=InnoDB;
  INSERT INTO tmp_nhidcl_runs SELECT Id FROM payruns
    WHERE ClientId=v_client AND RunType='Regular' AND
          ((Id=99 AND PayPeriod='2026-12' AND Status='Failed') OR
           (Id=101 AND PayPeriod='2026-11' AND Status='Draft')) FOR UPDATE;
  IF (SELECT COUNT(*) FROM tmp_nhidcl_runs)<>2 OR (SELECT COUNT(*) FROM payruns WHERE ClientId=v_client)<>2 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='The reviewed Draft/Failed payroll scope has changed.';
  END IF;
  SELECT COUNT(*) INTO v_result_count FROM payrunemployees WHERE PayRunId IN (99,101);
  SELECT COUNT(*) INTO v_attendance_count FROM employee_monthly_attendance WHERE client_id=v_client;
  SELECT COUNT(*) INTO v_ess_count FROM authusers u JOIN tmp_nhidcl_employees e ON e.id=u.EmployeeId WHERE u.ClientId=v_client;
  IF v_result_count<>48 OR v_attendance_count<>549 OR v_ess_count<>296
      OR (SELECT COUNT(*) FROM excel_payslip_batches WHERE client_id=v_client)<>46
      OR (SELECT COUNT(*) FROM excel_payslip_originals WHERE client_id=v_client)<>50 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='NHIDCL saved payroll, attendance, ESS or workbook counts have changed. Review again.';
  END IF;
  IF EXISTS (SELECT 1 FROM payrunemployees p LEFT JOIN tmp_nhidcl_employees e ON e.id=p.EmployeeId
      WHERE p.PayRunId IN (99,101) AND (e.id IS NULL OR NOT (p.ClientId <=> v_client)
      OR COALESCE(p.PaymentStatus,'') NOT IN ('','Pending') OR p.PaymentDate IS NOT NULL)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='A payroll employee has a recorded payment or an unexpected owner.';
  END IF;
  IF EXISTS (SELECT 1 FROM payrunemployeelines l LEFT JOIN payrunemployees p ON p.Id=l.PayRunEmployeeId
     WHERE (l.PayRunId IN (99,101) OR p.PayRunId IN (99,101))
     AND (p.Id IS NULL OR NOT(l.PayRunId <=> p.PayRunId) OR NOT(l.EmployeeId <=> p.EmployeeId))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Payroll line ownership is inconsistent.';
  END IF;
  IF EXISTS (SELECT 1 FROM
       (SELECT EmployeeId FROM payroll_calculation_traces WHERE PayRunId IN (99,101)
        UNION ALL SELECT EmployeeId FROM payrun_step_logs WHERE PayRunId IN (99,101)
        UNION ALL SELECT EmployeeId FROM payroll_validation_issues WHERE PayRunId IN (99,101)) detail
       LEFT JOIN tmp_nhidcl_employees e ON e.id=detail.EmployeeId
       WHERE COALESCE(detail.EmployeeId,0)<>0 AND e.id IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='A saved payroll diagnostic references a different roster.';
  END IF;
  IF EXISTS (SELECT 1 FROM client_billing_invoices WHERE ClientId=v_client OR PayRunId IN (99,101)
            OR JSON_OVERLAPS(PayRunIdsJson,JSON_ARRAY(99,101,'99','101')))
     OR EXISTS (SELECT 1 FROM payrolladjustments WHERE PayRunId IN (99,101))
     OR EXISTS (SELECT 1 FROM ess_expense_claims WHERE PayrollRunId IN (99,101))
     OR EXISTS (SELECT 1 FROM payroll_reimbursement_queue WHERE PayrollRunId IN (99,101))
     OR EXISTS (SELECT 1 FROM tax_computation_snapshots WHERE pay_run_id IN (99,101) AND NOT(client_id <=> v_client))
     OR EXISTS (SELECT 1 FROM workflowinstances WHERE ResourceType IN ('PayRun','PayrollRun') AND ResourceId IN ('99','101'))
     OR EXISTS (SELECT 1 FROM ResourceStates WHERE ResourceType IN ('PayRun','PayrollRun') AND ResourceId IN ('99','101'))
     OR EXISTS (SELECT 1 FROM notification_queue WHERE
           (ResourceType IN ('PayRun','PayrollRun') AND ResourceId IN ('99','101'))
        OR (ResourceType='PayRunEmployee' AND ResourceId IN (SELECT CAST(id AS CHAR) FROM payrunemployees WHERE PayRunId IN (99,101)))
        OR (ResourceType='PayRunPayslip' AND SUBSTRING_INDEX(ResourceId,':',1) IN ('99','101'))) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='An invoice, payment, workflow, expense or delivery references these payroll records.';
  END IF;
  DELETE FROM payrunemployeelines WHERE PayRunId IN (99,101);
  DELETE FROM payrun_step_logs WHERE PayRunId IN (99,101);
  DELETE FROM payroll_calculation_traces WHERE PayRunId IN (99,101);
  DELETE FROM payroll_validation_issues WHERE PayRunId IN (99,101);
  DELETE FROM payroll_reconciliation_results WHERE PayRunId IN (99,101);
  DELETE FROM tax_computation_snapshots WHERE client_id=v_client AND pay_run_id IN (99,101);
  DELETE FROM payrunemployees WHERE ClientId=v_client AND PayRunId IN (99,101);
  DELETE FROM modulesettings WHERE client_id=v_client AND ModuleCode IN ('pcst.active:99','pcst.active:101','prfi:run:99','prfi:run:101');
  DELETE FROM payruns WHERE ClientId=v_client AND Id IN (99,101);

  -- Excel payslip workspace and its deliveries. The caller owns the transaction.
  IF v_client IS NULL OR v_client <> 42 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'NHIDCL Excel reset requires client 42.';
  END IF;

  DROP TEMPORARY TABLE IF EXISTS tmp_nhidcl_excel_files, tmp_nhidcl_excel_batches,
    tmp_nhidcl_excel_queue, tmp_nhidcl_excel_threads;
  CREATE TEMPORARY TABLE tmp_nhidcl_excel_batches (
    id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY
  ) ENGINE=InnoDB;
  INSERT INTO tmp_nhidcl_excel_batches
    SELECT id FROM excel_payslip_batches WHERE client_id=v_client
    UNION SELECT batch_id FROM excel_payslip_deletions WHERE client_id=v_client;
  CREATE TEMPORARY TABLE tmp_nhidcl_excel_queue (id BIGINT PRIMARY KEY) ENGINE=InnoDB;
  INSERT INTO tmp_nhidcl_excel_queue
    SELECT q.Id FROM notification_queue q
    JOIN tmp_nhidcl_excel_batches b ON BINARY b.id=BINARY SUBSTRING_INDEX(q.ResourceId,':',1)
    WHERE q.ClientId=v_client AND
      ((q.ResourceType='ExcelPayslipBatch' AND q.EventCode='EXCEL_PAYSLIP.SEND')
       OR (q.ResourceType='ExcelPayslipEmailRequest'
           AND q.EventCode IN ('EXCEL_PAYSLIP.EMAIL_REQUEST','EXCEL_PAYSLIP.EMAIL_REQUEST_PDF')));
  IF EXISTS (
    SELECT 1 FROM notification_queue q LEFT JOIN tmp_nhidcl_excel_queue t ON t.id=q.Id
    WHERE q.ClientId=v_client AND q.ResourceType IN ('ExcelPayslipBatch','ExcelPayslipEmailRequest')
      AND (t.id IS NULL OR q.Status NOT IN ('Sent','Failed','Cancelled','Canceled'))
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Review active or unattributed NHIDCL payslip mail before resetting.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tmp_nhidcl_excel_queue q WHERE
       EXISTS (SELECT 1 FROM notification_incoming_mail m WHERE m.QueueId=q.id AND NOT (m.ClientId <=> v_client))
    OR EXISTS (SELECT 1 FROM notification_queue_attachments a WHERE a.QueueId=q.id)
    OR EXISTS (SELECT 1 FROM communication_mailbox_queue_releases r WHERE q.id IN (r.QueueId,r.SourceQueueId))
    OR EXISTS (SELECT 1 FROM communication_mailbox_drafts d WHERE d.SentQueueId=q.id OR (d.SourceKind='Outgoing' AND d.SourceId=q.id))
    OR EXISTS (SELECT 1 FROM communication_mailbox_draft_files d WHERE d.SourceKind='Outgoing' AND d.SourceId=q.id)
    OR EXISTS (SELECT 1 FROM employee_communication_messages m WHERE m.EmailQueueId=q.id)
    OR EXISTS (SELECT 1 FROM employee_communication_recipients r WHERE r.EmailQueueId=q.id)
    OR EXISTS (SELECT 1 FROM recruitment_document_mail_deliveries r WHERE r.QueueId=q.id)
    OR EXISTS (SELECT 1 FROM recruitment_profile_batch_notification_deliveries r WHERE r.NotificationQueueId=q.id)
    OR EXISTS (SELECT 1 FROM recruitment_stage_action_executions r WHERE r.NotificationQueueId=q.id)
    OR EXISTS (SELECT 1 FROM recruitment_stage_action_notification_deliveries r WHERE r.NotificationQueueId=q.id)
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An NHIDCL payslip delivery is used by another workflow. Review before resetting.';
  END IF;
  CREATE TEMPORARY TABLE tmp_nhidcl_excel_threads (id BIGINT PRIMARY KEY) ENGINE=InnoDB;
  INSERT INTO tmp_nhidcl_excel_threads
    SELECT DISTINCT l.ThreadId FROM communication_mailbox_links l
    JOIN tmp_nhidcl_excel_queue q ON q.id=l.SourceId WHERE l.SourceKind='Outgoing';

  CREATE TEMPORARY TABLE tmp_nhidcl_excel_files (
    attachment_id BIGINT PRIMARY KEY, public_id CHAR(36) NOT NULL,
    storage_server_id BIGINT NOT NULL, server_code VARCHAR(80) NOT NULL, base_path VARCHAR(700) NOT NULL,
    storage_key VARCHAR(700) NOT NULL, file_size_bytes BIGINT NOT NULL, sha256_hash CHAR(64) NOT NULL
  ) ENGINE=InnoDB;
  INSERT INTO tmp_nhidcl_excel_files
    SELECT a.id,a.public_id,s.id,s.server_code,s.base_path,a.storage_key,a.file_size_bytes,a.sha256_hash
    FROM excel_payslip_originals o
    JOIN entity_attachments a ON a.id=o.attachment_id AND a.client_id=o.client_id
    JOIN attachment_storage_servers s ON s.id=a.storage_server_id
    WHERE o.client_id=v_client AND a.entity_type='EXCEL_PAYSLIP_ORIGINAL'
      AND s.server_code='API_LOCAL' AND s.storage_type='LocalFileSystem' AND a.file_size_bytes>0
      AND a.sha256_hash REGEXP '^[[:xdigit:]]{64}$' AND a.sha256_hash=o.sha256_hash
      AND REGEXP_LIKE(a.storage_key,'^client-42/excel_payslip_original/0/excel_workbook/2026/[a-f0-9]{32}[.]xlsx$','c');
  IF (SELECT COUNT(*) FROM tmp_nhidcl_excel_files)<>(SELECT COUNT(*) FROM excel_payslip_originals WHERE client_id=v_client)
    OR (SELECT COUNT(*) FROM excel_payslip_originals WHERE client_id=v_client)<>(SELECT COUNT(*) FROM entity_attachments WHERE client_id=v_client AND entity_type='EXCEL_PAYSLIP_ORIGINAL')
  THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An NHIDCL original file, owner, hash or storage location could not be verified.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM tmp_nhidcl_excel_files f WHERE
       EXISTS (SELECT 1 FROM excel_payslip_originals o WHERE o.attachment_id=f.attachment_id AND o.client_id<>v_client)
    OR EXISTS (SELECT 1 FROM entity_attachments a WHERE a.id<>f.attachment_id AND a.storage_server_id=f.storage_server_id AND LOWER(REPLACE(a.storage_key,CHAR(92),'/'))=LOWER(REPLACE(f.storage_key,CHAR(92),'/')))
    OR EXISTS (SELECT 1 FROM form_submission_attachments c WHERE c.AttachmentId=f.attachment_id OR c.AttachmentPublicId=f.public_id)
    OR EXISTS (SELECT 1 FROM notification_incoming_mail_attachments c WHERE c.EntityAttachmentId=f.attachment_id)
    OR EXISTS (SELECT 1 FROM notification_queue_attachments c WHERE c.EntityAttachmentId=f.attachment_id)
    OR EXISTS (SELECT 1 FROM employee_communication_message_attachments c WHERE c.EntityAttachmentId=f.attachment_id)
    OR EXISTS (SELECT 1 FROM recruitment_document_collection_files c WHERE c.AttachmentId=f.attachment_id)
    OR EXISTS (SELECT 1 FROM recruitment_document_mail_deliveries c WHERE JSON_CONTAINS(c.AttachmentIdsJson,CAST(f.attachment_id AS JSON)))
    OR EXISTS (SELECT 1 FROM recruitment_candidate_checklist_items c WHERE c.AttachmentPublicId=f.public_id)
    OR EXISTS (SELECT 1 FROM recruitment_candidate_resumes c WHERE c.AttachmentPublicId=f.public_id)
    OR EXISTS (SELECT 1 FROM recruitment_offers c WHERE c.OfferLetterAttachmentPublicId=f.public_id)
    OR EXISTS (SELECT 1 FROM recruitment_process_documents c WHERE c.AttachmentPublicId=f.public_id)
    OR EXISTS (SELECT 1 FROM recruitment_requisition_documents c WHERE c.AttachmentPublicId=f.public_id)
    OR EXISTS (SELECT 1 FROM attachment_audit_logs c WHERE c.attachment_id=f.attachment_id AND NOT (c.client_id <=> v_client))
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'An original workbook is shared. Resolve its other references before resetting.';
  END IF;

  -- Keep real inbox replies and bounces accessible in their existing threads.
  UPDATE notification_incoming_mail m JOIN tmp_nhidcl_excel_queue q ON q.id=m.QueueId
    SET m.QueueId=NULL WHERE m.ClientId=v_client;
  DELETE s FROM communication_mailbox_states s JOIN tmp_nhidcl_excel_queue q ON q.id=s.SourceId WHERE s.SourceKind='Outgoing';
  DELETE c FROM communication_mailbox_contexts c JOIN tmp_nhidcl_excel_queue q ON q.id=c.SourceId WHERE c.SourceKind='Outgoing';
  DELETE l FROM communication_mailbox_links l JOIN tmp_nhidcl_excel_queue q ON q.id=l.SourceId WHERE l.SourceKind='Outgoing';
  DELETE t FROM communication_mailbox_threads t JOIN tmp_nhidcl_excel_threads d ON d.id=t.Id
    WHERE NOT EXISTS (SELECT 1 FROM communication_mailbox_links l WHERE l.ThreadId=t.Id)
      AND NOT EXISTS (SELECT 1 FROM communication_mailbox_drafts b WHERE b.ThreadId=t.Id);
  DELETE l FROM notification_logs l JOIN tmp_nhidcl_excel_queue q ON q.id=l.QueueId;
  DELETE q FROM notification_queue q JOIN tmp_nhidcl_excel_queue t ON t.id=q.Id WHERE q.ClientId=v_client;

  DELETE FROM excel_payroll_setup_imports WHERE client_id=v_client;
  DELETE FROM excel_payslip_cleanup_actions WHERE client_id=v_client;
  DELETE FROM excel_payslip_batch_originals WHERE client_id=v_client;
  DELETE FROM excel_payslip_calculation_sources WHERE client_id=v_client;
  DELETE FROM excel_payslip_batches WHERE client_id=v_client;
  DELETE FROM excel_payslip_deletions WHERE client_id=v_client;
  DELETE FROM excel_payslip_originals WHERE client_id=v_client;
  DELETE t FROM attachment_access_tokens t JOIN tmp_nhidcl_excel_files f ON f.attachment_id=t.attachment_id;
  DELETE l FROM attachment_audit_logs l JOIN tmp_nhidcl_excel_files f ON f.attachment_id=l.attachment_id WHERE l.client_id=v_client;
  DELETE a FROM entity_attachments a JOIN tmp_nhidcl_excel_files f ON f.attachment_id=a.id
    WHERE a.client_id=v_client AND a.entity_type='EXCEL_PAYSLIP_ORIGINAL';
  DELETE FROM modulesettings WHERE client_id=v_client AND
    (ModuleCode REGEXP '^(excel_location_correction|excel_location_origin|manual_location_attendance|excel_payslip|excel_payslip_send|excel_payslip_mail):'
     OR ModuleCode REGEXP CONCAT('^xp_update_(review|receipt):',v_client,':'));
  -- After successful outer COMMIT the caller can return the verified file manifest from tmp_nhidcl_excel_files.

-- In the caller's SERIALIZABLE transaction, following the authorized payroll/Excel/document
-- cleanup. Requires v_client = 42 and the reviewed tmp_nhidcl_employees(id,code).
-- Any SIGNAL must reach the caller's EXIT handler (ROLLBACK; RESIGNAL).
BEGIN
    DECLARE expected_employees, expected_users, removed_users INT;
    DECLARE problem VARCHAR(128);
    DECLARE guard_failed BOOLEAN;
    IF v_client <> 42 OR v_client IS NULL
       OR NOT EXISTS (SELECT 1 FROM clients WHERE Id=v_client AND BINARY Code='NHIDCL')
       OR @@session.foreign_key_checks <> 1 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='NHIDCL client identity or foreign-key enforcement changed.';
    END IF;
    SELECT COUNT(*) INTO expected_employees FROM tmp_nhidcl_employees;
    IF expected_employees=0
       OR expected_employees<>(SELECT COUNT(*) FROM employees WHERE ClientId=v_client)
       OR expected_employees<>(SELECT COUNT(*) FROM employees e JOIN tmp_nhidcl_employees t
            ON t.id=e.Id AND BINARY t.code=BINARY e.EmployeeCode WHERE e.ClientId=v_client) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='The target roster no longer matches this client. Refresh the review.';
    END IF;
    SET guard_failed=EXISTS (SELECT 1 FROM employee_import_jobs WHERE ClientId=v_client AND State IN ('Queued','Processing'));
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM attendance_batch_jobs WHERE client_id=v_client AND active_scope_key IS NOT NULL);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM employee_identifier_corrections_staging s JOIN tmp_nhidcl_employees t
                  ON BINARY LOWER(TRIM(t.code))=BINARY LOWER(TRIM(s.employee_code)));
    IF guard_failed THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='An import, attendance job or unscoped identifier correction still targets this roster.';
    END IF;

    DROP TEMPORARY TABLE IF EXISTS tmp_nhidcl_ess, tmp_nhidcl_auth_history, tmp_nhidcl_forms;
    CREATE TEMPORARY TABLE tmp_nhidcl_ess (id INT PRIMARY KEY,retired_login VARCHAR(190) NOT NULL UNIQUE) ENGINE=InnoDB;
    CREATE TEMPORARY TABLE tmp_nhidcl_auth_history (id INT PRIMARY KEY) ENGINE=InnoDB;
    CREATE TEMPORARY TABLE tmp_nhidcl_forms (id BIGINT PRIMARY KEY) ENGINE=InnoDB;
    INSERT INTO tmp_nhidcl_ess
    SELECT u.Id,CONCAT('retired-nhidcl-42-',u.Id,'@invalid.invalid')
    FROM authusers u JOIN tmp_nhidcl_employees t ON t.id=u.EmployeeId WHERE u.ClientId=v_client;
    SELECT COUNT(*) INTO expected_users FROM tmp_nhidcl_ess;
    SET guard_failed=EXISTS (SELECT 1 FROM authusers u JOIN tmp_nhidcl_employees t ON t.id=u.EmployeeId WHERE NOT (u.ClientId <=> v_client));
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM authusers u JOIN tmp_nhidcl_employees t ON BINARY LOWER(TRIM(t.code))=BINARY LOWER(TRIM(u.Email))
                  WHERE NOT(u.EmployeeId <=> t.id) OR NOT(u.ClientId <=> v_client));
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM authusers u JOIN tmp_nhidcl_ess t ON BINARY t.retired_login=BINARY u.Email);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM authusers u JOIN tmp_nhidcl_ess t ON t.id=u.Id
                  WHERE NOT(u.ClientAccessMode <=> 'Legacy') OR EXISTS
                  (SELECT 1 FROM employees e WHERE e.Id<>u.EmployeeId AND
                   BINARY LOWER(TRIM(e.EmployeeCode))=BINARY LOWER(TRIM(u.Email))));
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM tmp_nhidcl_ess t WHERE NOT EXISTS
                  (SELECT 1 FROM authuserroles ur JOIN authroles r ON r.Id=ur.RoleId WHERE ur.UserId=t.id
                   AND BINARY r.Code='employee' AND r.IsSystem AND r.ClientId IS NULL));
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM authuserroles ur JOIN tmp_nhidcl_ess t ON t.id=ur.UserId
                  LEFT JOIN authroles r ON r.Id=ur.RoleId WHERE r.Id IS NULL OR BINARY r.Code<>'employee'
                  OR NOT (r.IsSystem <=> TRUE) OR r.ClientId IS NOT NULL);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM authuser_clients uc JOIN tmp_nhidcl_ess t ON t.id=uc.UserId WHERE uc.ClientId<>v_client);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM authuser_recruitment_locations ur JOIN tmp_nhidcl_ess t ON t.id=ur.UserId);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM employees e JOIN tmp_nhidcl_ess t ON t.id=e.ReportingManagerUserId);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM user_reporting_managers m JOIN tmp_nhidcl_ess t ON t.id=m.ReportingManagerUserId OR t.id=m.UserId);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM employees e JOIN tmp_nhidcl_employees t ON t.id=e.ReportingManagerId WHERE e.ClientId<>v_client);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM employee_it0001_org_assignment h JOIN tmp_nhidcl_ess t ON t.id=h.ReportingManagerUserId);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM auth_ess_activation_challenges ch JOIN tmp_nhidcl_employees t ON t.id=ch.EmployeeId
                  LEFT JOIN tmp_nhidcl_ess u ON u.id=ch.UserId
                  WHERE NOT(ch.ClientId <=> v_client) OR (ch.UserId IS NOT NULL AND u.id IS NULL));
    IF guard_failed THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='An ESS login has conflicting ownership, admin access or manager assignments. Review manually.';
    END IF;

    INSERT INTO tmp_nhidcl_forms
    SELECT s.Id FROM form_submissions s JOIN tmp_nhidcl_employees t ON t.id=s.EntityId
    WHERE s.ClientId=v_client AND s.EntityType='EMPLOYEE';
    SET guard_failed=EXISTS (SELECT 1 FROM form_submissions s JOIN tmp_nhidcl_forms f ON f.id=s.Id
               WHERE s.CandidateId IS NOT NULL OR s.ApplicationId IS NOT NULL OR s.ExternalSubjectId IS NOT NULL);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM form_submissions child JOIN tmp_nhidcl_forms f ON f.id=child.PreviousSubmissionId
                  LEFT JOIN tmp_nhidcl_employees t ON t.id=child.EntityId
                  WHERE child.ClientId<>v_client OR child.EntityType<>'EMPLOYEE' OR t.id IS NULL);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM form_public_sessions s JOIN tmp_nhidcl_forms f ON f.id=s.SubmissionId);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM recruitment_candidate_action_sessions s JOIN tmp_nhidcl_forms f ON f.id=s.FormSubmissionId);
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM entity_attachments a JOIN tmp_nhidcl_employees t ON t.id=a.entity_id
                  WHERE UPPER(a.entity_type)='EMPLOYEE');
    SET guard_failed=guard_failed OR EXISTS (SELECT 1 FROM form_submissions s JOIN tmp_nhidcl_employees t ON t.id=s.EntityId
                  WHERE s.EntityType='EMPLOYEE' AND s.ClientId<>v_client);
    IF guard_failed THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='An employee submission or attachment has an unresolved external owner.';
    END IF;
    DELETE x FROM form_submission_values x JOIN tmp_nhidcl_forms f ON f.id=x.SubmissionId;
    DELETE x FROM form_submission_lookup_values x JOIN tmp_nhidcl_forms f ON f.id=x.SubmissionId;
    DELETE x FROM form_submission_selected_options x JOIN tmp_nhidcl_forms f ON f.id=x.SubmissionId;
    DELETE x FROM form_submission_attachments x JOIN tmp_nhidcl_forms f ON f.id=x.SubmissionId;
    DELETE x FROM form_submission_events x JOIN tmp_nhidcl_forms f ON f.id=x.SubmissionId;
    UPDATE form_submissions s JOIN tmp_nhidcl_forms f ON f.id=s.Id SET s.PreviousSubmissionId=NULL;
    BEGIN
        DECLARE finished BOOLEAN DEFAULT FALSE;
        DECLARE tbl,col VARCHAR(64);
        DECLARE links CURSOR FOR
            SELECT table_name,column_name FROM information_schema.key_column_usage
            WHERE table_schema=DATABASE() AND referenced_table_schema=DATABASE()
              AND referenced_table_name='form_submissions' AND referenced_column_name='Id';
        DECLARE CONTINUE HANDLER FOR NOT FOUND SET finished=TRUE;
        OPEN links;
        form_links: LOOP
            FETCH links INTO tbl,col;
            IF finished THEN LEAVE form_links; END IF;
            SET @nhidcl_sql=CONCAT('SELECT EXISTS(SELECT 1 FROM `',REPLACE(tbl,'`','``'),
                '` r JOIN tmp_nhidcl_forms t ON t.id=r.`',REPLACE(col,'`','``'),'`) INTO @nhidcl_found');
            PREPARE nhidcl_form_ref FROM @nhidcl_sql;
            EXECUTE nhidcl_form_ref;
            DEALLOCATE PREPARE nhidcl_form_ref;
            IF @nhidcl_found THEN
                SET problem=LEFT(CONCAT('Remaining form reference: ',tbl,'.',col),128);
                SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT=problem;
            END IF;
        END LOOP;
        CLOSE links;
    END;
    DELETE s FROM form_submissions s JOIN tmp_nhidcl_forms f ON f.id=s.Id;

    -- Remove target employees from scopes; retain attendance, shift and location masters.
    DELETE m FROM attendance_group_employees m JOIN tmp_nhidcl_employees t ON t.id=m.employee_id
    JOIN attendance_groups g ON g.id=m.attendance_group_id WHERE g.client_id=v_client;
    DELETE m FROM attendance_geo_fence_rule_employees m JOIN tmp_nhidcl_employees t ON t.id=m.employee_id
    JOIN attendance_geo_fence_rules g ON g.id=m.geo_fence_rule_id WHERE g.client_id=v_client;
    DELETE r FROM attendance_batch_job_rows r JOIN tmp_nhidcl_employees t ON t.id=r.employee_id
    JOIN attendance_batch_jobs j ON j.job_id=r.job_id WHERE j.client_id=v_client;
    DELETE x FROM employee_payroll_location_allocations x JOIN tmp_nhidcl_employees t ON t.id=x.employee_id
    WHERE x.client_id=v_client;
    DELETE x FROM employee_payroll_location_assignments x JOIN tmp_nhidcl_employees t ON t.id=x.employee_id
    WHERE x.client_id=v_client;
    DELETE x FROM employee_monthly_attendance x JOIN tmp_nhidcl_employees t ON t.id=x.employee_id
    WHERE x.client_id=v_client;
    DELETE x FROM employee_daily_attendance x JOIN tmp_nhidcl_employees t ON t.id=x.employee_id
    WHERE x.client_id=v_client;
    DELETE x FROM employee_attendance_punches x JOIN tmp_nhidcl_employees t ON t.id=x.employee_id
    WHERE x.client_id=v_client;
    DELETE x FROM attendance_shift_assignments x JOIN tmp_nhidcl_employees t ON t.id=x.employee_id
    WHERE x.client_id=v_client;
    DELETE x FROM employee_leave_balances x JOIN tmp_nhidcl_employees t ON t.id=x.employee_id
    WHERE x.client_id=v_client;
    DELETE x FROM employee_tax_regime_selections x JOIN tmp_nhidcl_employees t ON t.id=x.employee_id
    WHERE x.client_id=v_client;
    DELETE x FROM employee_it0000_actions x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId
    WHERE x.ClientId=v_client;
    DELETE x FROM employee_it0001_org_assignment x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId
    WHERE x.ClientId=v_client;
    DELETE x FROM employee_it0002_personal_data x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId
    WHERE x.ClientId=v_client;
    DELETE x FROM employee_it0006_addresses x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId
    WHERE x.ClientId=v_client;
    DELETE x FROM employee_it0008_basic_pay x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId
    WHERE x.ClientId=v_client;
    DELETE x FROM employee_it0009_bank_details x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId
    WHERE x.ClientId=v_client;
    DELETE x FROM employee_infotype_records x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId
    WHERE x.ClientId=v_client;
    DELETE x FROM employee_salary_template_policies x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId
    WHERE x.ClientId=v_client;
    DELETE x FROM employee_leave_ledger x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId
    WHERE x.ClientId=v_client;
    DELETE x FROM employeesalarycomponents x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId;
    DELETE x FROM employeepaymentdetails x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId;
    DELETE x FROM employeepersonaldetails x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId;
    DELETE x FROM employee_profile_photos x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId;
    DELETE x FROM employee_audit_trail x JOIN tmp_nhidcl_employees t ON t.id=x.EmployeeId;
    DELETE FROM employee_import_jobs WHERE ClientId=v_client AND State IN ('Completed','Failed','CompletedWithErrors');

    -- Wipe only activation requests linked to these employees or their exact retired logins.
    IF EXISTS (SELECT 1 FROM auth_ess_activation_challenges ch JOIN tmp_nhidcl_ess u ON u.id=ch.UserId
               LEFT JOIN tmp_nhidcl_employees t ON t.id=ch.EmployeeId
               WHERE NOT(ch.ClientId <=> v_client) OR (ch.EmployeeId IS NOT NULL AND t.id IS NULL)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='An activation challenge references an unrelated employee. Review manually.';
    END IF;
    DELETE ch FROM auth_ess_activation_challenges ch JOIN tmp_nhidcl_employees t ON t.id=ch.EmployeeId WHERE ch.ClientId=v_client;
    DELETE ch FROM auth_ess_activation_challenges ch JOIN tmp_nhidcl_ess u ON u.id=ch.UserId WHERE ch.ClientId=v_client;
    DELETE ur FROM authuserroles ur JOIN tmp_nhidcl_ess u ON u.id=ur.UserId;
    DELETE uc FROM authuser_clients uc JOIN tmp_nhidcl_ess u ON u.id=uc.UserId WHERE uc.ClientId=v_client;
    UPDATE authsessions s JOIN tmp_nhidcl_ess u ON u.id=s.UserId
    SET s.RevokedAt=UTC_TIMESTAMP() WHERE s.RevokedAt IS NULL;
    UPDATE authusers u JOIN tmp_nhidcl_ess target ON target.id=u.Id
    SET u.IsActive=FALSE,u.EmployeeId=NULL,u.Email=target.retired_login,u.Mobile='',u.DisplayName='Retired employee login',
        u.PasswordHash='!disabled',u.MustChangePassword=TRUE
    WHERE u.ClientId=v_client;
    IF ROW_COUNT()<>expected_users THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='ESS account selection changed during the reset.';
    END IF;

    -- Check current-schema references as well as app-level ID columns lacking foreign keys.
    -- A new employee dependency rolls back. Historical actor references retain a disabled,
    -- unlinked account ID to preserve their audit evidence.
    BEGIN
        DECLARE finished BOOLEAN DEFAULT FALSE;
        DECLARE tbl,col,kind VARCHAR(64);
        DECLARE links CURSOR FOR
            SELECT c.table_name,c.column_name,
                   CASE WHEN LOWER(REPLACE(c.column_name,'_','')) REGEXP 'employeeid$'
                             OR c.column_name='ReportingManagerId' OR k.referenced_table_name='employees'
                        THEN 'employee' ELSE 'user' END ref_kind
            FROM information_schema.columns c
            JOIN information_schema.tables t ON t.table_schema=c.table_schema AND t.table_name=c.table_name AND t.table_type='BASE TABLE'
            LEFT JOIN information_schema.key_column_usage k ON k.table_schema=c.table_schema AND k.table_name=c.table_name
                AND k.column_name=c.column_name AND k.referenced_table_name IN ('employees','authusers') AND k.referenced_column_name='Id'
            WHERE c.table_schema=DATABASE() AND c.data_type IN ('tinyint','smallint','mediumint','int','bigint')
              AND ((LOWER(REPLACE(c.column_name,'_','')) REGEXP '(employeeid|userid)$' AND
                    LOWER(REPLACE(c.column_name,'_',''))<>'payrunemployeeid') OR c.column_name='ReportingManagerId'
                  OR LOWER(REPLACE(c.column_name,'_','')) IN ('createdby','updatedby','modifiedby','approvedby','assignedby','actorid','reviewedby','changedby','cancelledby','uploadedby','calculatedby')
                  OR k.referenced_table_name IS NOT NULL)
            ORDER BY c.table_name,c.column_name;
        DECLARE CONTINUE HANDLER FOR NOT FOUND SET finished=TRUE;
        OPEN links;
        lookup_links: LOOP
            FETCH links INTO tbl,col,kind;
            IF finished THEN LEAVE lookup_links; END IF;
            SET @nhidcl_source=CONCAT('`',REPLACE(tbl,'`','``'),'`');
            SET @nhidcl_column=CONCAT('r.`',REPLACE(col,'`','``'),'`');
            IF kind='employee' THEN
                SET @nhidcl_sql=CONCAT('SELECT EXISTS(SELECT 1 FROM ',@nhidcl_source,
                    ' r JOIN tmp_nhidcl_employees t ON t.id=',@nhidcl_column,
                    IF(tbl='employees' AND col='ReportingManagerId',' WHERE r.ClientId<>42',''),') INTO @nhidcl_found');
                PREPARE nhidcl_master_ref FROM @nhidcl_sql;
                EXECUTE nhidcl_master_ref;
                DEALLOCATE PREPARE nhidcl_master_ref;
                IF @nhidcl_found THEN
                    SET problem=LEFT(CONCAT('Remaining employee reference: ',tbl,'.',col),128);
                    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT=problem;
                END IF;
            ELSE
                SET @nhidcl_sql=CONCAT('INSERT IGNORE INTO tmp_nhidcl_auth_history(id) SELECT DISTINCT x.id FROM ',
                    @nhidcl_source,' r JOIN tmp_nhidcl_ess x ON x.id=',@nhidcl_column);
                PREPARE nhidcl_master_ref FROM @nhidcl_sql;
                EXECUTE nhidcl_master_ref;
                DEALLOCATE PREPARE nhidcl_master_ref;
            END IF;
        END LOOP;
        CLOSE links;
    END;
    DELETE u FROM authusers u JOIN tmp_nhidcl_ess target ON target.id=u.Id
    LEFT JOIN tmp_nhidcl_auth_history retained ON retained.id=u.Id
    WHERE retained.id IS NULL AND u.ClientId=v_client AND u.EmployeeId IS NULL AND u.IsActive=FALSE
        AND BINARY u.Email=BINARY target.retired_login;
    SET removed_users=ROW_COUNT();
    IF removed_users<>expected_users-(SELECT COUNT(*) FROM tmp_nhidcl_auth_history) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='ESS account removal did not match the verified reference counts.';
    END IF;
    DELETE e FROM employees e JOIN tmp_nhidcl_employees t ON t.id=e.Id WHERE e.ClientId=v_client;
    IF ROW_COUNT()<>expected_employees OR EXISTS(SELECT 1 FROM employees WHERE ClientId=v_client) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='The number of deleted employees did not match the reviewed roster.';
    END IF;
END;

  IF EXISTS (SELECT 1 FROM employee_monthly_attendance WHERE client_id=v_client)
      OR EXISTS (SELECT 1 FROM excel_payslip_originals WHERE client_id=v_client)
      OR EXISTS (SELECT 1 FROM excel_payslip_batches WHERE client_id=v_client)
      OR EXISTS (SELECT 1 FROM payruns WHERE ClientId=v_client)
      OR NOT EXISTS (SELECT 1 FROM salarystructures WHERE Id=861098011511874 AND ClientId=v_client)
      OR (SELECT COUNT(*) FROM tmp_nhidcl_excel_files)<>50 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='Final scope check failed. All NHIDCL changes were rolled back.';
  END IF;
  COMMIT;
  SET SESSION sql_safe_updates=v_safe_updates;
  DO RELEASE_LOCK(v_lock_name_99);
  DO RELEASE_LOCK(v_lock_name_101);
  SELECT 'Committed' AS reset_status,'NHIDCL' AS client_code,v_roster_count AS employees_deleted,
         v_attendance_count AS monthly_attendance_deleted,v_ess_count AS old_ess_logins_closed,
         v_result_count AS payroll_employee_results_deleted;
  SELECT JSON_ARRAYAGG(JSON_OBJECT('serverCode',server_code,'storageKey',storage_key,
        'sizeBytes',file_size_bytes,'sha256',sha256_hash)) AS original_file_manifest
    FROM tmp_nhidcl_excel_files;
END$$
DELIMITER ;
CALL reset_nhidcl_employee_roster_20261207();
DROP PROCEDURE IF EXISTS reset_nhidcl_employee_roster_20261207;
