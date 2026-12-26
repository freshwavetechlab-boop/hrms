using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

internal sealed record SupportCallTicket(long Id, string Number, int Owner);
internal delegate Task<SupportCallTicket?> ResolveCallTicket(AuthUser user, int? client, bool admin, long id, CancellationToken ct);

// Invitations and short-lived media grants stay in this API process, never in chat history.
internal sealed class SupportCalls(ResolveCallTicket resolveTicket, InternalInterviewTransport media,
    TimeProvider time, ILogger<SupportCalls> logger, EssMessagingRepository? history = null,
    Func<AuthUser, int, CancellationToken, Task<AdminContact?>>? resolveAdmin = null) : BackgroundService
{
    private Task<AdminContact?> PeerAsync(AuthUser user, int id, CancellationToken ct) =>
        resolveAdmin?.Invoke(user, id, ct) ?? history?.AdminPeerAsync(user, id, ct) ?? Task.FromResult<AdminContact?>(null);
    private readonly Dictionary<Guid, Call> calls = new();
    private readonly object gate = new();

    private sealed class Call(SupportCallTicket ticket, int agent, DateTimeOffset now, InternalInterviewOptions connection)
    {
        // Both grants and room cleanup must use the server that received this invitation.
        internal InternalInterviewOptions Connection { get; } = connection;
        internal object MediaGrant(bool admin, InternalInterviewTransport transport) =>
            Connection.SupportRelay is { } relay
                ? new { transport = DevSetuRelay.Name, url = relay.WebSocketUrl }
                : transport.SupportGrant(Room, admin, Connection, Direct);
        internal string? CallerName { get; init; }
        internal bool Direct => CallerName is not null;
        internal bool Includes(int userId) => Agent == userId || ticket.Owner == userId;
        internal Guid Id { get; } = Guid.NewGuid();
        private DateTimeOffset Started { get; } = now;
        internal string Room => Id.ToString("N");
        internal SupportCallTicket Ticket => ticket;
        internal int Agent { get; } = agent;
        internal string State { get; set; } = "starting";
        internal long LogId { get; set; }
        internal DateTimeOffset? Joined { get; set; }
        internal DateTimeOffset LastSaved { get; set; } = now;
        internal int? Duration(DateTimeOffset end) => Joined is { } joined
            ? Math.Max(0, (int)(end - joined).TotalSeconds) : null;
        internal DateTimeOffset AgentSeen { get; set; } = now;
        internal DateTimeOffset OwnerSeen { get; set; } = now;
        internal bool Expired(DateTimeOffset at) => State == "ringing"
            ? at - Started > TimeSpan.FromSeconds(45)
            : at - AgentSeen > TimeSpan.FromSeconds(65) || at - OwnerSeen > TimeSpan.FromSeconds(65);
        internal object View(object? grant = null, bool answering = false) => new { id = Id,
            ticketNumber = Direct && answering ? CallerName : ticket.Number, direct = Direct, incoming = answering, state = State,
            transport = Connection.SupportRelay is null ? "LiveKit" : DevSetuRelay.Name, grant };
    }

    internal async Task<IResult> StartAsync(AuthUser user, int? client, long ticketId, CancellationToken ct, string origin = "")
    {
        if (!EssMessagingRepository.CanSupport(user)) return Results.StatusCode(StatusCodes.Status403Forbidden);
        var ticket = await resolveTicket(user, client, true, ticketId, ct);
        if (ticket is null) return Results.NotFound();
        if (ticket.Owner == user.Id) throw new ArgumentException("You cannot call your own ticket.");
        var connection = await media.SupportOptionsAsync(ct);
        if (connection.SupportRelay is not null) DevSetuRelay.BrowserOrigin(origin);
        return await RingAsync(user, ticket, connection, ct);
    }

    internal async Task<IResult> StartEmployeeAsync(AuthUser user, int? client, int employeeId, CancellationToken ct, string origin)
    {
        if (!EssMessagingRepository.CanSupport(user) || !user.Permissions.Contains("employee.communication.view", StringComparer.OrdinalIgnoreCase))
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        if (client is not > 0 || employeeId <= 0 || history is null) return Results.NotFound();
        var connection = await media.SupportOptionsAsync(ct);
        if (connection.SupportRelay is not null) DevSetuRelay.BrowserOrigin(origin);
        var ticket = await history.EmployeeCallTicketAsync(user, client.Value, employeeId, ct);
        if (ticket is null) return Results.NotFound(new { error = "No eligible ESS account for this employee and client." });
        return await RingAsync(user, ticket, connection, ct);
    }

    internal async Task<IResult> StartAdminAsync(AuthUser user, int id, CancellationToken ct, string origin)
    {
        if (!EssMessagingRepository.CanCallAdmin(user)) return Results.StatusCode(403);
        if (id <= 0 || id == user.Id || await PeerAsync(user, id, ct) is not { } peer)
            return Results.NotFound(new { error = "This admin is not available to call." });
        var connection = await media.SupportOptionsAsync(ct);
        if (connection.SupportRelay is not null) DevSetuRelay.BrowserOrigin(origin);
        return await RingAsync(user, new SupportCallTicket(0, peer.Name, peer.Id), connection, ct, direct: true);
    }

    internal async Task<IResult> IncomingAdminAsync(AuthUser user, CancellationToken ct)
    {
        if (!EssMessagingRepository.CanCallAdmin(user)) return Results.StatusCode(403);
        Call? call;
        lock (gate) call = calls.Values.FirstOrDefault(c => c.Direct && c.Ticket.Owner == user.Id
            && c.State == "ringing" && !c.Expired(time.GetUtcNow()));
        if (call is not null && await PeerAsync(user, call.Agent, ct) is not null)
        {
            lock (gate) if (calls.ContainsKey(call.Id) && call.State == "ringing") return Results.Ok(call.View(answering: true));
        }
        return Results.Ok(new { state = "idle" });
    }

    private async Task<IResult> RingAsync(AuthUser user, SupportCallTicket ticket, InternalInterviewOptions connection, CancellationToken ct, bool direct = false)
    {
        var now = time.GetUtcNow();
        var call = new Call(ticket, user.Id, now, connection) {
            CallerName = direct ? (string.IsNullOrWhiteSpace(user.DisplayName) ? $"User #{user.Id}" : user.DisplayName) : null
        };
        lock (gate)
        {
            if (calls.Values.Any(c => !c.Expired(now) && (c.Includes(ticket.Owner) || c.Includes(user.Id))))
                return Results.Conflict(new { error = "A support call is already in progress." });
            calls.Add(call.Id, call);
        }
        try
        {
            if (!direct && history is not null)
            {
                call.LogId = await history.StartCallLogAsync(ticket, user, now, ct);
                if (call.LogId == 0) logger.LogWarning("FrevDesk call history requires --migrate-ess-messaging");
            }
            lock (gate)
            {
                call.State = "ringing";
                return Results.Ok(call.View());
            }
        }
        catch
        {
            lock (gate) calls.Remove(call.Id);
            throw;
        }
    }

    internal async Task<IResult> IncomingAsync(AuthUser user, int? client, CancellationToken ct)
    {
        Call? call;
        lock (gate) call = calls.Values.FirstOrDefault(c => !c.Direct && c.Ticket.Owner == user.Id && c.State == "ringing" && !c.Expired(time.GetUtcNow()));
        if (call is not null && await resolveTicket(user, client, false, call.Ticket.Id, ct) == call.Ticket)
        {
            lock (gate) if (calls.ContainsKey(call.Id) && call.State == "ringing") return Results.Ok(call.View());
        }
        if (history is not null && await history.MissedCallAsync(user, client, ct) is { } missed)
            return Results.Ok(missed);
        return Results.Ok(new { state = "idle" });
    }

    internal async Task<IResult> ActAsync(AuthUser user, int? client, bool admin, Guid id, string action, CancellationToken ct,
        string origin = "", bool direct = false)
    {
        if (!admin && action is not ("accept" or "decline" or "heartbeat" or "joined" or "end" or "ticket"))
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        // A remote disconnect can cause both browsers to close the same room.
        IResult Missing() => action is "end" or "decline" ? Results.Ok(new { state = "ended" }) : Results.NotFound();
        Call? call;
        lock (gate)
        {
            if (!calls.TryGetValue(id, out call) || call.Direct != direct) return Missing();
            if (direct)
            {
                if (!EssMessagingRepository.CanCallAdmin(user)) return Results.StatusCode(403);
                // Media roles follow the invitation, never a role requested by the browser.
                admin = user.Id == call.Agent;
            }
            if (user.Id != (admin ? call.Agent : call.Ticket.Owner) || (!admin && action == "status"))
                return Missing();
        }
        if (direct)
        {
            if (action is not ("end" or "decline") && await PeerAsync(user, admin ? call.Ticket.Owner : call.Agent, ct) is null)
                return Results.NotFound();
        }
        else if (await resolveTicket(user, client, admin, call.Ticket.Id, ct) != call.Ticket) return Results.NotFound();
        // Each browser requests its own single-use ticket after opening the mic, including on reconnect.
        if (action == "ticket")
        {
            lock (gate)
            {
                if (!calls.ContainsKey(id) || call.State != "connected" || call.Connection.SupportRelay is null
                    || call.Expired(time.GetUtcNow())) return Missing();
            }
            var grant = await media.RelayGrantAsync(call.Connection, call.Room, admin ? "admin" : "employee", origin, ct);
            lock (gate)
            {
                if (!calls.ContainsKey(id) || call.Expired(time.GetUtcNow())) return Missing();
                return Results.Ok(call.View(grant));
            }
        }
        var ended = time.GetUtcNow();
        string? checkpoint = null;
        IResult? response = null;
        lock (gate)
        {
            var now = ended;
            if (!calls.ContainsKey(id) || call.Expired(now)) return Missing();
            if (action == "end" || (!admin && action == "decline" && call.State == "ringing"))
            {
                calls.Remove(id);
                checkpoint = action == "decline" ? "declined" : Outcome(call);
            }
            else if (!admin && action == "accept" && call.State == "ringing")
            {
                if (call.Connection.SupportRelay is not null) DevSetuRelay.BrowserOrigin(origin);
                call.State = "connecting";
                call.OwnerSeen = now;
                checkpoint = "connecting";
            }
            else if (action is "status" or "heartbeat" || (action == "joined" && call.State == "connected"))
            {
                if (admin) call.AgentSeen = now;
                else call.OwnerSeen = now;
                if (action == "joined" && call.Joined is null)
                {
                    call.Joined = now;
                    checkpoint = "connected";
                }
                if (call.State == "connected" && now - call.LastSaved >= TimeSpan.FromSeconds(25))
                    checkpoint = call.Joined.HasValue ? "connected" : "connecting";
                if (checkpoint is not null) call.LastSaved = now;
                response = Results.Ok(call.View(admin && action == "status" && call.State == "connected"
                    ? call.MediaGrant(true, media) : null));
            }
            else return Results.Conflict(new { error = "This call is no longer ringing." });
        }

        if (checkpoint is not null) await SaveAsync(call, checkpoint, ended);
        if (response is not null) return response;
        if (action == "accept")
        {
            try
            {
                if (call.Connection.SupportRelay is null)
                    await media.CreateSupportRoomAsync(call.Room, ct, call.Connection);
                lock (gate)
                {
                    if (calls.ContainsKey(id))
                    {
                        call.State = "connected";
                        return Results.Ok(call.View(call.MediaGrant(false, media), answering: true));
                    }
                }
            }
            catch
            {
                lock (gate) calls.Remove(id);
                await SaveAsync(call, "failed", time.GetUtcNow());
                await CloseAsync(call);
                throw;
            }
        }
        if (call.State == "connected" || action == "accept") await CloseAsync(call);
        return Results.Ok(new { state = "ended" });
    }

    private static string Outcome(Call call) => call.State == "ringing" ? "missed"
        : call.Joined.HasValue ? "completed" : "failed";

    private async Task SaveAsync(Call call, string state, DateTimeOffset at)
    {
        if (history is null || call.LogId == 0) return;
        try { await history.UpdateCallLogAsync(call.LogId, state, call.Duration(at)); }
        catch (Exception error) { logger.LogWarning(error, "Unable to update support call history {Id}", call.LogId); }
    }

    private async Task CloseAsync(Call call)
    {
        if (call.Connection.SupportRelay is not null) return;
        try { await media.CloseRoomAsync(call.Room, CancellationToken.None, call.Connection); }
        catch (InternalInterviewException error) { logger.LogWarning("Support room closure returned {Status}", error.StatusCode); }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5), time);
        var recovery = time.GetUtcNow();
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            Call[] expired;
            lock (gate)
            {
                expired = calls.Values.Where(c => c.Expired(time.GetUtcNow())).ToArray();
                foreach (var call in expired) calls.Remove(call.Id);
            }
            foreach (var call in expired)
            {
                var lastSeen = call.AgentSeen < call.OwnerSeen ? call.AgentSeen : call.OwnerSeen;
                await SaveAsync(call, Outcome(call), lastSeen);
                if (call.State == "connected") await CloseAsync(call);
            }
            if (history is not null && time.GetUtcNow() >= recovery)
            {
                recovery = time.GetUtcNow().AddSeconds(60);
                try { await history.RecoverCallLogsAsync(stoppingToken); }
                catch (Exception error) when (!stoppingToken.IsCancellationRequested)
                { logger.LogWarning(error, "Support call recovery will retry"); }
            }
        }
    }
}
