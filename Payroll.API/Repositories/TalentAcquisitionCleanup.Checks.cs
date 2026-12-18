namespace Payroll.API.Repositories;

public sealed partial class TalentAcquisitionCleanup
{
    // A reset is all-or-nothing for business records. Do not cascade into shared
    // identities, another client's applications, or employee and signed documents.
    private const string BlockerSql = $"""
        SELECT 'An employee is linked to this recruitment data. Their documents and offer must be kept.' AS Problem
        WHERE EXISTS(SELECT 1 FROM recruitment_candidates WHERE ClientId=@ClientId AND (EmployeeId>0 OR ProfileStatus='Joined'))
           OR EXISTS(SELECT 1 FROM recruitment_candidate_applications WHERE ClientId=@ClientId AND (JoinedEmployeeId>0 OR CurrentStage='Joined'))
           OR EXISTS(SELECT 1 FROM recruitment_document_roster WHERE ClientId=@ClientId AND EmployeeId>0)
           OR EXISTS(SELECT 1 FROM recruitment_offers WHERE ClientId=@ClientId AND Status='Accepted')
        UNION ALL SELECT 'Signed documents are linked to this client. Review them before resetting recruitment.'
        WHERE EXISTS(SELECT 1 FROM recruitment_process_document_signatures WHERE ClientId=@ClientId)
           OR EXISTS(SELECT 1 FROM recruitment_document_roster_releases WHERE ClientId=@ClientId AND HasSignature=1)
           OR EXISTS(SELECT 1 FROM workflowinstances WHERE ResourceType='RecruitmentFinalOffer'
                AND Status='Approved' AND ResourceId IN (SELECT CAST(Id AS CHAR) FROM recruitment_offers WHERE ClientId=@ClientId))
        UNION ALL SELECT 'Recruitment emails or scoring are being processed. Wait for them to finish, then refresh.'
        WHERE EXISTS(SELECT 1 FROM notification_queue WHERE {Mail} AND Status IN ('Processing','Sending'))
           OR EXISTS(SELECT 1 FROM recruitment_ats_scoring_jobs WHERE {ApplicationRows} AND Status IN ('Running','Processing'))
           OR EXISTS(SELECT 1 FROM recruitment_stage_action_executions WHERE {ApplicationRows} AND Status IN ('Running','Processing'))
           OR EXISTS(SELECT 1 FROM recruitment_lifecycle_notification_deliveries WHERE ({HiringMail}) AND Status='Reserved')
        UNION ALL SELECT 'A profile, job or application is shared with another client. Review the links first.'
        WHERE EXISTS(SELECT 1 FROM recruitment_candidate_applications a
                JOIN recruitment_open_positions p ON p.Id=a.PositionId WHERE p.ClientId<>a.ClientId AND @ClientId IN (p.ClientId,a.ClientId))
           OR EXISTS(SELECT 1 FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId
                WHERE o.ClientId<>a.ClientId AND @ClientId IN (o.ClientId,a.ClientId))
           OR EXISTS(SELECT 1 FROM recruitment_candidate_applications a JOIN recruitment_candidates c ON c.Id=a.CandidateId
                WHERE a.ClientId<>c.ClientId AND @ClientId IN (c.ClientId,a.ClientId))
           OR EXISTS(SELECT 1 FROM recruitment_document_roster r JOIN recruitment_candidates c ON c.Id=r.CandidateId
                WHERE r.ClientId<>c.ClientId AND @ClientId IN (c.ClientId,r.ClientId))
           OR EXISTS(SELECT 1 FROM recruitment_candidates WHERE ClientId<>@ClientId AND DuplicateOfCandidateId IN ({Candidates}))
           OR EXISTS(SELECT 1 FROM recruitment_job_postings WHERE ClientId<>@ClientId AND PositionId IN ({Positions}))
           OR EXISTS(SELECT 1 FROM recruitment_document_collection_requests WHERE ClientId<>@ClientId AND {CandidateRows})
           OR EXISTS(SELECT 1 FROM recruitment_candidate_action_sessions WHERE ClientId<>@ClientId AND ({CandidateRows} OR {ApplicationRows}))
           OR EXISTS(SELECT 1 FROM recruitment_interviews WHERE DirectClientId>0 AND DirectClientId<>@ClientId AND {ApplicationRows})
           OR EXISTS(SELECT 1 FROM form_submissions WHERE ({CandidateRows} OR {ApplicationRows}) AND Id NOT IN ({Submissions}))
           OR EXISTS(SELECT 1 FROM external_portal_subjects WHERE ClientId<>@ClientId AND {CandidateRows})
           OR EXISTS(SELECT 1 FROM form_public_sessions WHERE PostingId IN ({Posts}) AND SubmissionId IS NOT NULL AND SubmissionId NOT IN ({Submissions}))
        UNION ALL SELECT 'Some documents are also used by another record or mailbox. Review those files first.'
        WHERE EXISTS(SELECT 1 FROM employee_communication_message_attachments WHERE EntityAttachmentId IN ({FileIds}))
           OR EXISTS(SELECT 1 FROM notification_incoming_mail_attachments WHERE EntityAttachmentId IN ({FileIds}))
           OR EXISTS(SELECT 1 FROM notification_queue_attachments WHERE EntityAttachmentId IN ({FileIds}) AND QueueId NOT IN ({Queue}))
           OR EXISTS(SELECT 1 FROM form_submission_attachments WHERE AttachmentId IN ({FileIds}) AND SubmissionId NOT IN ({Submissions}))
           OR EXISTS(SELECT 1 FROM recruitment_document_collection_files WHERE AttachmentId IN ({FileIds}) AND RequestId NOT IN ({Requests}))
           OR EXISTS(SELECT 1 FROM entity_attachments f JOIN entity_attachments other
                ON other.storage_key=f.storage_key AND other.id<>f.id AND other.storage_server_id=f.storage_server_id
                WHERE f.id IN ({FileIds}) AND other.id NOT IN ({FileIds}))
           OR EXISTS(SELECT 1 FROM entity_attachments f WHERE f.client_id<>@ClientId
                AND f.storage_key LIKE CONCAT('generated-final-offer/v1/',@ClientId,'/%'))
           OR EXISTS(SELECT 1 FROM entity_attachments f JOIN recruitment_candidate_resumes r ON r.AttachmentPublicId=f.public_id
                WHERE f.id IN ({FileIds}) AND r.CandidateId NOT IN ({Candidates}))
           OR EXISTS(SELECT 1 FROM entity_attachments f JOIN recruitment_offers o ON o.OfferLetterAttachmentPublicId=f.public_id
                WHERE f.id IN ({FileIds}) AND o.ClientId<>@ClientId)
        """;
}
