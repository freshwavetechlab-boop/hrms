using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Payroll.API.Models;
using Payroll.API.Services;
using System.Text.Json;

namespace Payroll.API.Tests.Services;

public sealed class SupportCallTests
{
    internal sealed class TestMedia : HttpMessageHandler, IHttpClientFactory
    {
        internal readonly List<string> Requests = [];
        public HttpClient CreateClient(string name) => new(this, false);
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Requests.Add(request.RequestUri!.AbsolutePath);
            var body = await request.Content!.ReadAsStringAsync(token);
            Assert.DoesNotContain("egress", body);
            if (Requests.Count == 1) Assert.Contains("\"maxParticipants\":2", body);
            return new HttpResponseMessage(System.Net.HttpStatusCode.OK) { Content = new StringContent("{}") };
        }
    }

    private static JsonElement Data(IResult result) => JsonSerializer.SerializeToElement(((IValueHttpResult)result).Value);

    [Fact]
    public async Task Direct_calls_isolate_admin_invites_from_ESS_and_recheck_both_participants()
    {
        using var http = new TestMedia();
        var options = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> {
            ["InternalInterviews:LiveKitUrl"] = "ws://localhost:7999",
            ["InternalInterviews:LiveKitApiUrl"] = "http://localhost:7999",
            ["InternalInterviews:LiveKitApiKey"] = "test-only",
            ["InternalInterviews:LiveKitApiSecret"] = new string('s', 40)
        }).Build();
        var a = new AuthUser { Id = 1, DisplayName = "Alex", IsActive = true, Permissions = ["settings.manage"] };
        var b = new AuthUser { Id = 2, DisplayName = "Lee", IsActive = true, Permissions = ["payroll.run"] };
        var other = new AuthUser { Id = 3, IsActive = true, Permissions = ["security.manage"] };
        var ess = new AuthUser { Id = 4, IsActive = true, Permissions = ["ess.self"] };
        var allowed = true;
        using var calls = new SupportCalls((_, _, _, _, _) => throw new InvalidOperationException("No ESS lookup"),
            new InternalInterviewTransport(options, http, TimeProvider.System), TimeProvider.System, NullLogger<SupportCalls>.Instance,
            resolveAdmin: (_, id, _) => Task.FromResult<Payroll.API.Repositories.AdminContact?>(
                allowed && id is 1 or 2 ? new(id, id == 1 ? "Alex" : "Lee") : null));
        var ct = CancellationToken.None;
        static int? Code(IResult result) => ((IStatusCodeHttpResult)result).StatusCode;
        Assert.Equal(403, Code(await calls.StartAdminAsync(ess, 2, ct, "")));
        Assert.Equal(404, Code(await calls.StartAdminAsync(a, 1, ct, "")));
        Assert.Equal(404, Code(await calls.StartAdminAsync(a, 3, ct, "")));
        var id = Data(await calls.StartAdminAsync(a, 2, ct, "")).GetProperty("id").GetGuid();
        Task<IResult> Act(AuthUser user, string action) => calls.ActAsync(user, null, true, id, action, ct, direct: true);
        Assert.Equal("Alex", Data(await calls.IncomingAdminAsync(b, ct)).GetProperty("ticketNumber").GetString());
        Assert.Equal("idle", Data(await calls.IncomingAsync(b, null, ct)).GetProperty("state").GetString());
        Assert.Equal(404, Code(await calls.ActAsync(b, null, false, id, "accept", ct)));
        Assert.Equal(404, Code(await Act(other, "accept")));
        Assert.Equal(409, Code(await Act(a, "accept")));
        Assert.Equal(409, Code(await calls.StartAdminAsync(b, 1, ct, "")));
        Assert.Equal(404, Code(await Act(b, "status")));
        var answer = Data(await Act(b, "accept"));
        Assert.True(answer.GetProperty("incoming").GetBoolean());
        var caller = Data(await Act(a, "status"));
        Assert.NotEqual(answer.GetProperty("grant").GetProperty("token").GetString(), caller.GetProperty("grant").GetProperty("token").GetString());
        allowed = false;
        Assert.Equal(404, Code(await Act(b, "heartbeat")));
        await Act(a, "end");
        Assert.Equal(2, http.Requests.Count);
        allowed = true;
        id = Data(await calls.StartAdminAsync(b, 1, ct, "")).GetProperty("id").GetGuid();
        await Act(a, "decline");
        Assert.Equal(404, Code(await Act(b, "status")));
        Assert.Equal(2, http.Requests.Count);
    }

    [Fact]
    public async Task Only_the_ticket_owner_can_accept_and_only_the_calling_agent_can_collect_the_other_grant()
    {
        var http = new TestMedia();
        var settings = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> {
            ["InternalInterviews:LiveKitUrl"] = "ws://localhost:7999",
            ["InternalInterviews:LiveKitApiUrl"] = "http://localhost:7999",
            ["InternalInterviews:LiveKitApiKey"] = "test-only",
            ["InternalInterviews:LiveKitApiSecret"] = new string('s', 40)
        }).Build();
        var media = new InternalInterviewTransport(settings, http, TimeProvider.System);
        using var calls = new SupportCalls((_, _, _, id, _) => Task.FromResult<SupportCallTicket?>(new(id, "FVO-1", 2)),
            media, TimeProvider.System, NullLogger<SupportCalls>.Instance);
        var agent = new AuthUser { Id = 1, IsActive = true, Permissions = ["settings.manage"] };
        var employee = new AuthUser { Id = 2, IsActive = true, Permissions = ["ess.self"] };
        var other = new AuthUser { Id = 3 };
        var ct = CancellationToken.None;
        Assert.Equal(403, ((IStatusCodeHttpResult)await calls.StartAsync(employee, null, 26, ct)).StatusCode);
        Assert.Equal(403, ((IStatusCodeHttpResult)await calls.StartEmployeeAsync(employee, 1, 26, ct, "")).StatusCode);
        Assert.Equal(403, ((IStatusCodeHttpResult)await calls.StartEmployeeAsync(agent, 1, 26, ct, "")).StatusCode);
        Assert.Equal(403, ((IStatusCodeHttpResult)await calls.ActAsync(employee, null, false, Guid.NewGuid(), "start", ct)).StatusCode);
        var call = Data(await calls.StartAsync(agent, null, 26, ct));
        var id = call.GetProperty("id").GetGuid();
        Assert.Equal(JsonValueKind.Null, call.GetProperty("grant").ValueKind);
        Assert.Equal("idle", Data(await calls.IncomingAsync(other, null, ct)).GetProperty("state").GetString());
        Assert.Equal(id, Data(await calls.IncomingAsync(employee, null, ct)).GetProperty("id").GetGuid());
        Assert.Equal(404, ((IStatusCodeHttpResult)await calls.ActAsync(other, null, false, id, "accept", ct)).StatusCode);
        Assert.Empty(http.Requests);
        var answer = Data(await calls.ActAsync(employee, null, false, id, "accept", ct));
        Assert.Equal("connected", answer.GetProperty("state").GetString());
        Assert.Equal(409, ((IStatusCodeHttpResult)await calls.ActAsync(employee, null, false, id, "accept", ct)).StatusCode);
        Assert.Equal(404, ((IStatusCodeHttpResult)await calls.ActAsync(other, null, true, id, "status", ct)).StatusCode);
        var ready = Data(await calls.ActAsync(agent, null, true, id, "status", ct));
        Assert.NotEqual(answer.GetProperty("grant").GetProperty("token").GetString(), ready.GetProperty("grant").GetProperty("token").GetString());
        await calls.ActAsync(employee, null, false, id, "end", ct);
        Assert.Equal("ended", Data(await calls.ActAsync(agent, null, true, id, "end", ct)).GetProperty("state").GetString());
        Assert.Equal(new[] { "/twirp/livekit.RoomService/CreateRoom", "/twirp/livekit.RoomService/DeleteRoom" }, http.Requests);
        Assert.Equal(404, ((IStatusCodeHttpResult)await calls.ActAsync(agent, null, true, id, "status", ct)).StatusCode);
        var declined = Data(await calls.StartAsync(agent, null, 26, ct)).GetProperty("id").GetGuid();
        await calls.ActAsync(employee, null, false, declined, "decline", ct);
        Assert.Equal(2, http.Requests.Count);
    }
}
