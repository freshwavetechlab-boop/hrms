using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public sealed class AttendancePayrollScheduledRunner(AuthRepository auth, WorkflowRepository workflows,
    PayRunRepository payRuns, LeaveAttendanceRepository attendance)
{
    internal static bool CanConfigure(AuthUser user) => SelectedClientAccess.IsUnrestrictedAdministrator(user)
        && user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase);

    internal async Task<ScheduledJobRunResult> RunAsync(int clientId, string payPeriod, DateOnly cycleEnd,
        IReadOnlyList<AttendancePayrollOccurrencePolicy> policies, int actorUserId, CancellationToken cancellationToken)
    {
        var actor = actorUserId > 0 ? await auth.GetUserByIdAsync(actorUserId) : null;
        if (actor is null || !CanConfigure(actor) || !SelectedClientAccess.Allows(actor, clientId)
            || !actor.Permissions.Contains("payroll.run", StringComparer.OrdinalIgnoreCase))
            return new ScheduledJobRunResult { FailureCount = 1, Message = "The user who enabled this schedule no longer has payroll run access." };
        if (await WorkflowActionMiddleware.FindRuleAsync(workflows, "POST", "/api/pay-runs") is not null)
            return new ScheduledJobRunResult { FailureCount = 1, Message = "Payroll creation requires your configured approval workflow. Start the run through Regular Run." };

        var queued = new List<int>();
        var issues = new List<string>();
        var skipped = 0;
        foreach (var policy in policies)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                var run = await payRuns.QueueAttendancePayrollAsync(clientId, payPeriod, cycleEnd, policy, attendance,
                    $"Attendance payroll scheduler ({actor.Email})");
                if (run is null) skipped++;
                else queued.Add(run.Id);
            }
            catch (PayRunAttemptConflictException conflict) when (conflict.RunStatus is "AwaitingProcessing" or "Queued" or "Processing")
            {
                throw new AttendancePayrollPendingException(Summarize(queued, skipped, issues)
                    + $" Waiting for payroll run #{conflict.PayRunId} before checking the remaining policies.");
            }
            catch (InvalidOperationException error)
            {
                issues.Add(error.Message);
            }
        }
        return new ScheduledJobRunResult { SuccessCount = queued.Count, FailureCount = issues.Count, Message = Summarize(queued, skipped, issues) };
    }

    private static string Summarize(List<int> queued, int skipped, List<string> issues) =>
        $"Queued {queued.Count} payroll draft(s){(queued.Count == 0 ? "" : $" ({string.Join(", ", queued.Select(id => $"#{id}"))})")}. "
        + $"{skipped} policies had no new payroll-ready employees. {issues.Count} policies need review. "
        + string.Join(" ", issues.Distinct());
}

internal sealed class AttendancePayrollPendingException(string message) : Exception(message);
