using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    private static Task<RosterMailQueue?> PreviousRosterMailAsync(MySqlConnection db,MySqlTransaction tx,int clientId,string key)=>
        db.QueryFirstOrDefaultAsync<RosterMailQueue>("""
SELECT q.*,(SELECT MAX(l.CreatedAt) FROM notification_logs l WHERE l.QueueId=q.Id AND l.Status='Sent') LastSentAt,
 EXISTS(
   SELECT 1 FROM recruitment_document_mail_deliveries earlier
   JOIN notification_queue previous ON previous.Id=earlier.QueueId AND previous.ClientId=earlier.ClientId
   WHERE earlier.ClientId=d.ClientId AND earlier.DeliveryKey=d.DeliveryKey AND earlier.Id<d.Id
   AND (previous.SentAt IS NOT NULL OR previous.Status='Sent'
        OR EXISTS(SELECT 1 FROM notification_logs l WHERE l.QueueId=previous.Id AND l.Status='Sent'))
 ) EarlierAttemptAccepted
FROM recruitment_document_mail_deliveries d LEFT JOIN notification_queue q ON q.Id=d.QueueId AND q.ClientId=d.ClientId
WHERE d.ClientId=@ClientId AND d.DeliveryKey=@Key ORDER BY d.Id DESC LIMIT 1
""",new{ClientId=clientId,Key=key},tx);

    private static Task<RosterResendHistory> ReadRosterResendHistoryAsync(MySqlConnection db, MySqlTransaction tx, int clientId, long rosterId) =>
        db.QuerySingleAsync<RosterResendHistory>("""
SELECT
 COALESCE(MAX(CASE WHEN q.SentAt IS NOT NULL OR q.Status='Sent'
   OR EXISTS(SELECT 1 FROM notification_logs l WHERE l.QueueId=q.Id AND l.Status='Sent') THEN 1 ELSE 0 END),0) Accepted,
 COALESCE(MAX(CASE WHEN q.Status IN @PendingStatuses THEN 1 ELSE 0 END),0) Pending
FROM recruitment_document_mail_deliveries d
JOIN notification_queue q ON q.Id=d.QueueId AND q.ClientId=d.ClientId
 AND q.ResourceType='RecruitmentRosterOffer' AND q.EventCode=@EventCode AND q.ResourceId=CAST(d.Id AS CHAR)
WHERE d.ClientId=@ClientId AND d.RosterId=@RosterId
""",new{ClientId=clientId,RosterId=rosterId,EventCode=NotificationRepository.RosterOfferEvent,
            PendingStatuses=PendingRosterOfferStatuses}, tx);

    private static readonly string[] PendingRosterOfferStatuses = [NotificationRepository.RosterOfferPending,NotificationRepository.RosterOfferRetry,"Processing","Sending"];

    private sealed class RosterResendHistory
    {
        public bool Accepted { get; set; }
        public bool Pending { get; set; }
    }

    private static Task<bool> HasPendingEarlierRosterOfferAsync(MySqlConnection db,MySqlTransaction tx,int clientId,long rosterId,long? releaseId,string recipient)=>
        db.ExecuteScalarAsync<bool>("""
SELECT EXISTS(
 SELECT 1 FROM recruitment_document_mail_deliveries d
 JOIN notification_queue q ON q.Id=d.QueueId AND q.ClientId=d.ClientId
 WHERE d.ClientId=@ClientId AND d.RosterId=@RosterId AND d.ReleaseId<>COALESCE(@ReleaseId,0)
 AND d.Recipient=@Recipient AND q.Status IN @PendingStatuses
)
""",new{ClientId=clientId,RosterId=rosterId,ReleaseId=releaseId,Recipient=recipient,
            PendingStatuses=PendingRosterOfferStatuses},tx);

    internal static bool ApplyPreviousRosterMail(RecruitmentOfferMailItem item,RosterMailQueue? previous,bool retryFailed)
    {
        if(previous is null)return false;
        if(previous.SentAt.HasValue||previous.LastSentAt.HasValue||previous.Status=="Sent")
        {item.Status="Skipped";item.DeliveryStatus="Sent";item.Message="This offer has already been emailed. It will not be sent again.";return true;}
        if(IsOfferPending(previous.Status))
        {item.Status="Skipped";item.DeliveryStatus="Queued";item.Message="This offer is already queued. It will not be queued again.";return true;}
        if(previous.EarlierAttemptAccepted)
        {item.Status="Skipped";item.DeliveryStatus="Sent";item.Message="This offer was already emailed. Use Resend to send it again.";return true;}
        if(previous.Status=="Failed"&&retryFailed)return false;
        item.Status=previous.Status=="Failed"?"Failed":"Unknown";
        item.Message=previous.Status=="Failed"?"The previous email failed. Select this row to retry it.":"Previous delivery cannot be verified. Check the email history before retrying.";
        return true;
    }

    private async Task<List<RecruitmentOfferMailItem>> ReviewReleaseAndEmailAsync(MySqlConnection db,MySqlTransaction tx,int clientId,RecruitmentOfferMailRequest request,AuthUser user)
    {
        var items=await ReviewOfferMailAsync(db,tx,clientId,request,user);
        if(!request.ReleaseBeforeSend)return items;
        var signature=request.ApplySignature?await db.ExecuteScalarAsync<string>("SELECT Sha256 FROM recruitment_document_signing_assets WHERE ClientId=@ClientId",new{ClientId=clientId},tx):"";
        var candidates=items.Where(item=>item.Status=="Not released"||item.Status=="Ready"&&(request.ApplySignature&&string.IsNullOrWhiteSpace(signature)||item.ReleasedSignatureHash!=(signature??""))).ToList();
        if(candidates.Count==0)return items;
        var check=await PreflightReleaseInTransactionAsync(db,tx,clientId,new(){Ids=candidates.Select(item=>item.RosterId).ToList(),ApplySignature=request.ApplySignature,Revisions=request.Revisions},user,checkArchiveSize:false);
        foreach(var item in candidates)
        {
            var row=check.Items.Single(result=>result.RosterId==item.RosterId);
            item.Revision=row.Revision;
            if(row.Ready&&check.Issues.Count==0)
            {item.Status="Ready";item.NeedsRelease=true;item.Message="The PDF will be generated from these details and attached to the email.";}
            else
            {item.Status="Needs details";item.Message=string.Join(" ",check.Issues.Concat(row.Issues));}
        }
        return items;
    }
}
