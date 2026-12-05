using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class EmployeeBulkAnnualCtcEndpoints
{
    public sealed record AnnualCtcRequest(int[]? EmployeeIds, string? AnnualCtc);

    public static void MapEmployeeBulkAnnualCtc(this WebApplication app) =>
        app.MapPost("/api/employees/bulk-annual-ctc", async (int clientId, AnnualCtcRequest request, EmployeeRepository repository, HttpContext context) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            if (context.Items["User"] is not AuthUser actor || !EmployeeRepository.CanManageClientRoster(actor, clientId))
                return Results.StatusCode(403);
            try { return Results.Ok(await repository.SetAnnualCtcAsync(clientId, request.EmployeeIds, request.AnnualCtc, actor, context.RequestAborted)); }
            catch (InvalidOperationException error) { return Results.BadRequest(new { error = error.Message }); }
            catch (MySqlConnector.MySqlException) { return Results.Json(new { error = "The selected salaries could not be updated. Refresh Basic Pay and retry." }, statusCode: 503); }
        }).WithName("SetSelectedEmployeesAnnualCtc");
}
