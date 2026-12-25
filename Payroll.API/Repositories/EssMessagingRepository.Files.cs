using Dapper;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class EssMessagingRepository
{
    internal async Task<EssChatMessage?> AttachAsync(AttachmentRepository storage, AuthUser user, int? client,
        bool admin, long id, IFormCollection form, CancellationToken ct)
    {
        if (form.Files.Count != 1) throw new ArgumentException("Choose one file per message.");
        var file = form.Files[0];
        var key = MessageKey(form["clientMessageId"]) ?? throw new ArgumentException("Missing message reference.");
        var body = ValidateText(string.IsNullOrWhiteSpace(form["body"]) ? "Attachment" : form["body"].ToString(), 4000, "Message");
        await using var db = await ConnectAsync(ct);
        var clients = await ThreadClientsAsync(db, user, client, admin, ct);
        var initial = await ReadThreadAsync(db, null, user.Id, admin, clients, id, ct);
        if (initial is not { Kind: "Support", TicketNumber: not null }) return null;
        if (!await ChatFeaturesAsync(db, ct)) throw new ArgumentException("File sharing needs the FrevDesk chat database update.");
        var info = await storage.CheckChatFileAsync(initial.ClientId, file, admin, ct);
        await using var tx = await db.BeginTransactionAsync(ct);
        var thread = await ReadThreadAsync(db, tx, user.Id, admin, clients, id, ct);
        if (thread is not { Kind: "Support", TicketNumber: not null } || thread.ClientId != initial.ClientId) return null;
        var existing = await db.QuerySingleOrDefaultAsync<MessageSqlRow>(Command(MessageWithDetails +
            "WHERE m.ThreadId=@Id AND m.SenderUserId=@Actor AND m.ClientMessageId=@Key",
            ct, new { Id = id, Actor = user.Id, Key = key }, tx));
        if (existing is not null)
        {
            if (existing.Body != body || existing.IsSupportReply != admin || existing.ChatAttachmentId is null
                || !await db.ExecuteScalarAsync<bool>(Command("""
                    SELECT EXISTS(SELECT 1 FROM entity_attachments WHERE id=@Id AND entity_type=@Entity
                        AND entity_id=@Message AND sha256_hash=@Hash AND original_file_name=@Name AND is_deleted=FALSE)
                    """, ct, new { Id = existing.ChatAttachmentId, Entity = AttachmentRepository.ChatEntity,
                        Message = existing.Id, info.Hash, info.Name }, tx)))
                throw new ArgumentException("This message reference was already used for a different file or reply.");
            return existing.ToMessage(user.Id, admin) with { FileName = info.Name, FileBytes = file.Length };
        }
        var message = await WriteMessageAsync(db, tx, thread, user, admin, body, key, ct);
        await storage.StoreChatFileAsync(db, tx, thread.ClientId, message.Id, user, info, file, ct);
        return message with { FileName = info.Name, FileBytes = file.Length };
    }

    internal async Task<IResult> ChatDownloadAsync(AttachmentRepository storage, AuthUser user, int? client, bool admin,
        long id, long message, CancellationToken ct)
    {
        await using var db = await ConnectAsync(ct);
        var clients = await ThreadClientsAsync(db, user, client, admin, ct);
        var thread = await ReadThreadAsync(db, null, user.Id, admin, clients, id, ct);
        if (thread is not { Kind: "Support", TicketNumber: not null } || !await ChatFeaturesAsync(db, ct)) return Results.NotFound();
        var attachment = await db.ExecuteScalarAsync<long?>(Command(
            "SELECT ChatAttachmentId FROM ess_thread_messages WHERE Id=@Message AND ThreadId=@Id",
            ct, new { Id = id, Message = message }));
        return attachment is null ? Results.NotFound()
            : await storage.DownloadChatFileAsync(attachment.Value, message, thread.ClientId, user, admin);
    }
}
