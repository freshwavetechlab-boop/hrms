using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class EssMessagingEndpoints
{
    internal static bool IsMessagingPath(PathString path) => path.Equals("/api/ess/people", StringComparison.OrdinalIgnoreCase)
        || path.StartsWithSegments("/api/communications/admin-calls", StringComparison.OrdinalIgnoreCase)
        || path.StartsWithSegments("/api/ess/chat", StringComparison.OrdinalIgnoreCase)
        || path.StartsWithSegments("/api/communications/frevoone-support", StringComparison.OrdinalIgnoreCase);

    internal static bool CanUseEssMessaging(AuthUser user) =>
        user.Id > 0 && user.IsActive && !user.MustChangePassword && user.Permissions.Any(permission =>
            permission.Equals("ess.self", StringComparison.OrdinalIgnoreCase)
            || permission.Equals("mss.attendance.manage", StringComparison.OrdinalIgnoreCase));

    public static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        var ess = app.MapGroup("/api/ess").WithTags("ESS messages");
        ess.AddEndpointFilter((context, next) => Guard(context, next, currentUser, adminSide: false));
        ess.MapGet("/people", (EssMessagingRepository repository, HttpContext http, string? q, int? limit, int? offset, int? clientId) =>
            repository.DirectoryAsync(currentUser(http), ReadClient(http, clientId), q, ListLimit(limit), Offset(offset), http.RequestAborted));
        ess.MapGet("/chat/conversations", (EssMessagingRepository repository, HttpContext http, int? clientId, int? limit, int? offset, string? kind) =>
            repository.ConversationsAsync(currentUser(http), ReadClient(http, clientId), http.RequestAborted,
                Math.Clamp(limit ?? 200, 1, 200), Offset(offset), ReadKind(kind)));
        ess.MapPost("/chat/direct", async (EssMessagingRepository repository, HttpContext http, StartEssDirectChat body, int? clientId) =>
            Result(await repository.OpenDirectAsync(currentUser(http), ReadClient(http, clientId), body, http.RequestAborted)));
        ess.MapPost("/chat/support", async (EssMessagingRepository repository, HttpContext http, StartEssSupportTicket body, int? clientId) =>
            Result(await repository.OpenSupportAsync(currentUser(http), ReadClient(http, clientId), body, http.RequestAborted)));
        MapThreads(ess, "/chat/conversations", currentUser, adminSide: false);
        ess.MapGet("/chat/support/calls", (SupportCalls calls, HttpContext http, int? clientId) =>
            calls.IncomingAsync(currentUser(http), ReadClient(http, clientId), http.RequestAborted));
        MapCallActions(ess, "/chat/support", currentUser, false);
        ess.MapPost("/chat/support/missed/{id:long}/{action}", async (EssMessagingRepository repository,
            HttpContext http, long id, string action, int? clientId) =>
            await repository.ResolveMissedAsync(currentUser(http), ReadClient(http, clientId), id, action, http.RequestAborted)
                ? Results.Ok(new { state = "resolved" }) : Results.NotFound());

        var direct = app.MapGroup("/api/communications/admin-calls").WithTags("Admin calls");
        direct.AddEndpointFilter((context, next) => Guard(context, next, currentUser, adminSide: true, direct: true));
        direct.MapGet("/users", (EssMessagingRepository repository, HttpContext http, string? q) =>
            repository.AdminContactsAsync(currentUser(http), null, q, http.RequestAborted));
        direct.MapPost("/users/{userId:int}/calls", (SupportCalls calls, HttpContext http, int userId) =>
            calls.StartAdminAsync(currentUser(http), userId, http.RequestAborted, http.Request.Headers.Origin.ToString()));
        direct.MapGet("/calls", (SupportCalls calls, HttpContext http) =>
            calls.IncomingAdminAsync(currentUser(http), http.RequestAborted));
        direct.MapPost("/calls/{id:guid}/{action}", (SupportCalls calls, HttpContext http, Guid id, string action) =>
            calls.ActAsync(currentUser(http), null, true, id, action, http.RequestAborted,
                http.Request.Headers.Origin.ToString(), direct: true));

        var support = app.MapGroup("/api/communications/frevoone-support").WithTags("FrevoOne Support");
        support.AddEndpointFilter((context, next) => Guard(context, next, currentUser, adminSide: true));
        support.MapGet("/alerts", (EssMessagingRepository repository, HttpContext http, int? clientId) =>
            repository.SupportAlertsAsync(currentUser(http), ReadClient(http, clientId), http.RequestAborted));
        support.MapPost("/{id:long}/calls", (SupportCalls calls, HttpContext http, long id, int? clientId) =>
            calls.StartAsync(currentUser(http), ReadClient(http, clientId), id, http.RequestAborted, http.Request.Headers.Origin.ToString()));
        support.MapPost("/employees/{employeeId:int}/calls", (SupportCalls calls, HttpContext http, int employeeId, int clientId) =>
            calls.StartEmployeeAsync(currentUser(http), ReadClient(http, clientId), employeeId, http.RequestAborted, http.Request.Headers.Origin.ToString()));
        MapCallActions(support, "", currentUser, true);
        support.MapGet("", (EssMessagingRepository repository, HttpContext http, string? q, int? limit, int? offset, int? clientId) =>
            repository.InboxAsync(currentUser(http), ReadClient(http, clientId), q, ListLimit(limit), Offset(offset), http.RequestAborted));
        support.MapGet("/{id:long}/screenshot", async (EssMessagingRepository repository, HttpContext http, long id, int? clientId) =>
        {
            var image = await repository.ScreenshotAsync(currentUser(http), ReadClient(http, clientId), id, http.RequestAborted);
            http.Response.Headers.XContentTypeOptions = "nosniff";
            return image is null ? Results.NotFound() : Results.File(image, EssMessagingRepository.ScreenshotContentType(image));
        });
        MapThreads(support, "", currentUser, adminSide: true);
    }

    private static void MapCallActions(RouteGroupBuilder routes, string prefix, Func<HttpContext, AuthUser> currentUser, bool adminSide)
    {
        routes.MapPost(prefix + "/calls/{id:guid}/{action}", (SupportCalls calls, HttpContext http, Guid id, string action, int? clientId) =>
            calls.ActAsync(currentUser(http), ReadClient(http, clientId), adminSide, id, action, http.RequestAborted,
                http.Request.Headers.Origin.ToString()));
    }

    private static void MapThreads(RouteGroupBuilder routes, string prefix, Func<HttpContext, AuthUser> currentUser, bool adminSide)
    {
        var files = adminSide ? "/{id:long}/attachments" : "/chat/support/{id:long}/attachments";
        routes.MapPost(files, async (EssMessagingRepository repository,
            AttachmentRepository storage, HttpContext http, long id, int? clientId) =>
        {
            if (!http.Request.HasFormContentType) return Results.BadRequest(new { error = "Choose a file." });
            var form = await http.Request.ReadFormAsync(http.RequestAborted);
            return Result(await repository.AttachAsync(storage, currentUser(http), ReadClient(http, clientId),
                adminSide, id, form, http.RequestAborted));
        });
        routes.MapGet(files + "/{message:long}", (EssMessagingRepository repository,
            AttachmentRepository storage, HttpContext http, long id, long message, int? clientId) =>
            repository.ChatDownloadAsync(storage, currentUser(http), ReadClient(http, clientId),
                adminSide, id, message, http.RequestAborted));
        routes.MapGet(prefix + "/{id:long}/messages", async (EssMessagingRepository repository, HttpContext http, long id, int? clientId, long? before, int? limit) =>
            Result(await repository.MessagesAsync(currentUser(http), ReadClient(http, clientId), adminSide, id, before,
                Math.Clamp(limit ?? 60, 1, 100), http.RequestAborted)));
        routes.MapPost(prefix + "/{id:long}/messages", async (EssMessagingRepository repository, HttpContext http, long id, int? clientId, SendEssChatMessage body) =>
            Result(await repository.ReplyAsync(currentUser(http), ReadClient(http, clientId), adminSide, id, body, http.RequestAborted)));
    }

    private static async ValueTask<object?> Guard(EndpointFilterInvocationContext context, EndpointFilterDelegate next,
        Func<HttpContext, AuthUser> currentUser, bool adminSide, bool direct = false)
    {
        var http = context.HttpContext;
        var user = currentUser(http);
        http.Response.Headers.CacheControl = "no-store";
        if (!(direct ? EssMessagingRepository.CanCallAdmin(user) : adminSide ? EssMessagingRepository.CanSupport(user) : CanUseEssMessaging(user)))
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        try { return await next(context); }
        catch (InternalInterviewException error) { return Results.Json(new { error = error.Message }, statusCode: error.StatusCode); }
        catch (UnauthorizedAccessException) { return Results.StatusCode(StatusCodes.Status403Forbidden); }
        catch (ArgumentException error) { return Results.BadRequest(new { error = error.Message }); }
        catch (MySqlException error) when (error.Number == 1146 && error.Message.Contains("ess_", StringComparison.OrdinalIgnoreCase))
        {
            return Results.Json(new { error = "FrevoOne messaging is unavailable until its database migration is applied." },
                statusCode: StatusCodes.Status503ServiceUnavailable);
        }
    }

    private static int? ReadClient(HttpContext http, int? queryClient)
    {
        if (!http.Request.Headers.TryGetValue(SelectedClientScopeMiddleware.Header, out var raw)) return queryClient;
        if (raw.Count != 1 || !int.TryParse(raw.ToString(), out var headerClient) || headerClient <= 0
            || (queryClient.HasValue && queryClient != headerClient))
            throw new ArgumentException("Choose a valid client.");
        return headerClient;
    }
    private static int ListLimit(int? value) => Math.Clamp(value ?? 50, 1, 100);
    private static int Offset(int? value) => Math.Max(value ?? 0, 0);
    private static string? ReadKind(string? value) => value switch
    {
        null or "" => null,
        "Direct" or "Support" => value,
        _ => throw new ArgumentException("Choose a valid conversation kind.")
    };
    private static IResult Result<T>(T? item) where T : class => item is null ? Results.NotFound() : Results.Ok(item);
}
