using System.Net.Http.Headers;
using Payroll.API.Models;

namespace Payroll.API.Services;

public class AttachmentStorageService(
    IHttpClientFactory httpClientFactory,
    IWebHostEnvironment environment,
    IConfiguration configuration,
    GoogleDriveOAuthService googleDrive)
{
    public async Task<string> UpsertPathAsync(AttachmentStorageServer server, string storagePath, Stream content, CancellationToken cancellationToken)
    {
        if (IsFileSystem(server))
        {
            var fullPath = ResolveFilePath(server, storagePath);
            var directory = Path.GetDirectoryName(fullPath) ?? throw new InvalidOperationException("Attachment directory is invalid.");
            Directory.CreateDirectory(directory);
            var temporaryPath = $"{fullPath}.{Guid.NewGuid():N}.uploading";
            try
            {
                await using (var target = new FileStream(temporaryPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, FileOptions.Asynchronous | FileOptions.SequentialScan))
                    await content.CopyToAsync(target, cancellationToken);
                File.Move(temporaryPath, fullPath, true);
            }
            finally
            {
                if (File.Exists(temporaryPath)) File.Delete(temporaryPath);
            }
            return storagePath;
        }

        if (server.StorageType.Equals("HttpFileServer", StringComparison.OrdinalIgnoreCase))
        {
            using var request = CreateRemoteRequest(server, HttpMethod.Put, storagePath);
            request.Content = new StreamContent(content);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            using var response = await httpClientFactory.CreateClient(nameof(AttachmentStorageService)).SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"Remote file server rejected the upload ({(int)response.StatusCode}).");
            return storagePath;
        }

        if (server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
            return await googleDrive.UpsertPathAsync(server, storagePath, content, cancellationToken);

        throw new InvalidOperationException($"Storage type '{server.StorageType}' is not supported.");
    }

    public async Task<AttachmentFileHandle?> TryOpenPathAsync(AttachmentStorageServer server, string storagePath, CancellationToken cancellationToken)
    {
        if (IsFileSystem(server))
        {
            var fullPath = ResolveFilePath(server, storagePath);
            if (!File.Exists(fullPath)) return null;
            return new AttachmentFileHandle(new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, FileOptions.Asynchronous | FileOptions.SequentialScan));
        }

        if (server.StorageType.Equals("HttpFileServer", StringComparison.OrdinalIgnoreCase))
        {
            var request = CreateRemoteRequest(server, HttpMethod.Get, storagePath);
            var response = await httpClientFactory.CreateClient(nameof(AttachmentStorageService)).SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            request.Dispose();
            if (response.StatusCode == System.Net.HttpStatusCode.NotFound)
            {
                response.Dispose();
                return null;
            }
            if (!response.IsSuccessStatusCode)
            {
                response.Dispose();
                throw new InvalidOperationException($"Remote file server rejected the read ({(int)response.StatusCode}).");
            }
            return new AttachmentFileHandle(await response.Content.ReadAsStreamAsync(cancellationToken), response);
        }

        if (server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
            return await googleDrive.TryOpenPathAsync(server, storagePath, cancellationToken);

        throw new InvalidOperationException($"Storage type '{server.StorageType}' is not supported.");
    }

    public async Task DeletePathAsync(AttachmentStorageServer server, string storagePath, CancellationToken cancellationToken)
    {
        if (IsFileSystem(server))
        {
            var fullPath = ResolveFilePath(server, storagePath);
            if (File.Exists(fullPath)) File.Delete(fullPath);
            return;
        }

        if (server.StorageType.Equals("HttpFileServer", StringComparison.OrdinalIgnoreCase))
        {
            using var request = CreateRemoteRequest(server, HttpMethod.Delete, storagePath);
            using var response = await httpClientFactory.CreateClient(nameof(AttachmentStorageService)).SendAsync(request, cancellationToken);
            if (!response.IsSuccessStatusCode && response.StatusCode != System.Net.HttpStatusCode.NotFound)
                throw new InvalidOperationException($"Remote file server rejected deletion ({(int)response.StatusCode}).");
            return;
        }

        if (server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
        {
            await googleDrive.DeletePathAsync(server, storagePath, cancellationToken);
            return;
        }

        throw new InvalidOperationException($"Storage type '{server.StorageType}' is not supported.");
    }

    public async Task<string> WriteAsync(AttachmentStorageServer server, string storageKey, Stream content, CancellationToken cancellationToken)
    {
        if (IsFileSystem(server))
        {
            var fullPath = ResolveFilePath(server, storageKey);
            var directory = Path.GetDirectoryName(fullPath) ?? throw new InvalidOperationException("Attachment directory is invalid.");
            Directory.CreateDirectory(directory);
            var temporaryPath = $"{fullPath}.{Guid.NewGuid():N}.uploading";
            try
            {
                await using (var target = new FileStream(temporaryPath, FileMode.CreateNew, FileAccess.Write, FileShare.None, 81920, FileOptions.Asynchronous | FileOptions.SequentialScan))
                    await content.CopyToAsync(target, cancellationToken);
                File.Move(temporaryPath, fullPath, false);
            }
            finally
            {
                if (File.Exists(temporaryPath)) File.Delete(temporaryPath);
            }
            return storageKey;
        }

        if (server.StorageType.Equals("HttpFileServer", StringComparison.OrdinalIgnoreCase))
        {
            using var request = CreateRemoteRequest(server, HttpMethod.Put, storageKey);
            request.Content = new StreamContent(content);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            using var response = await httpClientFactory.CreateClient(nameof(AttachmentStorageService)).SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException($"Remote file server rejected the upload ({(int)response.StatusCode}).");
            return storageKey;
        }

        if (server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
            return await googleDrive.WriteAsync(server, storageKey, content, cancellationToken);

        throw new InvalidOperationException($"Storage type '{server.StorageType}' is not supported.");
    }

    public async Task<AttachmentFileHandle> OpenReadAsync(AttachmentStorageServer server, string storageKey, CancellationToken cancellationToken)
    {
        if (FinalOfferRenderSnapshot.IsGenerated(storageKey))
            return await FinalOfferRenderSnapshot.OpenAsync(configuration.GetConnectionString("Default"), storageKey, cancellationToken);

        if (IsFileSystem(server))
        {
            var fullPath = ResolveFilePath(server, storageKey);
            if (!File.Exists(fullPath)) throw new FileNotFoundException("Attachment file was not found.");
            var stream = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.Read, 81920, FileOptions.Asynchronous | FileOptions.SequentialScan);
            return new AttachmentFileHandle(stream);
        }

        if (server.StorageType.Equals("HttpFileServer", StringComparison.OrdinalIgnoreCase))
        {
            var request = CreateRemoteRequest(server, HttpMethod.Get, storageKey);
            var response = await httpClientFactory.CreateClient(nameof(AttachmentStorageService)).SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            request.Dispose();
            if (!response.IsSuccessStatusCode)
            {
                response.Dispose();
                throw new FileNotFoundException("Remote attachment file was not found.");
            }
            return new AttachmentFileHandle(await response.Content.ReadAsStreamAsync(cancellationToken), response);
        }

        if (server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
            return await googleDrive.OpenReadAsync(server, storageKey, cancellationToken);

        throw new InvalidOperationException($"Storage type '{server.StorageType}' is not supported.");
    }

    public async Task DeleteAsync(AttachmentStorageServer server, string storageKey, CancellationToken cancellationToken)
    {
        if (FinalOfferRenderSnapshot.IsGenerated(storageKey)) return;

        if (IsFileSystem(server))
        {
            var fullPath = ResolveFilePath(server, storageKey);
            if (File.Exists(fullPath)) File.Delete(fullPath);
            return;
        }

        if (server.StorageType.Equals("HttpFileServer", StringComparison.OrdinalIgnoreCase))
        {
            using var request = CreateRemoteRequest(server, HttpMethod.Delete, storageKey);
            using var response = await httpClientFactory.CreateClient(nameof(AttachmentStorageService)).SendAsync(request, cancellationToken);
            if (!response.IsSuccessStatusCode && response.StatusCode != System.Net.HttpStatusCode.NotFound)
                throw new InvalidOperationException($"Remote file server rejected deletion ({(int)response.StatusCode}).");
            return;
        }

        if (server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
        {
            await googleDrive.DeleteAsync(server, storageKey, cancellationToken);
            return;
        }
    }

    public async Task<AttachmentStorageHealthResult> TestAsync(AttachmentStorageServer server, CancellationToken cancellationToken)
    {
        try
        {
            if (IsFileSystem(server))
            {
                var root = ResolveRoot(server);
                Directory.CreateDirectory(root);
                var probe = Path.Combine(root, $".attachment-health-{Guid.NewGuid():N}.tmp");
                await File.WriteAllTextAsync(probe, "ok", cancellationToken);
                File.Delete(probe);
                var drive = TryDriveInfo(root);
                return new AttachmentStorageHealthResult
                {
                    Healthy = true,
                    Status = "Healthy",
                    Message = "Folder is reachable and writable.",
                    AvailableBytes = drive?.AvailableFreeSpace,
                    TotalBytes = drive?.TotalSize
                };
            }

            if (server.StorageType.Equals("HttpFileServer", StringComparison.OrdinalIgnoreCase))
            {
                var url = $"{server.ServiceUrl.TrimEnd('/')}/health";
                using var request = new HttpRequestMessage(HttpMethod.Get, url);
                AddCredential(request, server);
                using var response = await httpClientFactory.CreateClient(nameof(AttachmentStorageService)).SendAsync(request, cancellationToken);
                return new AttachmentStorageHealthResult
                {
                    Healthy = response.IsSuccessStatusCode,
                    Status = response.IsSuccessStatusCode ? "Healthy" : "Unhealthy",
                    Message = response.IsSuccessStatusCode ? "Remote file server is reachable." : $"Health check returned {(int)response.StatusCode}."
                };
            }

            if (server.StorageType.Equals(GoogleDriveOAuthService.StorageType, StringComparison.OrdinalIgnoreCase))
                return await googleDrive.TestAsync(server, cancellationToken);

            return new AttachmentStorageHealthResult { Healthy = false, Status = "Unsupported", Message = $"Storage type '{server.StorageType}' is not supported." };
        }
        catch (Exception exception)
        {
            return new AttachmentStorageHealthResult { Healthy = false, Status = "Unhealthy", Message = exception.Message };
        }
    }

    public string ResolveRoot(AttachmentStorageServer server)
    {
        // API_LOCAL is shared through the database, but its physical path belongs
        // to the API instance that is currently running. Never reuse a Linux
        // container path on a Windows development host (or vice versa).
        var isApiLocal = server.ServerCode.Equals("API_LOCAL", StringComparison.OrdinalIgnoreCase);
        if (isApiLocal && !string.IsNullOrWhiteSpace(configuration["UPLOAD_DIR"]))
        {
            // A dedicated upload mount is an explicit API_LOCAL root override.
            // Keep database keys relative; ResolveFilePath still confines every
            // read/write/delete to this directory. Other servers and the data
            // protection key directory retain their existing configuration.
            return ResolveConfiguredPath("UPLOAD_DIR", Path.Combine("App_Data", "attachments"));
        }

        var resolved = isApiLocal
            ? ResolveConfiguredPath("AttachmentStorage:RootPath", Path.Combine("App_Data", "attachments"))
            : ResolvePath(server.BasePath, Path.Combine("App_Data", "attachments"));
        if (!server.StorageType.Equals("LocalFileSystem", StringComparison.OrdinalIgnoreCase)) return resolved;

        var allowedRoot = ResolveConfiguredPath("AttachmentStorage:DataRootPath", "App_Data");
        var comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        var prefix = allowedRoot.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!resolved.Equals(allowedRoot, comparison) && !resolved.StartsWith(prefix, comparison))
            throw new InvalidOperationException($"Local attachment storage must stay under the configured data root '{allowedRoot}'. Use MountedFileSystem for an external volume.");
        return resolved;
    }

    private string ResolveConfiguredPath(string configurationKey, string fallbackRelativePath) =>
        ResolvePath(configuration[configurationKey], fallbackRelativePath, normalizeContainerPath: true);

    private string ResolvePath(string? configuredPath, string fallbackRelativePath, bool normalizeContainerPath = false)
    {
        var path = string.IsNullOrWhiteSpace(configuredPath) ? fallbackRelativePath : configuredPath.Trim();
        if (normalizeContainerPath && OperatingSystem.IsWindows())
        {
            var portable = path.Replace('\\', '/');
            if (portable.Equals("/app", StringComparison.OrdinalIgnoreCase) ||
                portable.StartsWith("/app/", StringComparison.OrdinalIgnoreCase))
            {
                var relative = portable.Length == 4 ? "" : portable[5..];
                path = string.IsNullOrWhiteSpace(relative)
                    ? environment.ContentRootPath
                    : Path.Combine(environment.ContentRootPath, relative.Replace('/', Path.DirectorySeparatorChar));
            }
        }

        return Path.GetFullPath(Path.IsPathRooted(path) ? path : Path.Combine(environment.ContentRootPath, path));
    }

    private string ResolveFilePath(AttachmentStorageServer server, string storageKey)
    {
        var root = ResolveRoot(server);
        var safeKey = storageKey.Replace('\\', '/').TrimStart('/');
        var fullPath = Path.GetFullPath(Path.Combine(root, safeKey.Replace('/', Path.DirectorySeparatorChar)));
        var prefix = root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!fullPath.StartsWith(prefix, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal))
            throw new InvalidOperationException("Attachment storage path is invalid.");
        return fullPath;
    }

    private static bool IsFileSystem(AttachmentStorageServer server) =>
        server.StorageType.Equals("LocalFileSystem", StringComparison.OrdinalIgnoreCase) ||
        server.StorageType.Equals("MountedFileSystem", StringComparison.OrdinalIgnoreCase);

    private static HttpRequestMessage CreateRemoteRequest(AttachmentStorageServer server, HttpMethod method, string storageKey)
    {
        if (string.IsNullOrWhiteSpace(server.ServiceUrl)) throw new InvalidOperationException("Remote file server URL is required.");
        var encodedKey = string.Join("/", storageKey.Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries).Select(Uri.EscapeDataString));
        var request = new HttpRequestMessage(method, $"{server.ServiceUrl.TrimEnd('/')}/files/{encodedKey}");
        AddCredential(request, server);
        return request;
    }

    private static void AddCredential(HttpRequestMessage request, AttachmentStorageServer server)
    {
        if (!string.IsNullOrWhiteSpace(server.Credential))
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", server.Credential);
    }

    private static DriveInfo? TryDriveInfo(string path)
    {
        try { return new DriveInfo(Path.GetPathRoot(path)!); }
        catch { return null; }
    }
}
