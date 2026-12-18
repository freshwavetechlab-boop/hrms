using System.Data;
using System.Security.Cryptography;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed record DeletionCount(string Label, long Count);
public sealed record TalentDeletionPreview(int ClientId, string ClientCode, string ClientName, string Version,
    IReadOnlyList<DeletionCount> Groups, string[] Blockers, long FileCount, long PipelineCount);
public sealed record TalentDeletionRequest(int ClientId, string ClientCode, string Version);
public sealed record TalentDeletionResult(int ClientId, long DeletedRows, int FilesRemoved, int FilesPending);

public sealed partial class TalentAcquisitionCleanup(IConfiguration configuration, AttachmentRepository attachments,
    AttachmentStorageService storage, ILogger<TalentAcquisitionCleanup> logger)
{
    internal static bool Authorized(AuthUser user) => RecruitmentPermissions.CanHardDeleteOffers(user)
        && user.ClientAccessMode.Equals("Legacy", StringComparison.OrdinalIgnoreCase)
        && user.Permissions.Any(p => p is "security.manage" or "client.users.manage" or "client.roles.assign");

    private sealed record ClientRow(int Id, string Code, string Name);
    private sealed class Stat
    {
        public int StepIndex { get; set; }
        public long Total { get; set; }
        public string Fingerprint { get; set; } = "";
    }
    internal sealed class FileRow
    {
        public long Id { get; set; }
        public long ServerId { get; set; }
        public string StorageKey { get; set; } = "";
        public string StorageType { get; set; } = "";
        public string PublicId { get; set; } = "";
        public bool IsDeleted { get; set; }
    }
    private sealed record Plan(TalentDeletionPreview Preview, Stat[] Stats, FileRow[] Files);
    private MySqlConnection Connect() => new(configuration.GetConnectionString("Default"));
    private static string CountSql => string.Join(" UNION ALL ", Steps.Select((step,i) => step.CountSql(i)));
    private static string[] TransactionTables => Steps.Select(step => step.Table)
        .Concat(["clients","entity_attachments","auditlogs"]).ToArray();

    internal static void Validate(TalentDeletionPreview preview, TalentDeletionRequest request)
    {
        if (preview.ClientId <= 0 || preview.ClientId != request.ClientId ||
            string.IsNullOrWhiteSpace(preview.ClientCode) || !string.Equals(preview.ClientCode, request.ClientCode?.Trim(), StringComparison.Ordinal))
            throw new InvalidOperationException("Type the selected client code exactly as shown.");
        if (preview.Version != request.Version)
            throw new InvalidOperationException("The records changed. Review the latest counts before deleting.");
        if (preview.Blockers.Length > 0) throw new InvalidOperationException(preview.Blockers[0]);
        if (preview.Groups.Count == 0 && preview.FileCount == 0)
            throw new InvalidOperationException("There are no recruitment records to delete.");
    }

    public async Task<TalentDeletionPreview?> PreviewAsync(int clientId, AuthUser actor, CancellationToken ct)
    {
        if (!Authorized(actor)) throw new UnauthorizedAccessException();
        if (clientId <= 0) return null;
        await using var db = Connect();
        await db.OpenAsync(ct);
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true, ct);
        return (await ReviewAsync(db, tx, clientId, actor.Id, false, ct))?.Preview;
    }

    private static async Task<Plan?> ReviewAsync(MySqlConnection db, MySqlTransaction tx, int clientId, int actor,
        bool applying, CancellationToken ct)
    {
        var client = await db.QuerySingleOrDefaultAsync<ClientRow>(new CommandDefinition(
            "SELECT Id,TRIM(Code) Code,Name FROM clients WHERE Id=@clientId" + (applying ? " FOR UPDATE" : ""),
            new { clientId }, tx, cancellationToken: ct));
        if (client is null) return null;
        var parameters = new { ClientId = clientId, Tables = TransactionTables, client.Code };
        var reviewSql = $"""
            SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()
                AND table_name IN @Tables AND Engine='InnoDB';
            SELECT COUNT(*) FROM clients WHERE TRIM(Code)=@Code;
            SELECT COUNT(*) FROM recruitment_pipeline_definitions WHERE ClientId=@ClientId;
            {CountSql};
            SELECT id Id,storage_server_id ServerId, storage_key StorageKey, CAST(public_id AS CHAR) PublicId,
                is_deleted IsDeleted,(SELECT storage_type FROM attachment_storage_servers WHERE id=storage_server_id) StorageType
            FROM entity_attachments WHERE {ApplicantFiles} ORDER BY id;
            {BlockerSql};
            """;
        using var data = await db.QueryMultipleAsync(new CommandDefinition(reviewSql, parameters, tx, commandTimeout: 120, cancellationToken: ct));
        var tables = await data.ReadSingleAsync<int>();
        var clients = await data.ReadSingleAsync<int>();
        var pipelines = await data.ReadSingleAsync<long>();
        var stats = (await data.ReadAsync<Stat>()).OrderBy(s => s.StepIndex).ToArray();
        var files = (await data.ReadAsync<FileRow>()).ToArray();
        var blockers = (await data.ReadAsync<string>()).ToList();
        if (tables != TransactionTables.Length || stats.Length != Steps.Length)
            blockers.Add("Some records cannot be removed safely on this database. Ask the administrator to check the setup.");
        if (clients != 1 || string.IsNullOrWhiteSpace(client.Code))
            blockers.Add("Give this client a unique client code first.");
        if (files.Any(f => !SafeStorageKey(f, clientId)))
            blockers.Add("Some file locations could not be verified for this client. Review Storage Servers first.");
        var groups = stats.Where(x => x.Total > 0).GroupBy(x => Steps[x.StepIndex].Label)
            .Select(g => new DeletionCount(g.Key, g.Sum(x => x.Total)))
            .OrderBy(g => g.Label == "Related records").ThenBy(g => g.Label).ToArray();
        var version = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
            new { actor, client, stats, files, pipelines, blockers })));
        return new(new(clientId, client.Code, client.Name, version, groups, [..blockers], files.Length, pipelines), stats, files);
    }

    internal static bool SafeStorageKey(FileRow file, int clientId)
    {
        var key = file.StorageKey;
        if (string.IsNullOrWhiteSpace(key) || key.Contains('\\') || key.Split('/').Any(p => p is "" or "." or "..")) return false;
        if (FinalOfferRenderSnapshot.IsGenerated(key)) return key.StartsWith($"generated-final-offer/v1/{clientId}/", StringComparison.Ordinal);
        return file.StorageType switch
        {
            "LocalFileSystem" or "MountedFileSystem" or "HttpFileServer" => key.StartsWith($"client-{clientId}/", StringComparison.Ordinal),
            "GoogleDrive" => key.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_'),
            _ => false
        };
    }

    public async Task<TalentDeletionResult> ApplyAsync(int clientId, TalentDeletionRequest request, AuthUser actor, CancellationToken ct)
    {
        if (!Authorized(actor)) throw new UnauthorizedAccessException();
        if (clientId <= 0 || request.ClientId != clientId || string.IsNullOrWhiteSpace(request.Version))
            throw new InvalidOperationException("Review this client before deleting.");
        await using var db = Connect();
        await db.OpenAsync(ct);
        // Also serialize the post-commit cleanup on separate API replicas.
        var lockName = $"ta-delete:{clientId}";
        if (await db.ExecuteScalarAsync<int?>("SELECT GET_LOCK(@lockName,0)", new { lockName }) != 1)
            throw new InvalidOperationException("Deletion is already running for this client. Refresh in a moment.");
        try
        {
            Plan plan;
            long removed;
            await using (var tx = await db.BeginTransactionAsync(IsolationLevel.Serializable, ct))
            {
                plan = await ReviewAsync(db, tx, clientId, actor.Id, true, ct)
                    ?? throw new InvalidOperationException("This client is no longer available.");
                Validate(plan.Preview, request);
                var selected = plan.Stats.Where(s => s.Total > 0).ToArray();
                removed = selected.Sum(s => s.Total);
                if (removed > 0)
                {
                    var commands = string.Join(";\n", selected.Select(s => Steps[s.StepIndex].DeleteSql));
                    var changed = await db.ExecuteAsync(new CommandDefinition(commands, new { ClientId = clientId }, tx,
                        commandTimeout: 180, cancellationToken: ct));
                    if (changed != removed) throw new InvalidOperationException("The review changed. No records were deleted. Review again.");
                }
                // Keep the storage pointers as tombstones until physical deletion succeeds.
                // A failed storage request can therefore be retried from a fresh preview.
                if (plan.Files.Length > 0)
                {
                    var hidden = await db.ExecuteAsync(new CommandDefinition($"""
                        UPDATE entity_attachments SET is_current=0,is_deleted=1,deleted_by_user_id=@Actor,
                        deleted_at_utc=UTC_TIMESTAMP(6) WHERE is_deleted=0 AND {ApplicantFiles}
                        """, new { ClientId = clientId, Actor = actor.Id }, tx, cancellationToken: ct));
                    if (hidden != plan.Files.Count(f => !f.IsDeleted)) throw new InvalidOperationException("The document list changed. Review again.");
                }
                await AuditAsync(db, tx, actor, clientId, "TA_CLIENT_RESET", new { plan.Preview.Version, plan.Preview.Groups, plan.Preview.FileCount });
                await tx.CommitAsync(ct);
            }

            var completed = 0;
            try
            {
                completed = await RemoveFilesAsync(db, clientId, plan.Files);
                await AuditAsync(db, null, actor, clientId, "TA_FILES_CLEANUP",
                    new { plan.Preview.Version, completed, pending = plan.Files.Length - completed });
            }
            catch (Exception e)
            {
                logger.LogWarning(e, "Talent Acquisition file cleanup needs review for client {ClientId}", clientId);
            }
            return new(clientId, removed, completed, plan.Files.Length - completed);
        }
        finally { await db.ExecuteScalarAsync<int?>("SELECT RELEASE_LOCK(@lockName)", new { lockName }); }
    }

    private static Task AuditAsync(MySqlConnection db, MySqlTransaction? tx, AuthUser actor, int clientId, string action, object details) =>
        db.ExecuteAsync("""
            INSERT INTO auditlogs(UserId,UserEmail,Action,Resource,Method,Path,StatusCode,IpAddress,UserAgent,DetailsJson)
            VALUES(@Id,@Email,@action,'Talent Acquisition','POST',@path,200,'','',@payload)
            """, new { actor.Id, actor.Email, action, path = $"/api/security/delete-operations/talent-acquisition/{clientId}",
                payload = JsonSerializer.Serialize(new { clientId, details }) }, tx);

    private async Task<int> RemoveFilesAsync(MySqlConnection db, int clientId, FileRow[] files)
    {
        if (files.Length == 0) return 0;
        var servers = await attachments.CleanupServersAsync(files.Where(f => !FinalOfferRenderSnapshot.IsGenerated(f.StorageKey))
            .Select(f => f.ServerId).Distinct().ToArray());
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(3));
        var removed = new System.Collections.Concurrent.ConcurrentBag<long>();
        await Parallel.ForEachAsync(files, new ParallelOptions { MaxDegreeOfParallelism = 4 }, async (file, _) =>
        {
            if (timeout.IsCancellationRequested) return;
            try
            {
                if (!FinalOfferRenderSnapshot.IsGenerated(file.StorageKey))
                {
                    if (!servers.TryGetValue(file.ServerId, out var server) || !server.IsActive || server.StorageType != file.StorageType) return;
                    await storage.DeleteAsync(server, file.StorageKey, timeout.Token);
                }
                removed.Add(file.Id);
            }
            catch (Exception ex)
            {
                logger.LogWarning("Could not remove recruitment attachment {AttachmentId} for {ClientId} ({ErrorType})",
                    file.Id, clientId, ex.GetType().Name);
            }
        });
        var count = 0;
        foreach (var ids in removed.Chunk(500))
            count += await db.ExecuteAsync("""
                DELETE FROM entity_attachments WHERE client_id=@clientId AND id IN @ids AND is_deleted=1 AND is_current=0
                """, new { clientId, ids });
        return count;
    }
}
