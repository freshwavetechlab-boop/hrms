using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class EssMessagingRepository(IConfiguration configuration)
{
    private static readonly string eligibleEmployee = EmployeeEmploymentRules.EligibleOn("e", "@Today");
    private static readonly string reportingManager = ManagerAttendanceApproval.ManagerUserIdSql;
    private const string ChatPermissions = """
        EXISTS (SELECT 1 FROM authuserroles ur
            JOIN authrolepermissions rp ON rp.RoleId=ur.RoleId
            JOIN authpermissions p ON p.Id=rp.PermissionId
            WHERE ur.UserId=u.Id AND p.Code IN ('ess.self','mss.attendance.manage'))
        """;
    private static readonly string usableLogin = $"""
        u.IsActive=TRUE AND u.MustChangePassword=FALSE AND {WorkflowRepository.ApproverInClient("e.ClientId")}
        AND {ChatPermissions}
        """;
    private static readonly string reportOfActor = $"""
        (e.ReportingManagerUserId=@ActorId OR (@EmployeeId>0 AND COALESCE(e.ReportingManagerUserId,0)=0
            AND e.ReportingManagerId=@EmployeeId)) AND {reportingManager}=@ActorId
        """;

    public async Task InitializeAsync(CancellationToken ct = default)
    {
        await using var db = await ConnectAsync(ct);
        foreach (var name in new[] { "EssMessaging", "EssSupportScreenshot", "FrevDeskChat" })
        {
            await using var resource = typeof(EssMessagingRepository).Assembly.GetManifestResourceStream($"Payroll.API.Database.{name}.sql")
                ?? throw new InvalidOperationException($"Missing {name} migration.");
            using var reader = new StreamReader(resource);
            await db.ExecuteAsync(Command(await reader.ReadToEndAsync(ct), ct));
        }
    }

    public async Task<EssDirectoryPage> DirectoryAsync(AuthUser user, int? clientId, string? search, int limit, int offset, CancellationToken ct)
    {
        await using var db = await ConnectAsync(ct);
        var access = await ReadAccessAsync(db, user, clientId, ct);
        var manager = await ReadManagerAsync(db, access, ct);
        var query = SearchText(search);
        var showManager = manager != null && new[] { manager.Name, manager.Designation, manager.Department, manager.WorkLocation }
            .Any(value => value.Contains(query, StringComparison.OrdinalIgnoreCase));
        var peersOffset = Math.Max(0, offset - (showManager ? 1 : 0));
        var addManager = showManager && offset == 0;
        var peersLimit = limit + 1 - (addManager ? 1 : 0);
        var args = new DynamicParameters(access.SqlParameters);
        args.Add("ManagerEmployeeId", manager?.EmployeeId ?? 0);
        args.Add("Search", query);
        args.Add("Offset", peersOffset);
        args.Add("Limit", peersLimit);
        var rows = await db.QueryAsync<DirectorySqlRow>(Command($"""
            SELECT e.Id AS EmployeeId, e.ClientId, TRIM(CONCAT_WS(' ',e.FirstName,e.LastName)) AS Name,
                   COALESCE(e.Designation,'') AS Designation, COALESCE(e.Department,'') AS Department,
                   COALESCE(w.Name,'') AS WorkLocation,
                   (SELECT MIN(u.Id) FROM authusers u WHERE u.EmployeeId=e.Id AND u.Id<>@ActorId AND {usableLogin}) AS RecipientUserId
            FROM employees e LEFT JOIN worklocations w ON w.Id=e.WorkLocationId AND w.ClientId=e.ClientId
            WHERE e.ClientId IN @ClientIds AND e.Id<>@EmployeeId AND e.Id<>@ManagerEmployeeId
              AND {eligibleEmployee} AND (NULLIF(e.DateOfJoining,'') IS NULL OR e.DateOfJoining<=@Today)
              AND (@SelfClientId>0 OR ({reportOfActor}))
              AND (@Search='' OR LOCATE(@Search, CONCAT_WS(' ',e.FirstName,e.LastName,e.Designation,e.Department,w.Name))>0)
            ORDER BY e.FirstName,e.LastName,e.Id LIMIT @Limit OFFSET @Offset
            """, ct, args));
        var people = new List<EssDirectoryPerson>();
        if (addManager) people.Add(manager!);
        people.AddRange(rows.Select(row => new EssDirectoryPerson(row.EmployeeId!.Value, row.EmployeeId, null,
            row.Name, row.Designation, row.Department, row.WorkLocation, false, row.RecipientUserId is > 0)));
        return new(people.Take(limit).ToList(), people.Count > limit, access.Clients);
    }

    public async Task<IReadOnlyList<EssChatConversation>> ConversationsAsync(AuthUser user, int? clientId, CancellationToken ct, int limit = 200, int offset = 0, string? kind = null)
    {
        await using var db = await ConnectAsync(ct);
        var access = await ReadAccessAsync(db, user, clientId, ct);
        var args = new DynamicParameters(access.SqlParameters);
        args.Add("AdminSide", false);
        args.Add("Limit", limit);
        args.Add("Offset", offset);
        args.Add("Kind", kind);
        var rows = await db.QueryAsync<ConversationSqlRow>(Command(await SummarySelectAsync(db, ct) + """
            WHERE t.ClientId IN @ClientIds AND (t.OwnerUserId=@ActorId OR (t.Kind='Direct' AND t.PeerUserId=@ActorId))
                AND t.LastMessageId IS NOT NULL AND (@Kind IS NULL OR t.Kind=@Kind)
            ORDER BY t.LastMessageAtUtc DESC,t.Id DESC LIMIT @Limit OFFSET @Offset
            """, ct, args));
        return rows.Select(row => row.ToSummary()).ToList();
    }

    public async Task<EssChatConversation?> OpenDirectAsync(AuthUser user, int? clientId, StartEssDirectChat request, CancellationToken ct)
    {
        if ((request.EmployeeId is > 0) == (request.ManagerUserId is > 0))
            throw new ArgumentException("Choose one colleague or your reporting manager.");
        await using var db = await ConnectAsync(ct);
        var access = await ReadAccessAsync(db, user, clientId, ct);
        if (access.Clients.Count == 0) return null;
        int recipient;
        int client;
        if (request.ManagerUserId is > 0)
        {
            var manager = await ReadManagerAsync(db, access, ct);
            if (manager?.CanChat != true || manager.ManagerUserId != request.ManagerUserId) return null;
            recipient = manager.ManagerUserId.Value;
            client = access.SelfClientId;
        }
        else
        {
            var args = new DynamicParameters(access.SqlParameters);
            args.Add("RecipientEmployeeId", request.EmployeeId);
            var row = await db.QuerySingleOrDefaultAsync<DirectorySqlRow>(Command($"""
                SELECT e.Id AS EmployeeId,e.ClientId,
                    (SELECT MIN(u.Id) FROM authusers u WHERE u.EmployeeId=e.Id AND u.Id<>@ActorId AND {usableLogin}) AS RecipientUserId
                FROM employees e WHERE e.Id=@RecipientEmployeeId AND e.Id<>@EmployeeId AND e.ClientId IN @ClientIds
                  AND {eligibleEmployee} AND (NULLIF(e.DateOfJoining,'') IS NULL OR e.DateOfJoining<=@Today)
                  AND (@SelfClientId>0 OR ({reportOfActor}))
                """, ct, args));
            if (row?.RecipientUserId is not > 0) return null;
            recipient = row.RecipientUserId.Value;
            client = row.ClientId;
        }

        var id = await db.ExecuteScalarAsync<long>(Command("""
            INSERT INTO ess_message_threads (ClientId,Kind,OwnerUserId,PeerUserId,CreatedAtUtc)
            VALUES (@ClientId,'Direct',@Owner,@Peer,UTC_TIMESTAMP(6))
            ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id);
            SELECT LAST_INSERT_ID();
            """, ct, new { ClientId = client, Owner = Math.Min(user.Id, recipient), Peer = Math.Max(user.Id, recipient) }));
        return await ReadSummaryAsync(db, id, user.Id, false, ct);
    }

    public async Task<EssChatConversation?> OpenSupportAsync(AuthUser user, int? clientId, StartEssSupportTicket request, CancellationToken ct)
    {
        var title = ValidateText(request.Subject, 150, "Subject");
        var body = ValidateText(request.Body, 4000, "Message");
        var createKey = MessageKey(request.ClientMessageId);
        if (request.Screenshot is not null) ScreenshotContentType(request.Screenshot);
        if (clientId.HasValue && request.ClientId.HasValue && clientId != request.ClientId)
            throw new UnauthorizedAccessException();
        await using var db = await ConnectAsync(ct);
        var access = await ReadAccessAsync(db, user, clientId ?? request.ClientId, ct);
        if (access.Clients.Count == 0) return null;
        if (access.Clients.Count > 1) throw new ArgumentException("Choose a client for this support ticket.");
        var ticketClient = access.Clients[0].Id;
        var screenshotsEnabled = await ScreenshotsEnabledAsync(db, ct);
        if (request.Screenshot is not null && !screenshotsEnabled)
            throw new ArgumentException("Screenshots require the support database update. Remove the image to send a text ticket.");
        await using var tx = await db.BeginTransactionAsync(ct);
        var id = await db.ExecuteScalarAsync<long>(Command("""
            INSERT INTO ess_message_threads (ClientId,Kind,OwnerUserId,OwnerEmployeeId,Title,CreateKey,CreatedAtUtc)
            VALUES (@ClientId,'Support',@ActorId,@OwnerEmployeeId,@Title,@CreateKey,UTC_TIMESTAMP(6))
            ON DUPLICATE KEY UPDATE Id=LAST_INSERT_ID(Id);
            SELECT LAST_INSERT_ID();
            """, ct, new { ClientId = ticketClient, ActorId = user.Id, OwnerEmployeeId = access.SelfClientId > 0 ? user.EmployeeId : null, Title = title, CreateKey = createKey }, tx));
        var thread = await db.QuerySingleAsync<ThreadSqlRow>(Command("""
            SELECT Id,ClientId,Kind,OwnerUserId,PeerUserId,Title,TicketNumber
            FROM ess_message_threads WHERE Id=@Id FOR UPDATE
            """, ct, new { Id = id }, tx));
        if (!string.Equals(thread.Title, title, StringComparison.Ordinal) ||
            (screenshotsEnabled && thread.TicketNumber is not null && !await db.ExecuteScalarAsync<bool>(Command(
                "SELECT Screenshot <=> @Screenshot FROM ess_message_threads WHERE Id=@Id", ct, new { Id = id, request.Screenshot }, tx))))
            throw new ArgumentException("This message reference was already used for a different ticket.");
        if (thread.TicketNumber is null)
            await db.ExecuteAsync(Command(request.Screenshot is null
                ? "UPDATE ess_message_threads SET TicketNumber=@TicketNumber WHERE Id=@Id"
                : "UPDATE ess_message_threads SET TicketNumber=@TicketNumber,Screenshot=@Screenshot WHERE Id=@Id",
                ct, new { Id = id, TicketNumber = SupportTicketNumber(id), request.Screenshot }, tx));
        await WriteMessageAsync(db, tx, thread, user, false, body, createKey, ct);
        await tx.CommitAsync(ct);
        return await ReadSummaryAsync(db, id, user.Id, false, ct);
    }

    internal static string ScreenshotContentType(ReadOnlySpan<byte> image)
    {
        if (image.Length > 2 * 1024 * 1024) throw new ArgumentException("Screenshot exceeds 2 MB.");
        if (image.Length >= 45 && image.StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 })
            && image.Slice(12, 4).SequenceEqual("IHDR"u8) && image[^8..^4].SequenceEqual("IEND"u8)) return "image/png";
        if (image.Length >= 20 && image is [0xff, 0xd8, 0xff, .., 0xff, 0xd9]) return "image/jpeg";
        throw new ArgumentException("Attach a PNG or JPEG screenshot.");
    }

    public async Task<byte[]?> ScreenshotAsync(AuthUser user, int? clientId, long id, CancellationToken ct)
    {
        var clients = AdminClients(user, clientId);
        await using var db = await ConnectAsync(ct);
        if (await ReadThreadAsync(db, null, user.Id, true, clients, id, ct) is null) return null;
        if (!await ScreenshotsEnabledAsync(db, ct)) return null;
        return await db.ExecuteScalarAsync<byte[]?>(Command(
            "SELECT Screenshot FROM ess_message_threads WHERE Id=@Id AND Kind='Support'", ct, new { Id = id }));
    }

    public async Task<EssSupportAlerts> SupportAlertsAsync(AuthUser user, int? clientId, CancellationToken ct)
    {
        var clients = AdminClients(user, clientId);
        if (clients is { Length: 0 }) return new(0, 0);
        await using var db = await ConnectAsync(ct);
        // Count each unanswered ticket once, independently of inbox paging and search.
        var row = await db.QuerySingleAsync<(long Count, long Latest)>(Command("""
            SELECT COUNT(*), COALESCE(MAX(m.Id), 0)
            FROM ess_message_threads t
            JOIN ess_thread_messages m ON m.Id=t.LastMessageId AND m.ThreadId=t.Id
            WHERE t.Kind='Support' AND t.TicketNumber IS NOT NULL AND m.IsSupportReply=FALSE
              AND (@AllClients OR t.ClientId IN @ClientIds)
            """, ct, new { AllClients = clients is null, ClientIds = clients ?? [0] }));
        return new(checked((int)row.Count), row.Latest);
    }

    public async Task<EssSupportInbox> InboxAsync(AuthUser user, int? clientId, string? search, int limit, int offset, CancellationToken ct)
    {
        EnsureAdmin(user);
        await using var db = await ConnectAsync(ct);
        var scopedClients = AdminClients(user, clientId);
        if (scopedClients is { Length: 0 }) return new([], false);
        var rows = (await db.QueryAsync<ConversationSqlRow>(Command(await SummarySelectAsync(db, ct) + """
            WHERE t.Kind='Support' AND t.TicketNumber IS NOT NULL
              AND t.LastMessageId IS NOT NULL
              AND (@AllClients OR t.ClientId IN @ClientIds)
              AND (@Search='' OR LOCATE(@Search, CONCAT_WS(' ',t.TicketNumber,t.Title,owner.DisplayName,e.EmployeeCode))>0)
            ORDER BY t.LastMessageAtUtc DESC,t.Id DESC LIMIT @Limit OFFSET @Offset
            """, ct, new { ActorId = user.Id, AdminSide = true, AllClients = scopedClients is null,
                ClientIds = scopedClients ?? [0], Search = SearchText(search), Limit = limit + 1, Offset = offset }))).ToList();
        return new(rows.Take(limit).Select(row => row.ToSummary()).ToList(), rows.Count > limit);
    }

    internal async Task<SupportCallTicket?> CallTicketAsync(AuthUser user, int? clientId, bool adminSide, long id, CancellationToken ct)
    {
        await using var db = await ConnectAsync(ct);
        var clients = await ThreadClientsAsync(db, user, clientId, adminSide, ct);
        var thread = await ReadThreadAsync(db, null, user.Id, adminSide, clients, id, ct);
        return thread is { Kind: "Support", TicketNumber: not null }
            ? new SupportCallTicket(thread.Id, thread.TicketNumber, thread.OwnerUserId) : null;
    }

    public async Task<EssChatPage?> MessagesAsync(AuthUser user, int? clientId, bool adminSide, long id, long? before, int limit, CancellationToken ct)
    {
        await using var db = await ConnectAsync(ct);
        var clients = await ThreadClientsAsync(db, user, clientId, adminSide, ct);
        var thread = await ReadThreadAsync(db, null, user.Id, adminSide, clients, id, ct);
        if (thread is null) return null;
        var query = thread.Kind == "Support" && await ChatFeaturesAsync(db, ct) ? MessageWithDetails : MessageSelect;
        var rows = (await db.QueryAsync<MessageSqlRow>(Command(query + """
            WHERE m.ThreadId=@Id AND (@Before IS NULL OR m.Id<@Before) ORDER BY m.Id DESC LIMIT @Limit
            """, ct, new { Id = id, Before = before, Limit = limit + 1 }))).ToList();
        var page = rows.Take(limit).Reverse().ToArray();
        var files = page.Where(m => m.ChatAttachmentId.HasValue).ToArray();
        if (files.Length > 0)
        {
            var metadata = await db.QueryAsync<(long Id, long MessageId, string Name, long Bytes)>(Command("""
                SELECT id,entity_id,original_file_name,file_size_bytes FROM entity_attachments
                WHERE id IN @Ids AND entity_type=@Entity AND is_deleted=FALSE
                """, ct, new { Ids = files.Select(m => m.ChatAttachmentId!.Value).ToArray(), Entity = AttachmentRepository.ChatEntity }));
            foreach (var item in metadata)
            {
                var message = files.FirstOrDefault(m => m.Id == item.MessageId && m.ChatAttachmentId == item.Id);
                if (message is not null) (message.FileName, message.FileBytes) = (item.Name, item.Bytes);
            }
        }
        return new(page.Select(row => row.ToMessage(user.Id, adminSide)).ToList(), rows.Count > limit);
    }

    public async Task<EssChatMessage?> ReplyAsync(AuthUser user, int? clientId, bool adminSide, long id, SendEssChatMessage request, CancellationToken ct)
    {
        var body = ValidateText(request.Body, 4000, "Message");
        var key = MessageKey(request.ClientMessageId);
        await using var db = await ConnectAsync(ct);
        var clients = await ThreadClientsAsync(db, user, clientId, adminSide, ct);
        await using var tx = await db.BeginTransactionAsync(ct);
        var thread = await ReadThreadAsync(db, tx, user.Id, adminSide, clients, id, ct);
        if (thread is null) return null;
        if (thread.Kind == "Direct" && !await CanReceiveDirectAsync(db, tx, thread, user, ct))
            throw new ArgumentException("This colleague can no longer receive messages in this client.");
        var message = await WriteMessageAsync(db, tx, thread, user, adminSide, body, key, ct);
        await tx.CommitAsync(ct);
        return message;
    }

    private static async Task<EssChatMessage> WriteMessageAsync(MySqlConnection db, MySqlTransaction tx, ThreadSqlRow thread,
        AuthUser user, bool adminSide, string body, string? key, CancellationToken ct)
    {
        if (key is not null)
        {
            var existing = await db.QuerySingleOrDefaultAsync<MessageSqlRow>(Command(MessageSelect +
                "WHERE m.ThreadId=@ThreadId AND m.SenderUserId=@ActorId AND m.ClientMessageId=@Key",
                ct, new { ThreadId = thread.Id, ActorId = user.Id, Key = key }, tx));
            if (existing is not null)
            {
                if (existing.Body != body || existing.IsSupportReply != adminSide)
                    throw new ArgumentException("This message reference was already used for a different reply.");
                return existing.ToMessage(user.Id, adminSide);
            }
        }

        var createdAt = DateTime.UtcNow;
        var sender = user.DisplayName.Trim();
        if (string.IsNullOrWhiteSpace(sender)) sender = adminSide ? "FrevoOne Support" : "Employee";
        var id = await db.ExecuteScalarAsync<long>(Command("""
            INSERT INTO ess_thread_messages (ThreadId,SenderUserId,SenderName,IsSupportReply,Body,ClientMessageId,CreatedAtUtc)
            VALUES (@ThreadId,@ActorId,@Sender,@AdminSide,@Body,@Key,@CreatedAt);
            SELECT LAST_INSERT_ID();
            """, ct, new { ThreadId = thread.Id, ActorId = user.Id, Sender = sender, AdminSide = adminSide, Body = body, Key = key, CreatedAt = createdAt }, tx));
        await db.ExecuteAsync(Command("UPDATE ess_message_threads SET LastMessageId=@Id,LastMessageAtUtc=@CreatedAt WHERE Id=@ThreadId",
            ct, new { ThreadId = thread.Id, Id = id, CreatedAt = createdAt }, tx));
        return new(id, body, sender, true, createdAt);
    }

    private static async Task<bool> CanReceiveDirectAsync(MySqlConnection db, MySqlTransaction tx, ThreadSqlRow thread, AuthUser user, CancellationToken ct)
    {
        var peer = thread.OwnerUserId == user.Id ? thread.PeerUserId : thread.OwnerUserId;
        return await db.ExecuteScalarAsync<bool>(Command($"""
            SELECT EXISTS (SELECT 1 FROM authusers u
                LEFT JOIN employees e ON e.Id=u.EmployeeId AND e.ClientId=@ClientId
                WHERE u.Id=@Peer AND u.IsActive=TRUE AND u.MustChangePassword=FALSE
                  AND {WorkflowRepository.ApproverInClient("@ClientId")} AND {ChatPermissions}
                  AND ((e.Id IS NOT NULL AND {eligibleEmployee} AND (NULLIF(e.DateOfJoining,'') IS NULL OR e.DateOfJoining<=@Today)
                        AND (@EmployeeId>0 OR ({reportOfActor})))
                    OR (COALESCE(u.EmployeeId,0)=0 AND EXISTS (SELECT 1 FROM employees e
                        WHERE e.Id=@EmployeeId AND e.ClientId=@ClientId AND {eligibleEmployee} AND {reportingManager}=@Peer))))
            """, ct, new { Peer = peer, thread.ClientId, EmployeeId = user.EmployeeId ?? 0, ActorId = user.Id, Today = EmployeeEmploymentRules.Today }, tx));
    }

    private static async Task<EssDirectoryPerson?> ReadManagerAsync(MySqlConnection db, Access access, CancellationToken ct)
    {
        if (access.SelfClientId <= 0) return null;
        var row = await db.QuerySingleOrDefaultAsync<DirectorySqlRow>(Command($"""
            SELECT m.Id AS EmployeeId, u.Id AS ManagerUserId, COALESCE(NULLIF(u.DisplayName,''), NULLIF(TRIM(CONCAT_WS(' ',m.FirstName,m.LastName)),''),
                'Reporting manager') AS Name, COALESCE(m.Designation,'') AS Designation, COALESCE(m.Department,'') AS Department,
                COALESCE(w.Name,'') AS WorkLocation, IF({usableLogin},u.Id,NULL) AS RecipientUserId
            FROM employees e
            LEFT JOIN authusers u ON u.Id={reportingManager} AND u.Id<>@ActorId
            LEFT JOIN employees m ON m.Id=COALESCE(NULLIF(u.EmployeeId,0),NULLIF(e.ReportingManagerId,0))
                AND m.Id<>e.Id AND m.ClientId=e.ClientId AND {EmployeeEmploymentRules.EligibleOn("m", "@Today")}
                AND (NULLIF(m.DateOfJoining,'') IS NULL OR m.DateOfJoining<=@Today)
            LEFT JOIN worklocations w ON w.Id=m.WorkLocationId AND w.ClientId=m.ClientId
            WHERE e.Id=@EmployeeId AND e.ClientId=@SelfClientId
              AND (m.Id IS NOT NULL OR (u.Id IS NOT NULL AND COALESCE(u.EmployeeId,0)=0))
            """, ct, access.SqlParameters));
        if (row is null) return null;
        var managerId = row.RecipientUserId;
        return new(row.EmployeeId ?? -row.ManagerUserId!.Value, row.EmployeeId, managerId,
            row.Name, row.Designation, row.Department, row.WorkLocation, true,
            managerId.HasValue);
    }

    private static async Task<Access> ReadAccessAsync(MySqlConnection db, AuthUser user, int? clientId, CancellationToken ct)
    {
        var employeeId = user.EmployeeId ?? 0;
        var filter = ClientFilter(user, clientId);
        if (filter is { Length: 0 }) return new(user.Id, employeeId, 0, []);
        var today = EmployeeEmploymentRules.Today;
        var args = new { EmployeeId = employeeId, ActorId = user.Id, Today = today, AllClients = filter is null, ClientIds = filter ?? [0] };
        if (employeeId > 0)
        {
            var client = await db.QuerySingleOrDefaultAsync<EssMessagingClient>(Command($"""
                SELECT c.Id,c.Name FROM employees e JOIN clients c ON c.Id=e.ClientId AND c.IsActive=TRUE
                WHERE e.Id=@EmployeeId AND {eligibleEmployee} AND (NULLIF(e.DateOfJoining,'') IS NULL OR e.DateOfJoining<=@Today)
                  AND (@AllClients OR e.ClientId IN @ClientIds)
                """, ct, args));
            return client is null ? new(user.Id, employeeId, 0, []) : new(user.Id, employeeId, client.Id, [client]);
        }
        var clients = await db.QueryAsync<EssMessagingClient>(Command($"""
            SELECT c.Id,c.Name FROM clients c WHERE c.IsActive=TRUE AND (@AllClients OR c.Id IN @ClientIds)
              AND EXISTS (SELECT 1 FROM employees e WHERE e.ClientId=c.Id AND {eligibleEmployee}
                  AND (NULLIF(e.DateOfJoining,'') IS NULL OR e.DateOfJoining<=@Today) AND {reportOfActor})
            ORDER BY c.Name,c.Id
            """, ct, args));
        return new(user.Id, employeeId, 0, clients.ToList());
    }

    private static int[]? ClientFilter(AuthUser user, int? clientId)
    {
        if (clientId.HasValue)
        {
            if (!SelectedClientAccess.Allows(user, clientId.Value)) throw new UnauthorizedAccessException();
            return [clientId.Value];
        }
        return SelectedClientAccess.IsSelected(user) ? user.AssignedClientIds.ToArray() : user.ClientId.HasValue ? [user.ClientId.Value] : null;
    }

    private static async Task<int[]?> ThreadClientsAsync(MySqlConnection db, AuthUser user, int? clientId, bool adminSide, CancellationToken ct) =>
        adminSide ? AdminClients(user, clientId) : (await ReadAccessAsync(db, user, clientId, ct)).Clients.Select(client => client.Id).ToArray();

    private static int[]? AdminClients(AuthUser user, int? clientId)
    {
        EnsureAdmin(user);
        return ClientFilter(user, clientId);
    }

    internal static bool CanSupport(AuthUser user) => user.Id > 0 && user.IsActive && !user.MustChangePassword &&
        user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase);

    private static void EnsureAdmin(AuthUser user)
    {
        if (!CanSupport(user)) throw new UnauthorizedAccessException();
    }

    private static Task<ThreadSqlRow?> ReadThreadAsync(MySqlConnection db, MySqlTransaction? tx, int actorId, bool adminSide, int[]? clients, long id, CancellationToken ct) =>
        db.QuerySingleOrDefaultAsync<ThreadSqlRow>(Command("""
            SELECT Id,ClientId,Kind,OwnerUserId,PeerUserId,TicketNumber,Title FROM ess_message_threads
            WHERE Id=@Id AND (@AllClients OR ClientId IN @ClientIds)
                AND ((@AdminSide AND Kind='Support' AND TicketNumber IS NOT NULL)
                   OR (NOT @AdminSide AND (OwnerUserId=@ActorId OR (Kind='Direct' AND PeerUserId=@ActorId))))
            """ + (tx is null ? "" : " FOR UPDATE"), ct,
            new { Id = id, ActorId = actorId, AdminSide = adminSide, AllClients = clients is null, ClientIds = clients is { Length: > 0 } ? clients : [0] }, tx));

    private async Task<EssChatConversation> ReadSummaryAsync(MySqlConnection db, long id, int actorId, bool adminSide, CancellationToken ct) =>
        (await db.QuerySingleAsync<ConversationSqlRow>(Command(await SummarySelectAsync(db, ct) + "WHERE t.Id=@Id",
            ct, new { Id = id, ActorId = actorId, AdminSide = adminSide }))).ToSummary();

    // Keep text conversations available during rollout. Only cache a successful migration check.
    private volatile bool screenshotsReady;
    private async Task<bool> ScreenshotsEnabledAsync(MySqlConnection db, CancellationToken ct)
    {
        if (!screenshotsReady && await db.ExecuteScalarAsync<bool>(Command("""
            SELECT EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema=DATABASE()
                AND table_name='ess_message_threads' AND column_name='Screenshot')
            """, ct))) screenshotsReady = true;
        return screenshotsReady;
    }

    private async Task<string> SummarySelectAsync(MySqlConnection db, CancellationToken ct) =>
        (await ScreenshotsEnabledAsync(db, ct) ? "SELECT (t.Screenshot IS NOT NULL) AS HasScreenshot, " : "SELECT FALSE AS HasScreenshot, ") + """
            t.Id,t.Kind,t.TicketNumber,t.ClientId,
            CASE WHEN t.Kind='Support' THEN t.Title ELSE COALESCE(NULLIF(other.DisplayName,''),'Colleague') END AS Title,
            COALESCE(LEFT(m.Body,350),'') AS LastMessage,t.LastMessageAtUtc AS LastMessageAt,
            COALESCE(IF(@AdminSide,m.IsSupportReply,m.SenderUserId=@ActorId AND NOT m.IsSupportReply),FALSE) AS LastMessageFromSelf,
            IF(t.Kind='Support' AND @AdminSide,COALESCE(NULLIF(owner.DisplayName,''),'Employee'),NULL) AS EmployeeName,
            IF(t.Kind='Support' AND @AdminSide,e.EmployeeCode,NULL) AS EmployeeCode
        FROM ess_message_threads t
        LEFT JOIN ess_thread_messages m ON m.Id=t.LastMessageId AND m.ThreadId=t.Id
        LEFT JOIN authusers owner ON owner.Id=t.OwnerUserId
        LEFT JOIN authusers other ON other.Id=IF(t.OwnerUserId=@ActorId,t.PeerUserId,t.OwnerUserId)
        LEFT JOIN employees e ON e.Id=t.OwnerEmployeeId AND e.ClientId=t.ClientId

        """;
    private const string MessageSelect = """
        SELECT m.Id,m.Body,m.SenderUserId,m.SenderName,m.IsSupportReply,m.CreatedAtUtc AS CreatedAt
        FROM ess_thread_messages m

        """;
    private const string MessageWithDetails = """
        SELECT m.Id,m.Body,m.SenderUserId,m.SenderName,m.IsSupportReply,m.CreatedAtUtc AS CreatedAt,
               m.CallState,m.CallSeconds,m.ChatAttachmentId
        FROM ess_thread_messages m

        """;
    private static string SearchText(string? search)
    {
        var text = search?.Trim() ?? "";
        return text.Length > 150 ? text[..150] : text;
    }
    internal static string SupportTicketNumber(long id) => $"FVO-{id:D8}";
    internal static string ValidateText(string? input, int limit, string field)
    {
        var text = input?.Trim() ?? "";
        if (text.Length == 0 || text.Length > limit)
            throw new ArgumentException($"{field} must be between 1 and {limit} characters.");
        return text;
    }
    internal static string? MessageKey(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        if (!Guid.TryParseExact(raw.Trim(), "D", out var key) || key == Guid.Empty)
            throw new ArgumentException("Choose a valid message reference.");
        return key.ToString("D");
    }
    private static CommandDefinition Command(string sql, CancellationToken ct, object? parameters = null, MySqlTransaction? tx = null) =>
        new(sql, parameters, tx, cancellationToken: ct);
    private async Task<MySqlConnection> ConnectAsync(CancellationToken ct)
    {
        var db = new MySqlConnection(configuration.GetConnectionString("Default"));
        try { await db.OpenAsync(ct); return db; }
        catch { await db.DisposeAsync(); throw; }
    }

    private sealed record Access(int ActorId, int EmployeeId, int SelfClientId, IReadOnlyList<EssMessagingClient> Clients)
    {
        internal object SqlParameters => new { ActorId, EmployeeId, SelfClientId, ClientIds = Clients.Count == 0 ? [0] : Clients.Select(client => client.Id).ToArray(), Today = EmployeeEmploymentRules.Today };
    }
    private sealed class DirectorySqlRow
    {
        public int? EmployeeId { get; set; }
        public int? ManagerUserId { get; set; }
        public int? RecipientUserId { get; set; }
        public int ClientId { get; set; }
        public string Name { get; set; } = "";
        public string Designation { get; set; } = "";
        public string Department { get; set; } = "";
        public string WorkLocation { get; set; } = "";
    }
    private sealed class ThreadSqlRow
    {
        public long Id { get; set; }
        public int ClientId { get; set; }
        public int OwnerUserId { get; set; }
        public int? PeerUserId { get; set; }
        public string Kind { get; set; } = "";
        public string Title { get; set; } = "";
        public string? TicketNumber { get; set; }
    }
    private sealed class ConversationSqlRow
    {
        public long Id { get; set; }
        public string Kind { get; set; } = "";
        public string? TicketNumber { get; set; }
        public string Title { get; set; } = "";
        public string LastMessage { get; set; } = "";
        public DateTime? LastMessageAt { get; set; }
        public bool LastMessageFromSelf { get; set; }
        public string? EmployeeName { get; set; }
        public string? EmployeeCode { get; set; }
        public int ClientId { get; set; }
        public bool HasScreenshot { get; set; }
        internal EssChatConversation ToSummary() => new(Id, Kind, TicketNumber, Title, LastMessage,
            LastMessageAt is { } date ? DateTime.SpecifyKind(date, DateTimeKind.Utc) : null,
            LastMessageFromSelf, EmployeeName, EmployeeCode, ClientId, HasScreenshot);
    }
    private sealed class MessageSqlRow
    {
        public string? CallState { get; set; }
        public int? CallSeconds { get; set; }
        public string? FileName { get; set; }
        public long? FileBytes { get; set; }
        public long? ChatAttachmentId { get; set; }
        public long Id { get; set; }
        public int SenderUserId { get; set; }
        public string SenderName { get; set; } = "";
        public string Body { get; set; } = "";
        public bool IsSupportReply { get; set; }
        public DateTime CreatedAt { get; set; }
        internal EssChatMessage ToMessage(int actorId, bool adminSide) => new(Id, Body, SenderName,
            adminSide ? IsSupportReply : SenderUserId == actorId && !IsSupportReply,
            DateTime.SpecifyKind(CreatedAt, DateTimeKind.Utc), CallState, CallSeconds, FileName, FileBytes);
    }
}
