using Microsoft.Extensions.Caching.Memory;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

public sealed class DraftResumePrefillService(
    RecruitmentFormRepository forms, RecruitmentTalentRepository talent, AttachmentRepository attachments,
    AttachmentStorageService storage, IHostApplicationLifetime lifetime, ILogger<DraftResumePrefillService> logger) : IDisposable
{
    public sealed record Preview(string ParsingStatus, IReadOnlyList<PublicFormValue> SuggestedValues, string PreviewText = "");
    private sealed record Key(long SubmissionId, Guid AttachmentId, bool EnableAiParsing);
    private static readonly Preview Pending = new("Pending", []);
    private readonly MemoryCache completed = new(new MemoryCacheOptions { SizeLimit = 128 });
    private readonly HashSet<Key> running = [];

    // Callers authorize the current draft and attachment on each request. The stored CV is
    // the source of truth, so a cache miss after a restart can regenerate the same preview.
    public Preview GetOrStart(PublicResumeParsingContext scope, Guid publicId)
    {
        var key = new Key(scope.SubmissionId, publicId, scope.EnableAiParsing);
        lock (running)
        {
            if (completed.TryGetValue<Preview>(key, out var preview) && preview is not null) return preview;
            if (running.Count >= 4 || !running.Add(key)) return Pending;
            _ = Task.Run(() => ParseAsync(key, scope));
        }
        return Pending;
    }

    private async Task ParseAsync(Key key, PublicResumeParsingContext scope)
    {
        var preview = new Preview("NeedsReview", []);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(lifetime.ApplicationStopping);
        timeout.CancelAfter(TimeSpan.FromMinutes(12));
        try
        {
            var (file, server, _) = await attachments.GetPublicFormFileForContentAsync(
                key.AttachmentId, scope.SubmissionId, scope.ClientId, "background-worker", "Draft resume prefill");
            if (file is null || server is null) return;
            await using var handle = await storage.OpenReadAsync(server, file.StorageKey, timeout.Token);
            var parse = await talent.ParseResumeDraftAsync(handle.Stream, file, scope.ClientId, scope.PositionId, scope.EnableAiParsing, timeout.Token);
            preview = new(parse.Status, await forms.BuildResumePrefillValuesAsync(scope.SubmissionId, parse),
                parse.Text.Length <= 30000 ? parse.Text : parse.Text[..30000]);
        }
        catch (Exception ex) when (!lifetime.ApplicationStopping.IsCancellationRequested)
        {
            logger.LogWarning(ex, "Draft resume prefill failed for submission {SubmissionId}.", scope.SubmissionId);
        }
        catch (OperationCanceledException) when (lifetime.ApplicationStopping.IsCancellationRequested) { }
        finally
        {
            lock (running)
            {
                running.Remove(key);
                if (!lifetime.ApplicationStopping.IsCancellationRequested)
                    completed.Set(key, preview, new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(30) });
            }
        }
    }

    public void Dispose() => completed.Dispose();
}
