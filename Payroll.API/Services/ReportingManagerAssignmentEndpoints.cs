using System.Data;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public static class ReportingManagerAssignmentEndpoints
{
    public static void MapReportingManagerAssignments(this WebApplication app, Func<HttpContext, AuthUser> currentUser)
    {
        const string directory = "/api/workflows/reporting-managers";
        app.MapGet(directory + "/assignment-options", async (int clientId, HttpContext context, EmployeeRepository employees) =>
            ReportingManagerEndpoints.CanUseDirectory(currentUser(context), clientId)
                ? Results.Ok(await employees.GetManagerAssignmentOptionsAsync(clientId)) : Results.StatusCode(403));
        app.MapPost(directory + "/{managerId:int:min(1)}/assign", async (int managerId, EmployeeRepository.ManagerAssignmentRequest request, HttpContext context, EmployeeRepository employees) =>
        {
            var actor = currentUser(context);
            if (!ReportingManagerEndpoints.CanUseDirectory(actor, request.ClientId)) return Results.StatusCode(403);
            try { return Results.Ok(await employees.AssignReportingManagerAsync(managerId, request, actor.Email)); }
            catch (ArgumentException error) { return Results.BadRequest(new { error = error.Message }); }
            catch (DBConcurrencyException error) { return Results.Conflict(new { error = error.Message }); }
            catch (InvalidOperationException error) { return Results.Conflict(new { error = error.Message }); }
        });
    }
}
