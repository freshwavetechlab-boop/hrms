using Payroll.API.Repositories;

namespace Payroll.API.Services;

public sealed class InternalInterviewAiWorker(IConfiguration configuration, InternalInterviewRepository repository,
    InternalInterviewAiService ai, ILogger<InternalInterviewAiWorker> logger) : BackgroundService
{
    // A slow post-call report must not hold up the next live question.
    protected override Task ExecuteAsync(CancellationToken stoppingToken) =>
        Task.WhenAll(RunQueueAsync(true, stoppingToken), RunQueueAsync(false, stoppingToken));

    private async Task RunQueueAsync(bool live, CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(live ? 1 : 3));
        var options = new ParallelOptions { MaxDegreeOfParallelism = live ? 3 : 1, CancellationToken = stoppingToken };
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            if (!configuration.GetValue("InternalInterviews:Enabled", false)) continue;
            try
            {
                await Parallel.ForEachAsync(await repository.PendingAiAsync(live), options, async (id, ct) =>
                {
                    try { await repository.ProcessAiAsync(id, ai, ct, live); }
                    catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { throw; }
                    catch (Exception error) { logger.LogWarning("Internal interview {InterviewId} AI work failed ({ErrorType}); no hiring result changed.", id, error.GetType().Name); }
                });
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception error) { logger.LogWarning("Internal interview AI queue unavailable ({ErrorType}).", error.GetType().Name); }
        }
    }
}
