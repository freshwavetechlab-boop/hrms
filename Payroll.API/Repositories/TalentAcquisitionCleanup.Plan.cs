namespace Payroll.API.Repositories;

// The browser can choose a client, never a table, filter or storage path.
// Keep children before parents. The same predicates drive review and deletion.
public sealed partial class TalentAcquisitionCleanup
{
    internal sealed record Step(string Table, string Filter, string Label = "Related records", string Identity = "Id")
    {
        internal string CountSql(int index) => $"""
            SELECT {index} AS StepIndex, COUNT(*) AS Total,
                   HEX(BIT_XOR(UNHEX(SHA2(CONCAT_WS('#',{Identity}),256)))) AS Fingerprint
            FROM `{Table}` WHERE {Filter}
            """;
        internal string DeleteSql => $"DELETE FROM `{Table}` WHERE {Filter}";
    }

    private const string ClientRows = "ClientId=@ClientId";
    private const string Candidates = "SELECT Id FROM recruitment_candidates WHERE ClientId=@ClientId";
    private const string Applications = "SELECT Id FROM recruitment_candidate_applications WHERE ClientId=@ClientId";
    private const string Positions = "SELECT Id FROM recruitment_open_positions WHERE ClientId=@ClientId";
    private const string Posts = "SELECT Id FROM recruitment_job_postings WHERE ClientId=@ClientId";
    private const string Offers = "SELECT Id FROM recruitment_offers WHERE ClientId=@ClientId";
    private const string Cases = "SELECT Id FROM recruitment_position_pipeline_instances WHERE ClientId=@ClientId";
    private const string Processes = "SELECT Id FROM recruitment_process_documents WHERE ClientId=@ClientId";
    private const string Requests = "SELECT Id FROM recruitment_document_collection_requests WHERE ClientId=@ClientId";
    private const string Hiring = "SELECT Id FROM recruitment_requisitions WHERE ClientId=@ClientId";
    private const string ApplicationRows = $"ApplicationId IN ({Applications})";
    private const string CandidateRows = $"CandidateId IN ({Candidates})";
    private const string PositionRows = $"PositionId IN ({Positions})";
    private const string Interviews = $"({ApplicationRows} OR (IsStandalone=1 AND DirectClientId=@ClientId AND COALESCE(ApplicationId,0)=0))";
    private const string InterviewRows = $"InterviewId IN (SELECT Id FROM recruitment_interviews WHERE {Interviews})";
    private const string Journeys = $"PositionPipelineInstanceId IN ({Cases})";
    private const string Submissions = """
        SELECT s.Id FROM form_submissions s
        JOIN form_versions v ON v.Id=s.FormVersionId JOIN form_definitions f ON f.Id=v.FormDefinitionId
        WHERE s.ClientId=@ClientId AND f.ModuleCode='RECRUITMENT'
        """;
    private const string SubmissionRows = $"SubmissionId IN ({Submissions})";
    private const string PublicSessions = $"(PostingId IN ({Posts}) OR {SubmissionRows})";
    private const string Mail = """
        ClientId=@ClientId AND (ResourceType LIKE 'Recruitment%' OR LEFT(EventCode,12)='RECRUITMENT_')
        """;
    private const string Queue = $"SELECT Id FROM notification_queue WHERE {Mail}";
    private const string ApplicantFiles = """
        client_id=@ClientId AND entity_type IN ('CANDIDATE','FORM_SUBMISSION','RECRUITMENT_WORK_ORDER',
            'RECRUITMENT_REQUISITION','RECRUITMENT_JOB_DESCRIPTION','RECRUITMENT_PROCESS_DOCUMENT','RECRUITMENT_PROCESS_SUPPORT')
        AND field_configuration_id IN (SELECT id FROM attachment_field_configurations
            WHERE module_code='RECRUITMENT' AND client_id IN (0,@ClientId))
        """;
    // Use client + recruitment field, including retired versions whose parent is already gone.
    private const string FileIds = $"SELECT id FROM entity_attachments WHERE {ApplicantFiles}";
    private const string Portal = $"""
        ClientId=@ClientId AND (CandidateId IS NULL OR CandidateId IN ({Candidates}))
        AND NOT EXISTS(SELECT 1 FROM form_submissions s WHERE s.ExternalSubjectId=external_portal_subjects.Id AND s.Id NOT IN ({Submissions}))
        AND NOT EXISTS(SELECT 1 FROM form_public_sessions s WHERE s.ExternalSubjectId=external_portal_subjects.Id
            AND NOT COALESCE({PublicSessions},FALSE))
        AND NOT EXISTS(SELECT 1 FROM form_submission_events e WHERE e.ExternalSubjectId=external_portal_subjects.Id AND e.SubmissionId NOT IN ({Submissions}))
        AND NOT EXISTS(SELECT 1 FROM recruitment_candidate_tracking_sessions t WHERE t.ExternalSubjectId=external_portal_subjects.Id AND t.ClientId<>@ClientId)
        """;
    private const string Workflows = $"""
        (ResourceType IN ('RecruitmentOffer','RecruitmentFinalOffer') AND ResourceId IN
            (SELECT CAST(Id AS CHAR) FROM recruitment_offers WHERE ClientId=@ClientId))
        OR (ResourceType IN ('RecruitmentRequisition','RecruitmentBudget') AND ResourceId IN
            (SELECT CAST(Id AS CHAR) FROM recruitment_requisitions WHERE ClientId=@ClientId))
        OR (ResourceType='RecruitmentJobDescription' AND ResourceId IN
            (SELECT CAST(Id AS CHAR) FROM recruitment_job_description_versions WHERE ClientId=@ClientId))
        OR (ResourceType='RecruitmentPipelineTransition' AND (
            Id IN (SELECT WorkflowInstanceId FROM recruitment_pipeline_transition_requests WHERE {ApplicationRows})
            OR Id IN (SELECT WorkflowInstanceId FROM recruitment_process_documents WHERE ClientId=@ClientId)
            OR Id IN (SELECT WorkflowInstanceId FROM recruitment_hiring_case_advance_requests WHERE HiringCaseId IN ({Cases}))
            OR ResourceId IN (SELECT CONCAT('HIRING_CASE:',Id) FROM recruitment_hiring_case_advance_requests WHERE HiringCaseId IN ({Cases}))))
        OR (ResourceType='RecruitmentPipelineStageAction' AND Id IN
            (SELECT WorkflowInstanceId FROM recruitment_stage_action_executions WHERE {ApplicationRows}))
        OR (ResourceType LIKE 'Recruitment%' AND Id IN
            (SELECT BudgetApprovalWorkflowInstanceId FROM recruitment_requisitions WHERE ClientId=@ClientId))
        """;
    private const string WorkflowRows = $"InstanceId IN (SELECT Id FROM workflowinstances WHERE {Workflows})";
    private const string HiringMail = $"""
        (EventKey LIKE 'OFFER_%' AND SUBSTRING_INDEX(SUBSTRING_INDEX(EventKey,':',2),':',-1)
            IN (SELECT CAST(Id AS CHAR) FROM recruitment_offers WHERE ClientId=@ClientId))
        OR (EventKey LIKE 'MOM_SIGNED:%' AND SUBSTRING_INDEX(SUBSTRING_INDEX(EventKey,':',2),':',-1)
            IN (SELECT CAST(Id AS CHAR) FROM recruitment_process_documents WHERE ClientId=@ClientId))
        OR EventKey IN (SELECT CONCAT('HIRING_STAGE:',Id) FROM recruitment_position_stage_events WHERE {Journeys})
        """;
    private const string BusinessAudit = $"""
        (EntityType IN ('RecruitmentCandidate','Candidate') AND EntityId IN ({Candidates}))
        OR (EntityType IN ('RecruitmentApplication','RecruitmentCandidateApplication','Application') AND EntityId IN ({Applications}))
        OR (EntityType IN ('RecruitmentOffer','Offer') AND EntityId IN ({Offers}))
        OR (EntityType='RecruitmentInterview' AND EntityId IN (SELECT Id FROM recruitment_interviews WHERE {Interviews}))
        OR (EntityType='RecruitmentDocumentCollection' AND EntityId IN ({Requests}))
        OR (EntityType='RecruitmentRequisition' AND EntityId IN ({Hiring}))
        OR (EntityType='RecruitmentOpenPosition' AND EntityId IN ({Positions}))
        OR (EntityType='RecruitmentJobPosting' AND EntityId IN ({Posts}))
        """;

    internal static readonly Step[] Steps =
    [
        new("attachment_access_tokens", $"attachment_id IN ({FileIds})"),
        new("recruitment_audit", BusinessAudit),
        new("person_activity_events", "ClientId=@ClientId AND ModuleCode='RECRUITMENT'"),
        new("recruitment_lifecycle_notification_deliveries", HiringMail),
        new("workflowhistory", WorkflowRows),
        new("workflowtasks", WorkflowRows),
        new("workflowinstances", Workflows, "Approval workflows"),
        new("recruitment_candidate_action_decisions", ApplicationRows),
        new("recruitment_stage_action_notification_deliveries", $"StageActionExecutionId IN (SELECT Id FROM recruitment_stage_action_executions WHERE {ApplicationRows})"),
        new("recruitment_stage_action_executions", ApplicationRows),
        new("recruitment_candidate_action_sessions", ClientRows),
        new("recruitment_pipeline_transition_requests", ApplicationRows),
        new("recruitment_stage_events", $"StageInstanceId IN (SELECT Id FROM recruitment_application_stage_instances WHERE {ApplicationRows})"),
        new("recruitment_stage_pause_periods", $"StageInstanceId IN (SELECT Id FROM recruitment_application_stage_instances WHERE {ApplicationRows})"),
        new("recruitment_application_stage_instances", ApplicationRows),
        new("recruitment_application_pipeline_instances", ApplicationRows),
        new("form_submission_attachments", SubmissionRows),
        new("form_submission_selected_options", SubmissionRows, Identity: "SubmissionId,FieldId,OptionId"),
        new("form_submission_lookup_values", SubmissionRows),
        new("form_submission_values", SubmissionRows),
        new("form_submission_events", SubmissionRows),
        new("form_public_sessions", PublicSessions),
        new("form_public_verification_challenges", "ClientId=@ClientId AND NOT EXISTS(SELECT 1 FROM recruitment_job_postings p WHERE p.Id=form_public_verification_challenges.PostingId AND p.ClientId<>@ClientId)"),
        new("form_submissions", "ClientId=@ClientId AND FormVersionId IN (SELECT v.Id FROM form_versions v JOIN form_definitions f ON f.Id=v.FormDefinitionId WHERE f.ModuleCode='RECRUITMENT')", "Application form submissions"),
        new("recruitment_candidate_tracking_sessions", ClientRows),
        new("external_portal_subjects", Portal, "Candidate portal identities"),
        new("recruitment_document_collection_files", $"RequestId IN ({Requests})", Identity: "RequestId,AttachmentId"),
        new("recruitment_document_collection_requests", ClientRows, "Document links"),
        new("recruitment_document_mail_deliveries", ClientRows),
        new("recruitment_document_mail_jobs", ClientRows),
        new("employee_communication_drafts", "ClientId=@ClientId AND Id IN (SELECT DraftId FROM recruitment_offer_mail_drafts WHERE ClientId=@ClientId)"),
        new("recruitment_offer_mail_drafts", ClientRows, Identity: "DraftId"),
        new("communication_mailbox_contexts", "ClientId=@ClientId AND ContextType IN ('Offer','Roster')", Identity: "SourceId,SourceKind,ContextType,ContextId"),
        new("communication_mailbox_queue_releases", $"QueueId IN ({Queue})", Identity: "QueueId"),
        new("communication_mailbox_states", $"SourceKind='Outgoing' AND SourceId IN ({Queue})", Identity: "UserId,SourceId"),
        new("communication_mailbox_links", $"SourceKind='Outgoing' AND SourceId IN ({Queue})", Identity: "SourceId"),
        new("notification_logs", $"QueueId IN ({Queue})"),
        new("notification_queue_attachments", $"QueueId IN ({Queue})"),
        new("notification_queue", Mail, "Recruitment emails", "Id,Status"),
        new("recruitment_document_roster_audit", ClientRows),
        new("recruitment_document_roster_jds", ClientRows, Identity: "RosterId"),
        new("recruitment_document_offer_render_inputs", ClientRows, Identity: "ReleaseId,SetupHash"),
        new("recruitment_document_roster_releases", ClientRows, "Issued roster PDFs", "Id,HasSignature"),
        new("recruitment_document_offer_render_setups", ClientRows, "Saved PDF data", "SetupHash"),
        new("recruitment_document_roster", ClientRows, "Offer list profiles", "Id,EmployeeId"),
        new("recruitment_roster_jd_hiring_drafts", ClientRows, Identity: "TitleKey,WorkLocationKey"),
        new("recruitment_simple_job_descriptions", ClientRows),
        new("recruitment_profile_batch_notification_deliveries", "BatchId IN (SELECT Id FROM recruitment_profile_submission_batches WHERE ClientId=@ClientId)"),
        new("recruitment_profile_submission_batch_items", "BatchId IN (SELECT Id FROM recruitment_profile_submission_batches WHERE ClientId=@ClientId)"),
        new("recruitment_profile_submission_batches", ClientRows),
        new("recruitment_process_document_signatures", ClientRows),
        new("recruitment_process_documents", ClientRows, "Process documents", "Id,Status"),
        new("recruitment_interview_feedback_competency_scores", $"InterviewFeedbackId IN (SELECT Id FROM recruitment_interview_feedback WHERE {InterviewRows})"),
        new("recruitment_interview_feedback", InterviewRows),
        new("recruitment_interview_panel_members", InterviewRows),
        new("recruitment_interviews", Interviews, "Interviews", "Id,Status"),
        new("recruitment_application_score_components", ScoreRows),
        new("recruitment_application_score_evidence", ScoreRows),
        new("recruitment_application_score_skill_matches", ScoreRows),
        new("recruitment_application_score_position_snapshots", ScoreRows),
        new("recruitment_application_scores", ApplicationRows, "ATS scores"),
        new("recruitment_ats_scoring_jobs", ApplicationRows),
        new("recruitment_application_stage_history", ApplicationRows),
        new("recruitment_candidate_checklist_items", ApplicationRows),
        new("recruitment_sla_adjustments", ClientRows),
        new("recruitment_offers", ClientRows, "Offers", "Id,Status,OfferLetterAttachmentPublicId"),
        new("recruitment_employee_referrals", PositionRows),
        new("recruitment_referral_campaigns", PositionRows),
        new("recruitment_candidate_applications", ClientRows, "Applications", "Id,CandidateId,CurrentStage,JoinedEmployeeId"),
        new("recruitment_resume_parser_runs", ResumeRows),
        new("recruitment_resume_parse_facts", ResumeRows),
        new("recruitment_resume_sections", ResumeRows),
        new("recruitment_resume_skills", ResumeRows),
        new("recruitment_candidate_resumes", CandidateRows, "Résumés"),
        new("recruitment_candidate_skills", CandidateRows),
        new("recruitment_candidate_education", CandidateRows),
        new("recruitment_candidate_experience", CandidateRows),
        new("recruitment_candidate_certifications", CandidateRows),
        new("recruitment_candidates", ClientRows, "Candidate profiles", "Id,EmployeeId"),
        new("recruitment_hiring_case_advance_requests", $"HiringCaseId IN ({Cases})"),
        new("recruitment_position_stage_pause_periods", $"PositionStageInstanceId IN (SELECT Id FROM recruitment_position_stage_instances WHERE {Journeys})"),
        new("recruitment_position_stage_events", Journeys),
        new("recruitment_position_stage_instances", Journeys),
        new("recruitment_position_pipeline_instances", ClientRows, "Hiring cases"),
        new("recruitment_position_pipeline_assignments", PositionRows, "Job pipeline assignments"),
        new("recruitment_job_postings", ClientRows, "Job postings", "Id,Status"),
        new("recruitment_jd_benefits", JdRows),
        new("recruitment_jd_certification_requirements", JdRows),
        new("recruitment_jd_language_requirements", JdRows),
        new("recruitment_jd_qualification_requirements", JdRows),
        new("recruitment_jd_responsibilities", JdRows),
        new("recruitment_jd_skill_requirements", JdRows),
        new("recruitment_job_description_versions", ClientRows, "Job descriptions"),
        new("recruitment_position_timeline", PositionRows),
        new("recruitment_position_notes", PositionRows),
        new("recruitment_position_checklist", PositionRows),
        new("recruitment_recruiter_assignments", PositionRows),
        new("recruitment_partner_assignments", PositionRows),
        new("recruitment_job_publications", PositionRows),
        new("recruitment_work_order_lines", "WorkOrderId IN (SELECT Id FROM recruitment_work_orders WHERE ClientId=@ClientId)"),
        new("recruitment_work_orders", ClientRows, "Work orders"),
        new("recruitment_open_positions", ClientRows, "Open positions"),
        new("recruitment_requisition_documents", $"RequisitionId IN ({Hiring})"),
        new("recruitment_requisitions", ClientRows, "Hiring needs"),
        new("recruitment_number_sequences", "ClientId=@ClientId AND (SeriesCode IN ('POS','APP','OFF','CAN') OR SeriesCode REGEXP '^RFR-[0-9]{4}$')", "Number series to restart", "Id,SeriesCode,LastNumber")
    ];

    private const string ScoreRows = $"ApplicationScoreId IN (SELECT Id FROM recruitment_application_scores WHERE {ApplicationRows})";
    private const string ResumeRows = $"ResumeId IN (SELECT Id FROM recruitment_candidate_resumes WHERE {CandidateRows})";
    private const string JdRows = "JobDescriptionVersionId IN (SELECT Id FROM recruitment_job_description_versions WHERE ClientId=@ClientId)";
}
