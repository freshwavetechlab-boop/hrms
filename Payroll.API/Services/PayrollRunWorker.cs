using Payroll.API.Repositories;

namespace Payroll.API.Services;

public sealed class PayrollRunWorker(PayRunRepository repository, ILogger<PayrollRunWorker> logger) : BackgroundService
{
    // The desktop launcher disables global workers. Only a direct development
    // request may claim its own regular run before it enters the shared queue.
    internal static bool ProcessOnLocalApi(HttpContext context) =>
        context.RequestServices.GetRequiredService<IHostEnvironment>().IsDevelopment()
        && !context.RequestServices.GetRequiredService<IConfiguration>().GetValue("BackgroundWorkers:Enabled", true)
        && context.Connection.RemoteIpAddress is { } peer && System.Net.IPAddress.IsLoopback(peer)
        && context.Request.Host.Host.ToLowerInvariant() is "localhost" or "127.0.0.1" or "[::1]" or "::1";

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                await repository.ProcessQueuedAsync(1);
            }
            catch (Exception exception)
            {
                logger.LogError(exception, "Payroll run worker failed while processing queued payroll.");
            }

            try
            {
                await Task.Delay(TimeSpan.FromSeconds(5), stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
        }
    }
}
