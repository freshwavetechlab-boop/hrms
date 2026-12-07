using System.Data;
using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public partial class LeaveAttendanceRepository
{
    private const string AttendanceReviewDefaultModule = "attendance_review_default";
    private const string ReviewGroupPrefix = "group:";
    private const string ReviewBatchPrefix = "batch:";

    public async Task<string?> GetAttendanceReviewDefaultAsync(int clientId, CancellationToken cancellationToken)
    {
        await using var db = CreateConnection();
        await db.OpenAsync(cancellationToken);
        await DefaultPayrollAttendanceScope.RequireActiveClientAsync(db, null, clientId);
        var saved = await ClientModuleSettings.ReadAsync(db, null, clientId, AttendanceReviewDefaultModule);
        if (saved is null || !saved.Enabled) return null;
        using var document = JsonDocument.Parse(saved.Json);
        var policyKey = document.RootElement.TryGetProperty("policyKey", out var key) && key.ValueKind == JsonValueKind.String
            ? key.GetString() : null;
        // A policy can be removed or deactivated after it was selected. The review
        // should fall back to its usual selection in that case.
        return policyKey is not null && await IsAttendanceReviewPolicyAsync(db, null, clientId, policyKey) ? policyKey : null;
    }

    public async Task<string?> SaveAttendanceReviewDefaultAsync(int clientId, string? policyKey, CancellationToken cancellationToken)
    {
        await using var db = CreateConnection();
        await db.OpenAsync(cancellationToken);
        await using var tx = await db.BeginTransactionAsync(cancellationToken);
        // Policy edits use the same client lock. Check the selected policy while
        // it cannot be replaced concurrently by a policy save.
        var client = await db.QuerySingleOrDefaultAsync<int?>(
            "SELECT Id FROM clients WHERE Id=@ClientId AND IsActive=TRUE FOR UPDATE", new { ClientId = clientId }, tx);
        if (client is null) throw new InvalidOperationException("Select an active client.");
        if (policyKey is not null && !await IsAttendanceReviewPolicyAsync(db, tx, clientId, policyKey))
            throw new InvalidOperationException("Select one active attendance policy for this client.");
        await ClientModuleSettings.WriteVerifiedAsync(db, tx, clientId, AttendanceReviewDefaultModule,
            JsonSerializer.Serialize(new { clientId, policyKey }));
        await tx.CommitAsync(cancellationToken);
        return policyKey;
    }

    private static async Task<bool> IsAttendanceReviewPolicyAsync(MySqlConnection db, IDbTransaction? tx, int clientId, string policyKey)
    {
        if (string.Equals(policyKey, DefaultPayrollAttendanceScope.Key(clientId), StringComparison.Ordinal)) return true;
        if (policyKey.StartsWith(ReviewGroupPrefix, StringComparison.Ordinal)
            && int.TryParse(policyKey.AsSpan(ReviewGroupPrefix.Length), NumberStyles.None, CultureInfo.InvariantCulture, out var groupId)
            && groupId > 0 && policyKey == ReviewGroupPrefix + groupId.ToString(CultureInfo.InvariantCulture))
            return await db.ExecuteScalarAsync<bool>(
                "SELECT EXISTS(SELECT 1 FROM attendance_groups WHERE id=@GroupId AND client_id=@ClientId AND is_active=TRUE)",
                new { GroupId = groupId, ClientId = clientId }, tx);
        if (!policyKey.StartsWith(ReviewBatchPrefix, StringComparison.Ordinal)
            || policyKey.Length <= ReviewBatchPrefix.Length || policyKey.Length > ReviewBatchPrefix.Length + 36)
            return false;
        var batchId = policyKey[ReviewBatchPrefix.Length..];
        var modes = await db.QueryAsync<string>(@"SELECT COALESCE(NULLIF(attendance_mode,''),'Legacy') FROM attendance_groups
WHERE client_id=@ClientId AND is_active=TRUE AND BINARY TRIM(policy_batch_id)=BINARY @BatchId",
            new { ClientId = clientId, BatchId = batchId }, tx);
        return modes.Distinct(StringComparer.Ordinal).Count() == 1;
    }
}
