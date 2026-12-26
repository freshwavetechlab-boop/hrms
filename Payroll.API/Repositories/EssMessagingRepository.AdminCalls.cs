using Dapper;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

internal sealed record AdminContact(int Id, string Name);

public sealed partial class EssMessagingRepository
{
    internal static bool CanCallAdmin(AuthUser user) => user.Id > 0 && user.IsActive && !user.MustChangePassword
        && AuthRepository.HasBackofficeAccess(user);

    // The directory and direct calls share the same access test. Only expose display names and IDs.
    internal async Task<IEnumerable<AdminContact>> AdminContactsAsync(AuthUser user, int? peer, string? search, CancellationToken ct)
    {
        if (!CanCallAdmin(user)) throw new UnauthorizedAccessException();
        var global = user.ClientId is null && user.ClientAccessMode.Equals("Legacy", StringComparison.OrdinalIgnoreCase);
        int[] clients = SelectedClientAccess.IsSelected(user) ? user.AssignedClientIds.ToArray()
            : user.ClientId is > 0 ? [user.ClientId.Value] : [];
        if (!global && clients.Length == 0) return [];
        await using var db = await ConnectAsync(ct);
        return await db.QueryAsync<AdminContact>(new CommandDefinition("""
            SELECT u.Id, COALESCE(NULLIF(TRIM(u.DisplayName),''), CONCAT('User #',u.Id)) AS Name
            FROM authusers u
            WHERE u.Id<>@Actor AND (@Peer IS NULL OR u.Id=@Peer)
              AND u.IsActive=TRUE AND u.MustChangePassword=FALSE
              AND (@Search='' OR LOCATE(@Search,u.DisplayName)>0 OR CAST(u.Id AS CHAR)=@Search)
              AND EXISTS (SELECT 1 FROM authuserroles ur JOIN authrolepermissions rp ON rp.RoleId=ur.RoleId
                  JOIN authpermissions p ON p.Id=rp.PermissionId WHERE ur.UserId=u.Id AND p.Code IN @Permissions)
              AND ((u.ClientAccessMode='Legacy' AND u.ClientId IS NULL)
                  OR EXISTS (SELECT 1 FROM clients c WHERE c.IsActive=TRUE AND (@Global OR c.Id IN @Clients)
                      AND ((u.ClientAccessMode='Legacy' AND u.ClientId=c.Id)
                        OR (u.ClientAccessMode='Selected' AND EXISTS
                           (SELECT 1 FROM authuser_clients a WHERE a.UserId=u.Id AND a.ClientId=c.Id)))))
            ORDER BY Name,u.Id LIMIT 50
            """, new { Actor = user.Id, Peer = peer, Search = SearchText(search), Global = global,
                Clients = clients, Permissions = AuthRepository.BackofficePermissionCodes }, cancellationToken: ct));
    }

    internal async Task<AdminContact?> AdminPeerAsync(AuthUser user, int id, CancellationToken ct) =>
        (await AdminContactsAsync(user, id, null, ct)).SingleOrDefault();
}
