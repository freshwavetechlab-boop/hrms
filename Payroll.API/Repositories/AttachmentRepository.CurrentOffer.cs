using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class AttachmentRepository
{
    // An issued offer grants access only to that PDF, never to the candidate's other attachments.
    internal async Task<IResult> ReadEmployeeOfferAsync(AuthUser actor, CurrentOfferLetterService.Letter letter,
        AttachmentStorageService storage, string ip, string agent)
    {
        const string action = "ESS_OFFER_VIEW";
        if (actor.EmployeeId is not int employeeId || !EmployeeDocumentClientAllowed(actor, employeeId, letter.ClientId))
            return Results.StatusCode(403);
        if (letter.SourceType != "Offer" || letter.PublicId is not Guid publicId || publicId == Guid.Empty)
            return Results.NotFound();

        AttachmentAccessRow? row;
        CurrentOfferLetterService.Letter? current;
        await using (var db = Connection())
        {
            await db.OpenAsync();
            row = await db.QuerySingleOrDefaultAsync<AttachmentAccessRow>(AccessSelect + """

                JOIN employees e ON e.Id=@EmployeeId AND e.ClientId=a.client_id AND e.IsActive=TRUE
                WHERE a.public_id=@PublicId AND a.client_id=@ClientId
                  AND at.client_id IN (0,a.client_id) AND f.client_id IN (0,a.client_id)
                  AND f.attachment_attribute_id=at.id
                """, new { EmployeeId = employeeId, PublicId = publicId.ToString(), letter.ClientId });
            if (row is null) return Results.NotFound();
            // Recheck the current employee binding and issued version at the storage boundary.
            current = await CurrentOfferLetterService.ResolveAsync(db, "Offer", letter.SourceId, letter.ClientId, employeeId);
        }
        if (current is null || current.ApplicationId != letter.ApplicationId || current.CandidateId != letter.CandidateId
            || current.PublicId != publicId || row.PublicId != publicId || row.EntityType != "CANDIDATE"
            || row.EntityId != current.CandidateId || row.AttributeCode != "OFFER_LETTER"
            || !row.IsCurrent || row.IsDeleted || row.DetectedMimeType != "application/pdf")
        {
            await LogFailedAccessAsync(row, action, actor.Id, "Access denied.", ip, agent);
            return Results.NotFound();
        }
        var server = await GetStorageServerAsync(row.StorageServerId, true);
        if (server is null || !server.IsActive || !server.IsReadEnabled)
        {
            await LogFailedAccessAsync(row, action, actor.Id, "Storage unavailable.", ip, agent);
            return Results.NotFound();
        }
        await LogAccessAsync(row, action, actor.Id, ip, agent);
        return new AttachmentContentResult(storage, server, row, true);
    }
}
