using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    // Populate the existing authorized roster in batches. No per-employee mail
    // previews, full message bodies, schema changes or sending occur on this read.
    private static async Task ApplyRosterMailStatusesAsync(MySqlConnection db,int clientId,List<RecruitmentDocumentRosterRow> rows)
    {
        if(rows.Count==0)return;
        var tables=await db.ExecuteScalarAsync<int>("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('recruitment_document_mail_deliveries','notification_queue','notification_logs')");
        if(tables!=3)
        {
            foreach (var row in rows)
                if (!ExcelPayslipRepository.TryEmail(row.Email, out _)) ApplyRosterMailStatus(row, null);
            return;
        }
        var releases=(await db.QueryAsync<RosterMailRelease>("""
SELECT ReleaseId,RosterId FROM (
 SELECT Id ReleaseId,RosterId,ROW_NUMBER() OVER(PARTITION BY RosterId ORDER BY ReleasedAt DESC,Id DESC) RowNumber
 FROM recruitment_document_roster_releases WHERE ClientId=@ClientId AND RosterId IN @Ids
) latest WHERE RowNumber=1
""",new{ClientId=clientId,Ids=rows.Select(row=>row.Id).ToArray()})).ToDictionary(row=>row.RosterId);
        var keys=new Dictionary<long,string>();
        foreach(var row in rows)
            if(releases.TryGetValue(row.Id,out var release)&&ExcelPayslipRepository.TryEmail(row.Email,out var email))keys[row.Id]=OfferDeliveryKey(release.ReleaseId,email);
        var previous=new Dictionary<string,RosterMailStatusDelivery>();
        var deliveredRows = new HashSet<long>();
        var lastSentOffers = new Dictionary<long, RosterMailStatusDelivery>();
        var pendingRows = new HashSet<long>();
        if(releases.Count>0)
        {
            var deliveries=await db.QueryAsync<RosterMailStatusDelivery>("""
SELECT d.RosterId,d.DeliveryKey,q.Id,q.Status,q.SentAt,q.ErrorMessage,
 CASE WHEN q.EventCode=@EventCode AND q.ResourceType='RecruitmentRosterOffer'
  AND q.ResourceId=CAST(d.Id AS CHAR) THEN d.ReleaseId END SentReleaseId,
 (SELECT MAX(log.CreatedAt) FROM notification_logs log WHERE log.QueueId=q.Id AND log.Status='Sent') LastSentAt,
 (SELECT log.Status FROM notification_logs log WHERE log.QueueId=q.Id AND log.Recipient=d.Recipient AND log.Status IN('Bounced','Deferred','Delivered') ORDER BY log.CreatedAt DESC,log.Id DESC LIMIT 1) DeliveryReport
FROM recruitment_document_mail_deliveries d LEFT JOIN notification_queue q ON q.Id=d.QueueId AND q.ClientId=d.ClientId
WHERE d.ClientId=@ClientId AND d.RosterId IN @Ids ORDER BY d.Id DESC
""",new{ClientId=clientId,Ids=releases.Keys.ToArray(),EventCode=NotificationRepository.RosterOfferEvent});
            foreach(var delivery in deliveries)
            {
                if (delivery.DeliveryKey == keys.GetValueOrDefault(delivery.RosterId))
                    previous.TryAdd(delivery.DeliveryKey,delivery);
                if (delivery.SentAt.HasValue || delivery.LastSentAt.HasValue || delivery.Status == "Sent")
                {
                    deliveredRows.Add(delivery.RosterId);
                    if (delivery.SentReleaseId is > 0
                        && (!lastSentOffers.TryGetValue(delivery.RosterId, out var latest) || delivery.AcceptedAt > latest.AcceptedAt))
                        lastSentOffers[delivery.RosterId] = delivery;
                }
                if (IsOfferPending(delivery.Status)) pendingRows.Add(delivery.RosterId);
            }
        }
        foreach(var row in rows)
        {
            if (row.ProfileStatus != "Archived" && lastSentOffers.TryGetValue(row.Id, out var sent))
                row.LastSentOfferReleaseId = sent.SentReleaseId;
            ApplyRosterMailStatus(row,keys.TryGetValue(row.Id,out var key)?previous.GetValueOrDefault(key):null,
                deliveredRows.Contains(row.Id), pendingRows.Contains(row.Id));
        }
    }

    internal static void ApplyRosterMailStatus(RecruitmentDocumentRosterRow row,RosterMailStatusDelivery? previous,
        bool wasSent = false, bool pending = false)
    {
        row.CanEmailOffer=false;row.OfferMailSentAtUtc=null;
        row.OfferWasSent = wasSent;
        row.CanResendOffer = false;
        if (!ExcelPayslipRepository.TryEmail(row.Email,out _))
        {
            row.OfferMailStatus = "Not sent";
            row.OfferMailState = string.IsNullOrWhiteSpace(row.Email) ? "Email missing" : "Invalid email";
            row.OfferMailMessage = "Add a valid candidate email address.";
            return;
        }
        row.CanResendOffer = wasSent && !pending && row.ProfileStatus != "Archived"
            && row.WorkLocationId is > 0 && row.DocumentIssues.Count == 0;
        if(previous is not null)
        {
            if(previous.SentAt.HasValue||previous.LastSentAt.HasValue||previous.Status=="Sent")
            {
                var sent=previous.SentAt??previous.LastSentAt;
                row.OfferMailSentAtUtc=sent.HasValue?DateTime.SpecifyKind(sent.Value,DateTimeKind.Utc):null;
                if (!row.HasUnreleasedChanges)
                {
                    row.OfferMailStatus=previous.DeliveryReport=="Bounced"?"Failed":"Sent";
                    row.OfferMailState=previous.DeliveryReport=="Bounced"?"Bounced":previous.DeliveryReport=="Deferred"?"Check delivery":"Sent";
                    row.OfferMailMessage=previous.DeliveryReport=="Bounced"?"The email bounced. Review the recipient address."
                        :previous.DeliveryReport=="Deferred"?"The recipient server deferred delivery. Check the mailbox."
                        :"This version was accepted by the mail server.";
                    return;
                }
                previous = null;
            }
            if(previous is not null && IsOfferPending(previous.Status))
            {row.OfferMailStatus="Queued";row.OfferMailState="Queued";row.OfferMailMessage="Email is already queued or sending.";return;}
            if(previous is not null && previous.Status!="Failed")
            {row.OfferMailStatus="Unknown";row.OfferMailState="Check delivery";row.OfferMailMessage="Check the email history to verify delivery.";return;}
        }
        if (pending && wasSent)
        {
            row.OfferMailStatus = "Queued";
            row.OfferMailState = "Queued";
            row.OfferMailMessage = "An email for this offer is already queued or sending.";
            return;
        }
        row.OfferMailStatus=previous is null?"Not sent":"Failed";
        row.OfferMailState="Needs details";
        if(row.ProfileStatus=="Archived")row.OfferMailMessage="The profile is archived.";
        else if(row.WorkLocationId is null or <=0)row.OfferMailMessage="Set a work location before emailing.";
        else if(row.DocumentIssues.Count>0)row.OfferMailMessage=string.Join("; ",row.DocumentIssues);
        else
        {
            row.CanEmailOffer=true;
            row.OfferMailState=previous is not null?"Send failed":"Ready to send";
            row.OfferMailMessage=previous is not null?"The previous attempt failed. Retry the offer email."
                :wasSent?"The current offer is ready to resend."
                :"Ready to email with the document upload link.";
        }
    }

    internal sealed class RosterMailStatusDelivery: RosterMailQueue
    {
        public long RosterId{get;set;}
        public string DeliveryKey{get;set;}="";
        public string DeliveryReport{get;set;}="";
        public long? SentReleaseId { get; set; }
        public DateTime AcceptedAt => SentAt ?? LastSentAt ?? DateTime.MinValue;
    }
}
