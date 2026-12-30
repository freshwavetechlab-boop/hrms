using Microsoft.AspNetCore.Http.Features;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class EmployeeWhatsAppEndpoints
{
    public static void Map(WebApplication app, Func<HttpContext, AuthUser> currentUser,
        Func<HttpContext,string,bool> hasPermission, Func<HttpContext,int,bool> canAccessClient)
    {
        var connection = app.MapGroup("/api/communication-settings/providers/{id:long}/whatsapp");
        connection.AddEndpointFilter(Respond);
        connection.MapPost("/{action}", async Task<IResult> (long id, string action, HttpContext http,
            CommunicationRepository repository, OpenWaGateway gateway, CancellationToken ct) =>
        {
            if (!hasPermission(http, "settings.manage")) return Results.StatusCode(403);
            if (action is not ("status" or "pair" or "stop")) return Results.NotFound();
            var ctx = await repository.WhatsAppSettings(id, currentUser(http));
            return ctx == null ? Results.NotFound() : Results.Ok(await gateway.Connect(ctx, action, ct));
        });

        var chat = app.MapGroup("/api/employees/{employeeId:int}/whatsapp");
        chat.AddEndpointFilter(Respond);
        chat.AddEndpointFilter(async (invocation, next) =>
        {
            var http = invocation.HttpContext;
            if (!int.TryParse(http.Request.Query["clientId"], out var clientId) || clientId <= 0
                || !canAccessClient(http, clientId) || !hasPermission(http, "employee.communication.view")
                || (HttpMethods.IsPost(http.Request.Method) && !hasPermission(http, "employee.communication.send")))
                return Results.StatusCode(403);
            return await next(invocation);
        });
        chat.MapGet("", async (int employeeId, int clientId, int? limit, CommunicationRepository repository,
            OpenWaGateway gateway, HttpContext http, CancellationToken ct) =>
        {
            var contact = await repository.WhatsAppContact(clientId, employeeId);
            var session = await gateway.Ready(contact.Provider, ct);
            var count = Math.Clamp(limit ?? 50, 1, 500);
            var messages = await gateway.History(contact.Provider, session, contact.Phone, count, ct);
            await repository.SyncWhatsApp(contact, messages);
            return Results.Ok(new { contact.Phone, sender = session.Phone, messages, more = messages.Length >= count && count < 500,
                canSend = hasPermission(http, "employee.communication.send") &&
                    !http.RequestServices.GetRequiredService<IConfiguration>().GetValue<bool>("OutboundDelivery:Suppressed") });
        });
        chat.MapGet("/media", async (int employeeId, int clientId, string phone, string sender, string messageId,
            CommunicationRepository repository, OpenWaGateway gateway, CancellationToken ct) =>
        {
            var contact = await repository.WhatsAppContact(clientId, employeeId);
            var session = await gateway.Ready(contact.Provider, ct);
            CheckNumbers(sender, phone, session, contact);
            var file = await gateway.Media(contact.Provider, session, phone, messageId, ct);
            return Results.File(file.Bytes, file.Mime, "attachment", enableRangeProcessing: true);
        });
        chat.MapPost("/send", async (int employeeId, int clientId, HttpContext http, CommunicationRepository repository,
            OpenWaGateway gateway, CancellationToken ct) =>
        {
            var limit = http.Features.Get<IHttpMaxRequestBodySizeFeature>();
            if (limit is { IsReadOnly: false }) limit.MaxRequestBodySize = OpenWaGateway.FileLimit + 128 * 1024;
            if (!http.Request.HasFormContentType) throw new WhatsAppProblem("Choose a message or attachment.");
            var form = await http.Request.ReadFormAsync(ct);
            var user = currentUser(http);
            var key = Key(user.Id, employeeId, form["requestId"].ToString());
            var contact = await repository.WhatsAppContact(clientId, employeeId);
            var session = await gateway.Ready(contact.Provider, ct);
            CheckNumbers(form["sender"].ToString(), form["phone"].ToString(), session, contact);
            WhatsAppFile? file = null;
            if (form.Files.Count > 1) throw new WhatsAppProblem("Send each attachment separately.");
            if (form.Files.Count == 1)
            {
                var upload = form.Files[0];
                await using var stream = upload.OpenReadStream();
                file = new(upload.FileName, string.IsNullOrEmpty(upload.ContentType) ? "application/octet-stream" : upload.ContentType,
                    await OpenWaGateway.ReadFile(stream, ct), form["mode"].ToString());
            }
            var id = await repository.SendWhatsApp(gateway, session, contact, user, key, form["text"].ToString().Trim(), file, ct);
            return Results.Ok(new { id });
        });
        chat.MapPost("/action", async (int employeeId, int clientId, string sender, string phone, HttpContext http,
            CommunicationRepository repository, OpenWaGateway gateway, WhatsAppAction action, CancellationToken ct) =>
        {
            if (http.RequestServices.GetRequiredService<IConfiguration>().GetValue<bool>("OutboundDelivery:Suppressed"))
                throw new WhatsAppProblem("Delivery is disabled on this server.");
            var key = Key(currentUser(http).Id, employeeId, action.RequestId);
            var contact = await repository.WhatsAppContact(clientId, employeeId);
            var session = await gateway.Ready(contact.Provider, ct);
            CheckNumbers(sender, phone, session, contact);
            return Results.Ok(new { link = await gateway.Control(contact.Provider, session, phone, action, key, ct) });
        });
    }

    private static void CheckNumbers(string sender, string phone, WhatsAppSession session, EmployeeWhatsAppContact contact)
    {
        if (sender != session.Phone || phone != contact.Phone)
            throw new WhatsAppProblem("The employee or business number changed. Reopen this conversation.");
    }

    private static string Key(int user, int employee, string request) => Guid.TryParse(request, out var id)
        ? $"hrms-chat-{user}-{employee}-{id:N}" : throw new WhatsAppProblem("Refresh the chat before sending.");

    private static async ValueTask<object?> Respond(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        context.HttpContext.Response.Headers.CacheControl = "no-store";
        try { return await next(context); }
        catch (WhatsAppProblem e) { return Results.BadRequest(new { error = e.Message }); }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or System.Text.Json.JsonException)
        {
            return Results.Json(new { error = "WhatsApp did not respond. Check the connection and refresh the chat before sending again." }, statusCode: 502);
        }
    }
}
