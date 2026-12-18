using System.Net;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public class LocalPayrollRequestTests
{
    [Theory]
    [InlineData("Development", false, "localhost", "127.0.0.1", true)]
    [InlineData("Development", false, "127.0.0.1", "127.0.0.1", true)]
    [InlineData("Development", false, "[::1]", "::1", true)]
    [InlineData("Development", false, "localhost", "192.0.2.1", false)]
    [InlineData("Development", false, "api.example.org", "127.0.0.1", false)]
    [InlineData("Development", true, "localhost", "127.0.0.1", false)]
    [InlineData("Production", false, "localhost", "127.0.0.1", false)]
    public void OnlyLocalRequestsWithWorkersDisabledRunInline(string environment, bool workers, string host, string peer, bool expected)
    {
        var builder = Host.CreateApplicationBuilder(new HostApplicationBuilderSettings { EnvironmentName = environment, DisableDefaults = true });
        builder.Configuration["BackgroundWorkers:Enabled"] = workers.ToString();
        using var services = builder.Services.BuildServiceProvider();
        var context = new DefaultHttpContext { RequestServices = services };
        context.Request.Host = new HostString(host, 5062);
        context.Connection.RemoteIpAddress = IPAddress.Parse(peer);
        Assert.Equal(expected, PayrollRunWorker.ProcessOnLocalApi(context));
    }
}
