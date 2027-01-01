using System.Security.Cryptography;
using Payroll.API.Models;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

// Private recording volume; reuse existing attachment containment/read/delete primitives.
public sealed class InternalInterviewMediaStore(IConfiguration configuration, AttachmentStorageService storage)
{
    private InternalInterviewOptions Options => configuration.GetSection("InternalInterviews").Get<InternalInterviewOptions>() ?? new();
    public long MaxBytes => Math.Clamp(Options.MaxRecordingBytes, 1024 * 1024, 4L * 1024 * 1024 * 1024);
    public void ValidateRoot()
    {
        Require(Path.IsPathFullyQualified(Options.RecordingDirectory), "Configure the API's private shared recording directory.", 503);
        var directory = new DirectoryInfo(Options.RecordingDirectory);
        Require(directory.Exists && directory.Parent is not null, "The private recording volume is unavailable; recording cannot start.", 503);
    }
    public void CheckWritable()
    {
        ValidateRoot();
        var probe = Path.Combine(Options.RecordingDirectory, Guid.NewGuid().ToString("N") + ".probe");
        try
        {
            using var check = new FileStream(probe, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { throw new InternalInterviewException(503, "The private recording directory must be writable by Payroll.API."); }
    }

    private string SafeKey(string key)
    {
        ValidateRoot();
        Require(key.Length is 36 or 37 && key[32..] is ".mp4" or ".m4a" or ".webm" or ".ogg" or ".wav"
            && Guid.TryParseExact(key[..32], "N", out _), "Invalid recording identifier.");
        var file = new FileInfo(Path.Combine(Options.RecordingDirectory, key));
        Require(file.LinkTarget is null, "Recording symlinks are not permitted.", 403);
        return key;
    }
    internal async Task WriteClipAsync(InterviewVoiceClip clip, CancellationToken ct)
    {
        using var stream = new MemoryStream(clip.Audio, writable: false);
        var submitted = new DateTimeOffset(clip.TranscribedAtUtc, TimeSpan.Zero);
        await ImportAsync(clip.StorageKey, stream,
            new(clip.Audio.Length, Convert.ToHexString(SHA256.HashData(clip.Audio)), submitted, submitted), ct);
    }
    internal async Task ImportAsync(string key, Stream source, MeetingRecording expected, CancellationToken ct)
    {
        var path = Path.Combine(Options.RecordingDirectory, SafeKey(key));
        Require(expected.SizeBytes > 0 && expected.SizeBytes <= MaxBytes, "Recording exceeds the configured size limit.", 413);
        const string invalid = "Recording length or checksum did not match the FrevMeet manifest.";
        // The room lease serializes retries. Discard unfinished downloads after a process restart.
        var temporary = path + ".partial";
        File.Delete(temporary);
        if (File.Exists(path))
        {
            await using var existing = File.OpenRead(path);
            Require(existing.Length == expected.SizeBytes && string.Equals(Convert.ToHexString(await SHA256.HashDataAsync(existing, ct)),
                expected.Sha256, StringComparison.OrdinalIgnoreCase), invalid, 502);
            return;
        }
        try
        {
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            long total = 0;
            await using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, true))
            {
                var buffer = new byte[65536];
                int read;
                while ((read = await source.ReadAsync(buffer, ct)) > 0)
                {
                    total += read;
                    Require(total <= expected.SizeBytes, invalid, 502);
                    hash.AppendData(buffer, 0, read);
                    await output.WriteAsync(buffer.AsMemory(0, read), ct);
                }
            }
            Require(total == expected.SizeBytes && string.Equals(Convert.ToHexString(hash.GetHashAndReset()), expected.Sha256,
                StringComparison.OrdinalIgnoreCase), invalid, 502);
            File.Move(temporary, path);
        }
        finally { File.Delete(temporary); }
    }

    // This is an explicitly configured private shared volume, not the API_LOCAL App_Data directory.
    private AttachmentStorageServer Server => new() { StorageType = "MountedFileSystem", BasePath = Options.RecordingDirectory };
    public long GetSize(string key) => new FileInfo(Path.Combine(Options.RecordingDirectory, SafeKey(key))).Length;
    public Task<AttachmentFileHandle> OpenAsync(string key, CancellationToken ct) => storage.OpenReadAsync(Server, SafeKey(key), ct);
    public Task DeleteAsync(string key, CancellationToken ct)
    {
        var path = Path.Combine(Options.RecordingDirectory, SafeKey(key));
        File.Delete(path + ".partial");
        return File.Exists(path) ? storage.DeletePathAsync(Server, key, ct) : Task.CompletedTask;
    }
}
