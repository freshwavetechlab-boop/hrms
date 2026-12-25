using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class EssMessagingRepository
{
    private volatile bool chatReady;
    private async Task<bool> ChatFeaturesAsync(MySqlConnection db, CancellationToken ct)
    {
        if (!chatReady && await db.ExecuteScalarAsync<bool>(Command("""
            SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
                AND table_name='ess_thread_messages' AND column_name='CallState')
            """, ct))) chatReady = true;
        return chatReady;
    }

    // Keep calls from Employee Master separate from employee-created issues (which use GUID keys).
    internal async Task<SupportCallTicket?> EmployeeCallTicketAsync(AuthUser agent, int client, int employee, CancellationToken ct)
    {
        AdminClients(agent, client);
        if (agent.EmployeeId == employee) return null;
        await using var db = await ConnectAsync(ct);
        if (!await ChatFeaturesAsync(db, ct)) throw new ArgumentException("FrevDesk call history must be enabled first.");
        await using var tx = await db.BeginTransactionAsync(ct);
        var owner = await db.ExecuteScalarAsync<int?>(Command($"""
            SELECT MIN(u.Id) FROM employees e JOIN clients c ON c.Id=e.ClientId AND c.IsActive=TRUE
            JOIN authusers u ON u.EmployeeId=e.Id AND u.Id<>@Agent
            WHERE e.Id=@Employee AND e.ClientId=@Client AND {usableLogin}
              AND {eligibleEmployee} AND (NULLIF(e.DateOfJoining,'') IS NULL OR e.DateOfJoining<=@Today)
            """, ct, new { Agent = agent.Id, Employee = employee, Client = client, Today = EmployeeEmploymentRules.Today }, tx));
        if (owner is not > 0) return null;
        var id = await db.ExecuteScalarAsync<long>(Command("""
            INSERT INTO ess_message_threads (ClientId,Kind,OwnerUserId,OwnerEmployeeId,Title,CreateKey,CreatedAtUtc)
            VALUES (@Client,'Support',@Owner,@Employee,'FrevDesk Support Call',@Key,UTC_TIMESTAMP(6))
            ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id);
            SELECT LAST_INSERT_ID();
            """, ct, new { Client = client, Owner = owner, Employee = employee, Key = $"call-{client}-{employee}" }, tx));
        var number = SupportTicketNumber(id);
        await db.ExecuteAsync(Command("UPDATE ess_message_threads SET TicketNumber=@Number WHERE Id=@Id AND TicketNumber IS NULL",
            ct, new { Number = number, Id = id }, tx));
        await tx.CommitAsync(ct);
        return new(id, number, owner.Value);
    }

    // Publish call-only threads without clearing an employee's unanswered message.
    internal async Task<long> StartCallLogAsync(SupportCallTicket ticket, AuthUser agent, DateTimeOffset started, CancellationToken ct)
    {
        await using var db = await ConnectAsync(ct);
        // Preserve the existing voice service while an older database awaits the additive migration.
        if (!await ChatFeaturesAsync(db, ct)) return 0;
        await using var tx = await db.BeginTransactionAsync(ct);
        var id = await db.ExecuteScalarAsync<long>(Command("""
            INSERT INTO ess_thread_messages
                (ThreadId,SenderUserId,SenderName,IsSupportReply,Body,CreatedAtUtc,CallState,CallUpdatedUtc)
            VALUES (@ThreadId,@Agent,@Name,TRUE,'Support call',@Started,'ringing',UTC_TIMESTAMP(6));
            SELECT LAST_INSERT_ID();
            """, ct, new { ThreadId = ticket.Id, Agent = agent.Id, Name = agent.DisplayName, Started = started.UtcDateTime }, tx));
        await db.ExecuteAsync(Command("""
            UPDATE ess_message_threads t LEFT JOIN ess_thread_messages m ON m.Id=t.LastMessageId
            SET t.LastMessageId=@Id,t.LastMessageAtUtc=@Started
            WHERE t.Id=@ThreadId AND t.CreateKey LIKE 'call-%'
              AND (t.LastMessageId IS NULL OR (m.IsSupportReply=TRUE AND m.Id<@Id))
            """, ct, new { Id = id, ThreadId = ticket.Id, Started = started.UtcDateTime }, tx));
        await tx.CommitAsync(ct);
        return id;
    }

    internal async Task UpdateCallLogAsync(long id, string state, int? seconds)
    {
        await using var db = await ConnectAsync(CancellationToken.None);
        await db.ExecuteAsync("""
            UPDATE ess_thread_messages SET CallState=@State,CallSeconds=@Seconds,CallUpdatedUtc=UTC_TIMESTAMP(6)
            WHERE Id=@Id AND CallState IN ('ringing','connecting','connected')
              AND (CallState<>'connected' OR @State<>'connecting')
            """, new { Id = id, State = state, Seconds = seconds });
    }

    // Recover invitations and last known conversation lengths after an API interruption.
    internal async Task RecoverCallLogsAsync(CancellationToken ct)
    {
        await using var db = await ConnectAsync(ct);
        if (!await ChatFeaturesAsync(db, ct)) return;
        await db.ExecuteAsync(Command("""
            UPDATE ess_thread_messages
            SET CallState=CASE CallState WHEN 'ringing' THEN 'missed'
                WHEN 'connected' THEN 'completed' ELSE 'failed' END
            WHERE CallState IN ('ringing','connecting','connected')
              AND CallUpdatedUtc < UTC_TIMESTAMP(6) - INTERVAL 100 SECOND
            """, ct));
    }

    internal async Task<object?> MissedCallAsync(AuthUser user, int? client, CancellationToken ct)
    {
        await using var db = await ConnectAsync(ct);
        if (!await ChatFeaturesAsync(db, ct)) return null;
        var pending = await db.QueryFirstOrDefaultAsync<(long Id, long ThreadId, string Number, DateTime Started)>(Command("""
            SELECT m.Id,m.ThreadId,t.TicketNumber,m.CreatedAtUtc
            FROM ess_thread_messages m JOIN ess_message_threads t ON t.Id=m.ThreadId
            WHERE t.OwnerUserId=@Actor AND t.Kind='Support' AND m.CallState='missed' AND m.MissedAction IS NULL
              AND (@Client IS NULL OR t.ClientId=@Client)
            ORDER BY m.Id DESC LIMIT 1
            """, ct, new { Actor = user.Id, Client = client }));
        if (pending.Id == 0) return null;
        var clients = await ThreadClientsAsync(db, user, client, false, ct);
        if (await ReadThreadAsync(db, null, user.Id, false, clients, pending.ThreadId, ct) is null) return null;
        return new { id = pending.Id.ToString(), ticketNumber = pending.Number, state = "missed",
            startedAt = DateTime.SpecifyKind(pending.Started, DateTimeKind.Utc) };
    }

    internal async Task<bool> ResolveMissedAsync(AuthUser user, int? client, long id, string action, CancellationToken ct)
    {
        if (action is not ("dismiss" or "notify")) return false;
        await using var db = await ConnectAsync(ct);
        if (!await ChatFeaturesAsync(db, ct)) return false;
        var clients = await ThreadClientsAsync(db, user, client, false, ct);
        await using var tx = await db.BeginTransactionAsync(ct);
        var threadId = await db.ExecuteScalarAsync<long>(Command("""
            SELECT ThreadId FROM ess_thread_messages WHERE Id=@Id AND CallState='missed'
            """, ct, new { Id = id }, tx));
        var thread = await ReadThreadAsync(db, tx, user.Id, false, clients, threadId, ct);
        if (thread is not { Kind: "Support" } || thread.OwnerUserId != user.Id) return false;
        var changed = await db.ExecuteAsync(Command("""
            UPDATE ess_thread_messages SET MissedAction=@Action
            WHERE Id=@Id AND ThreadId=@ThreadId AND CallState='missed' AND MissedAction IS NULL
            """, ct, new { Action = action, Id = id, ThreadId = threadId }, tx));
        if (changed == 0)
            return await db.ExecuteScalarAsync<string>(Command(
                "SELECT MissedAction FROM ess_thread_messages WHERE Id=@Id FOR UPDATE", ct, new { Id = id }, tx)) == action;
        if (action == "notify")
            await WriteMessageAsync(db, tx, thread, user, false, "I missed your support call. Please call me back.", null, ct);
        await tx.CommitAsync(ct);
        return true;
    }
}
