using Payroll.API.Repositories;

namespace Payroll.API.Services;

// Keep file transfers off the live-room maintenance loop. At most one transfer per API instance.
public sealed class FrevMeetCaptureWorker(IConfiguration configuration, InternalInterviewRepository repository,
    InternalInterviewTransport transport, InternalInterviewMediaStore media, ILogger<FrevMeetCaptureWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            if (!InternalInterviewRuntimeState.Read(configuration).Maintenance) continue;
            try
            {
                foreach (var id in await repository.PendingCaptureAsync())
                    await repository.ReconcileMediaAsync(id, transport, media, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception error)
            {
                logger.LogWarning("FrevMeet capture processing will retry ({ErrorType}).", error.GetType().Name);
            }
        }
    }
}
