using Microsoft.AspNetCore.Http;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class PfWageCeilingAccessTests
{
    [Fact]
    public void ScopedStatutoryUsersCanReadButOnlyAnUnscopedActorCanPublish()
    {
        var global = new AuthUser { Id = 1, IsActive = true, Permissions = ["tax.statutory.manage"] };
        Assert.True(PfPolicyRepository.CanReadGlobalCeilings(global));
        Assert.True(PfPolicyRepository.CanPublishGlobalCeilings(global));

        global.ClientId = 42;
        Assert.True(PfPolicyRepository.CanReadGlobalCeilings(global));
        Assert.False(PfPolicyRepository.CanPublishGlobalCeilings(global));

        global.ClientId = null;
        global.ClientAccessMode = "Selected";
        Assert.True(PfPolicyRepository.CanReadGlobalCeilings(global));
        Assert.False(PfPolicyRepository.CanPublishGlobalCeilings(global));

        global.Permissions = ["settings.manage"];
        Assert.False(PfPolicyRepository.CanReadGlobalCeilings(global));
        Assert.False(PfPolicyRepository.CanPublishGlobalCeilings(global));
    }

    [Fact]
    public async Task GlobalReadCanReachItsOwnPermissionCheckWithoutASelectedClient()
    {
        var context = new DefaultHttpContext();
        context.Request.Method = HttpMethods.Get;
        context.Request.Path = "/api/payroll/pf-wage-ceilings";
        context.Items["User"] = new AuthUser { Id = 1, IsActive = true, ClientAccessMode = "Selected", AssignedClientIds = [42] };
        var middleware = new SelectedClientScopeMiddleware(next =>
        {
            next.Response.StatusCode = StatusCodes.Status204NoContent;
            return Task.CompletedTask;
        });

        await middleware.InvokeAsync(context, new UnusedOwnership());

        Assert.Equal(StatusCodes.Status204NoContent, context.Response.StatusCode);
        Assert.False(context.Request.Query.ContainsKey("clientId"));
    }

    private sealed class UnusedOwnership : ISelectedClientOwnershipLookup
    {
        public Task<int?> ClientIdAsync(ScopeOwnershipReference reference, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("The global read cannot resolve client-owned records.");
    }
}
