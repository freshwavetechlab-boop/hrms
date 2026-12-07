using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using Xunit;

namespace Payroll.API.Tests.Services;

public class ReportingManagerEndpointsTests
{
    [Theory]
    [InlineData(11, false)]
    [InlineData(12, true)]
    public async Task Permanent_delete_requires_user_management_and_the_selected_client(int clientId, bool managesUsers)
    {
        var builder = WebApplication.CreateSlimBuilder();
        builder.Configuration.Sources.Clear();
        builder.Services.AddSingleton(new EmployeeRepository(builder.Configuration, null!, null!));
        var actor = new AuthUser { Id = 9, ClientId = 11, IsActive = true, Permissions = ["workflow.manage", "employees.manage"] };
        await using var app = builder.Build();
        app.MapReportingManagerDirectory(_ => actor, _ => managesUsers);
        var endpoint = ((IEndpointRouteBuilder)app).DataSources.SelectMany(source => source.Endpoints).OfType<RouteEndpoint>()
            .Single(item => item.RoutePattern.RawText == "/api/workflows/reporting-managers/{id:int:min(1)}/permanent");
        Assert.Equal("DELETE", endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()!.HttpMethods.Single());
        var context = new DefaultHttpContext { RequestServices = app.Services };
        context.SetEndpoint(endpoint);
        context.Request.Method = "DELETE";
        context.Request.QueryString = new QueryString("?clientId=" + clientId);
        context.Request.RouteValues["id"] = "3";
        await endpoint.RequestDelegate!(context);
        Assert.Equal(403, context.Response.StatusCode);
    }

    [Fact]
    public void Directory_requires_both_capabilities_and_current_client()
    {
        var actor = new AuthUser { Id = 9, IsActive = true, ClientId = 11, Permissions = ["workflow.manage"] };
        Assert.False(ReportingManagerEndpoints.CanUseDirectory(actor, 11));
        actor.Permissions.Add("employees.manage");
        Assert.True(ReportingManagerEndpoints.CanUseDirectory(actor, 11));
        Assert.False(ReportingManagerEndpoints.CanUseDirectory(actor, 12));
        actor.ClientId = null;
        Assert.False(ReportingManagerEndpoints.CanUseDirectory(actor, 0));
        Assert.True(ReportingManagerEndpoints.CanUseDirectory(actor, 12));
        actor.MustChangePassword = true;
        Assert.False(ReportingManagerEndpoints.CanUseDirectory(actor, 12));
    }

    [Theory]
    [InlineData("", "manager@example.com")]
    [InlineData("Manager", "")]
    [InlineData("Manager", "not-an-address")]
    [InlineData("Manager", "Other <other@example.com>")]
    public void Manager_profile_requires_a_name_and_single_work_email(string name, string email)
    {
        Assert.NotNull(ReportingManagerEndpoints.ValidateContact(new() { DisplayName = name, Email = email }));
    }

    [Fact]
    public void Name_email_and_optional_phone_are_normalized_before_saving()
    {
        var input = new ReportingManagerContact { DisplayName = "  Manager  ", Email = " Manager@EXAMPLE.com ", Mobile = " " };
        Assert.Null(ReportingManagerEndpoints.ValidateContact(input));
        Assert.Equal("Manager", input.DisplayName);
        Assert.Equal("manager@example.com", input.Email);
        Assert.Equal("", input.Mobile);
        input.Mobile = new string('1', 41);
        Assert.NotNull(ReportingManagerEndpoints.ValidateContact(input));
    }
}
