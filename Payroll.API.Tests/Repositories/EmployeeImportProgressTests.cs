using System.Threading.Channels;
using Payroll.API.Repositories;

namespace Payroll.API.Tests.Repositories;

public sealed class EmployeeImportProgressTests
{
    [Fact]
    public async Task EveryTwoSecondsPublishesTheLatestCountsIncludingSkippedRows()
    {
        var clock = new ProgressClock();
        var writes = Channel.CreateUnbounded<(int Completed, int Inserted, int Updated)>();
        await using var progress = new EmployeeRepository.ImportProgressWriter(
            (c, i, u) => writes.Writer.WriteAsync((c, i, u)).AsTask(), clock);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        await progress.ReportAsync(1, 1, 0);
        await progress.ReportAsync(2, 1, 1);
        await progress.ReportAsync(3, 1, 1); // one rejected row
        Assert.False(writes.Reader.TryRead(out _));
        clock.Tick();
        Assert.Equal((3, 1, 1), await writes.Reader.ReadAsync(timeout.Token));
        await progress.ReportAsync(4, 2, 1);
        clock.Tick();
        Assert.Equal((4, 2, 1), await writes.Reader.ReadAsync(timeout.Token));
        Assert.False(writes.Reader.TryRead(out _));
    }

    [Fact]
    public async Task FinalOutcomeWaitsForInFlightCheckpointAndSupersedesPendingCounts()
    {
        var clock = new ProgressClock();
        var began = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var writes = new List<int>();
        var progress = new EmployeeRepository.ImportProgressWriter(async (count, _, _) =>
        {
            began.SetResult();
            await release.Task;
            writes.Add(count);
        }, clock);
        await progress.ReportAsync(1, 1, 0);
        clock.Tick();
        await began.Task.WaitAsync(TimeSpan.FromSeconds(5));
        await progress.ReportAsync(2, 2, 0);
        clock.Tick();
        var stopping = progress.DisposeAsync();
        Assert.False(stopping.IsCompleted);
        release.SetResult();
        await stopping;
        Assert.Equal([1], writes);
    }

    [Fact]
    public async Task AShortBatchDoesNotNeedAnIntermediateDatabaseWrite()
    {
        var writes = 0;
        await using (var progress = new EmployeeRepository.ImportProgressWriter((_, _, _) =>
                     { writes++; return Task.CompletedTask; }, new ProgressClock()))
        {
            for (var i = 1; i <= 400; i++) await progress.ReportAsync(i, i, 0);
        }
        Assert.Equal(0, writes);
    }

    private sealed class ProgressClock : TimeProvider
    {
        internal Action Tick { get; private set; } = null!;
        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            Assert.Equal(TimeSpan.FromSeconds(2), dueTime);
            Assert.Equal(dueTime, period);
            Tick = () => callback(state);
            return new Timer(callback, state, Timeout.Infinite, Timeout.Infinite);
        }
    }
}
