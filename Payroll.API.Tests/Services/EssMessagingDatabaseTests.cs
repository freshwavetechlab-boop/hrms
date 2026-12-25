using Dapper;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Configuration;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class EssMessagingDatabaseTests
{
    private sealed class MessagingDbFactAttribute : FactAttribute
    {
        public MessagingDbFactAttribute()
        {
            if (Environment.GetEnvironmentVariable("FREVO_ESS_MESSAGING_TEST_DB") is null)
                Skip = "Explicit isolated localhost ESS messaging test database required.";
        }
    }

    [Fact]
    public void Messaging_permissions_do_not_allow_plain_employee_or_password_reset_account_to_use_admin_inbox()
    {
        var employee = Identity(11, 21, 31);
        Assert.True(EssMessagingEndpoints.CanUseEssMessaging(employee));
        Assert.False(EssMessagingRepository.CanSupport(employee));
        var administrator = Identity(12, null, null, "settings.manage");
        Assert.True(EssMessagingRepository.CanSupport(administrator));
        Assert.False(EssMessagingEndpoints.CanUseEssMessaging(administrator));
        employee.MustChangePassword = true;
        administrator.MustChangePassword = true;
        Assert.False(EssMessagingEndpoints.CanUseEssMessaging(employee));
        Assert.False(EssMessagingRepository.CanSupport(administrator));
    }

    private static byte[] Screenshot => Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");

    [Fact]
    public void Support_screenshots_must_be_bounded_raster_images()
    {
        Assert.Equal("image/png", EssMessagingRepository.ScreenshotContentType(Screenshot));
        Assert.Throws<ArgumentException>(() => EssMessagingRepository.ScreenshotContentType("<svg/>"u8));
        Assert.Throws<ArgumentException>(() => EssMessagingRepository.ScreenshotContentType(Screenshot[..32]));
        Assert.Throws<ArgumentException>(() => EssMessagingRepository.ScreenshotContentType(new byte[2097153]));
    }

    [MessagingDbFact]
    public async Task Direct_conversations_and_ticket_replies_are_isolated_and_retries_do_not_duplicate_messages()
    {
        var connection = Environment.GetEnvironmentVariable("FREVO_ESS_MESSAGING_TEST_DB")!;
        var parsed = new MySqlConnectionStringBuilder(connection);
        Assert.Equal("127.0.0.1", parsed.Server);
        Assert.Equal(33329u, parsed.Port);
        Assert.Equal("ess_messaging_test", parsed.Database);
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(
            new Dictionary<string, string?> { ["ConnectionStrings:Default"] = connection }).Build();
        var repository = new EssMessagingRepository(configuration);
        var ct = CancellationToken.None;
        await using var db = new MySqlConnection(connection);
        await db.OpenAsync(ct);
        await db.ExecuteAsync(FixtureSchema);
        await repository.InitializeAsync(ct);
        await repository.InitializeAsync(ct);
        var suffix = Guid.NewGuid().ToString("N")[..8];
        var client = await CreateClientAsync(db, $"Employee test {suffix}");
        var foreign = await CreateClientAsync(db, $"Foreign test {suffix}");
        var manager = await CreateIdentityAsync(db, null, client, $"Reporting manager {suffix}");
        var requester = await CreateIdentityAsync(db, await CreateEmployeeAsync(db, client, "Requester", manager.Id), client, $"Requester {suffix}");
        var colleague = await CreateIdentityAsync(db, await CreateEmployeeAsync(db, client, "Colleague"), client, $"Colleague {suffix}");
        var outsider = await CreateIdentityAsync(db, await CreateEmployeeAsync(db, foreign, "Outsider"), foreign, $"Outsider {suffix}");
        var agent = Identity(101, null, null, "settings.manage");
        var otherAgent = Identity(102, null, foreign, "settings.manage");
        var selectedAgent = Identity(103, null, null, "settings.manage");
        selectedAgent.ClientAccessMode = "Selected";
        selectedAgent.AssignedClientIds = [client];

        var directory = await repository.DirectoryAsync(requester, null, "", 1, 0, ct);
        Assert.True(directory.HasMore);
        var managerEntry = Assert.Single(directory.People);
        Assert.True(managerEntry.IsManager);
        Assert.True(managerEntry.CanChat);
        Assert.Equal(manager.Id, managerEntry.ManagerUserId);
        Assert.Null(managerEntry.EmployeeId);
        Assert.Equal(colleague.EmployeeId, Assert.Single((await repository.DirectoryAsync(requester, null, "", 1, 1, ct)).People).EmployeeId);
        Assert.Equal(requester.EmployeeId, Assert.Single((await repository.DirectoryAsync(manager, null, "", 100, 0, ct)).People).EmployeeId);
        Assert.Null(await repository.OpenDirectAsync(requester, null, new(outsider.EmployeeId, null), ct));
        Assert.Null(await repository.OpenDirectAsync(manager, null, new(colleague.EmployeeId, null), ct));
        Assert.Null(await repository.OpenDirectAsync(requester, null, new(null, colleague.Id), ct));

        var peer = Assert.IsType<EssChatConversation>(await repository.OpenDirectAsync(requester, null, new(colleague.EmployeeId, null), ct));
        Assert.Equal(peer.Id, (await repository.OpenDirectAsync(colleague, null, new(requester.EmployeeId, null), ct))!.Id);
        var report = Assert.IsType<EssChatConversation>(await repository.OpenDirectAsync(requester, null, new(null, manager.Id), ct));
        Assert.Equal(report.Id, (await repository.OpenDirectAsync(manager, null, new(requester.EmployeeId, null), ct))!.Id);
        await repository.ReplyAsync(requester, null, false, report.Id, new("Manager message", null), ct);
        Assert.Equal("Manager message", Assert.Single((await repository.MessagesAsync(manager, null, false, report.Id, null, 30, ct))!.Messages).Body);
        Assert.NotNull(await repository.ReplyAsync(manager, null, false, report.Id, new("Manager reply", null), ct));
        Assert.Null(await repository.MessagesAsync(colleague, null, false, report.Id, null, 30, ct));
        Assert.Null(await repository.MessagesAsync(agent, null, true, peer.Id, null, 30, ct));
        Assert.Null(await repository.ReplyAsync(outsider, null, false, peer.Id, new("Wrong sender", null), ct));

        var create = new StartEssSupportTicket("Attendance", "First support ticket", Guid.NewGuid().ToString(), null, Screenshot);
        var first = Assert.IsType<EssChatConversation>(await repository.OpenSupportAsync(requester, null, create, ct));
        Assert.Equal(first.Id, (await repository.OpenSupportAsync(requester, null, create, ct))!.Id);
        Assert.StartsWith("FVO-", first.TicketNumber);
        Assert.True(first.HasScreenshot);
        Assert.Equal(requester.Id, (await repository.CallTicketAsync(agent, null, true, first.Id, ct))!.Owner);
        Assert.Null(await repository.CallTicketAsync(otherAgent, null, true, first.Id, ct));
        Assert.Null(await repository.CallTicketAsync(colleague, null, false, first.Id, ct));
        Assert.Null(await repository.CallTicketAsync(agent, null, true, peer.Id, ct));
        Assert.Equal(Screenshot, await repository.ScreenshotAsync(selectedAgent, null, first.Id, ct));
        Assert.Null(await repository.ScreenshotAsync(otherAgent, null, first.Id, ct));
        Assert.Null(await repository.ScreenshotAsync(agent, null, peer.Id, ct));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repository.ScreenshotAsync(colleague, null, first.Id, ct));
        await Assert.ThrowsAsync<ArgumentException>(() => repository.OpenSupportAsync(requester, null, create with { Screenshot = null }, ct));
        var second = Assert.IsType<EssChatConversation>(await repository.OpenSupportAsync(requester, null,
            new("Payslip", "Second support ticket", Guid.NewGuid().ToString(), null), ct));
        Assert.NotEqual(first.TicketNumber, second.TicketNumber);
        Assert.False(second.HasScreenshot);
        var pending = await repository.SupportAlertsAsync(selectedAgent, null, ct);
        Assert.Equal(2, pending.AwaitingReply);
        Assert.Equal(new EssSupportAlerts(0, 0), await repository.SupportAlertsAsync(otherAgent, null, ct));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repository.SupportAlertsAsync(requester, null, ct));
        Assert.Null(await repository.ScreenshotAsync(agent, null, second.Id, ct));
        Assert.Null(await repository.MessagesAsync(colleague, null, false, first.Id, null, 30, ct));
        Assert.Empty((await repository.InboxAsync(otherAgent, null, first.TicketNumber, 25, 0, ct)).Tickets);
        Assert.Null(await repository.ReplyAsync(otherAgent, null, true, first.Id, new("Wrong client", null), ct));
        Assert.Null(await repository.MessagesAsync(otherAgent, null, true, first.Id, null, 30, ct));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repository.InboxAsync(colleague, null, null, 25, 0, ct));

        var reply = new SendEssChatMessage("First ticket reply", Guid.NewGuid().ToString());
        var receipt = Assert.IsType<EssChatMessage>(await repository.ReplyAsync(agent, null, true, first.Id, reply, ct));
        Assert.Equal(receipt.Id, (await repository.ReplyAsync(agent, null, true, first.Id, reply, ct))!.Id);
        await Assert.ThrowsAsync<ArgumentException>(() => repository.ReplyAsync(agent, null, true, first.Id, reply with { Body = "Other body" }, ct));
        var inbox = (await repository.InboxAsync(selectedAgent, null, first.TicketNumber, 25, 0, ct)).Tickets;
        var exact = Assert.Single(inbox);
        Assert.Equal(first.TicketNumber, exact.TicketNumber);
        Assert.Equal("First ticket reply", exact.LastMessage);
        Assert.True(exact.LastMessageFromSelf);
        Assert.Equal(1, (await repository.SupportAlertsAsync(selectedAgent, null, ct)).AwaitingReply);
        var latest = (await repository.MessagesAsync(requester, null, false, first.Id, null, 1, ct))!;
        Assert.True(latest.HasMore);
        Assert.False(Assert.Single(latest.Messages).FromSelf);
        var earlier = (await repository.MessagesAsync(requester, null, false, first.Id, receipt.Id, 1, ct))!;
        Assert.False(earlier.HasMore);
        Assert.True(Assert.Single(earlier.Messages).FromSelf);
        Assert.Equal("Second support ticket", Assert.Single((await repository.MessagesAsync(requester, null, false, second.Id, null, 30, ct))!.Messages).Body);
        Assert.Equal(3, (await repository.ConversationsAsync(requester, null, ct)).Count);
        Assert.Equal(first.Id, Assert.Single(await repository.ConversationsAsync(requester, null, ct, 1, 0, "Support")).Id);
        Assert.Equal(second.Id, Assert.Single(await repository.ConversationsAsync(requester, null, ct, 1, 1, "Support")).Id);
        var followUp = await repository.ReplyAsync(requester, null, false, second.Id, new("Another detail", null), ct);
        Assert.Equal(new EssSupportAlerts(1, followUp!.Id), await repository.SupportAlertsAsync(selectedAgent, null, ct));

        var ticket = (await repository.CallTicketAsync(agent, null, true, first.Id, ct))!;
        var missed = await repository.StartCallLogAsync(ticket, agent, DateTimeOffset.UtcNow, ct);
        await repository.UpdateCallLogAsync(missed, "missed", null);
        Assert.Null(await repository.MissedCallAsync(colleague, null, ct));
        Assert.NotNull(await repository.MissedCallAsync(requester, null, ct));
        Assert.False(await repository.ResolveMissedAsync(colleague, null, missed, "notify", ct));
        Assert.True(await repository.ResolveMissedAsync(requester, null, missed, "notify", ct));
        Assert.True(await repository.ResolveMissedAsync(requester, null, missed, "notify", ct));
        Assert.Null(await repository.MissedCallAsync(requester, null, ct));
        var another = await repository.StartCallLogAsync(ticket, agent, DateTimeOffset.UtcNow, ct);
        await repository.UpdateCallLogAsync(another, "missed", null);
        Assert.True(await repository.ResolveMissedAsync(requester, null, another, "dismiss", ct));
        Assert.Null(await repository.MissedCallAsync(requester, null, ct));
        var connected = await repository.StartCallLogAsync(ticket, agent, DateTimeOffset.UtcNow, ct);
        await repository.UpdateCallLogAsync(connected, "completed", 87);
        var transcript = (await repository.MessagesAsync(agent, null, true, first.Id, null, 40, ct))!.Messages;
        Assert.Single(transcript, m => m.Body.Contains("call me back"));
        Assert.Equal(87, transcript.Last().CallSeconds);
        Assert.Equal(2, (await repository.SupportAlertsAsync(agent, null, ct)).AwaitingReply);

        var employeeId = colleague.EmployeeId!.Value;
        Assert.Null(await repository.EmployeeCallTicketAsync(agent, foreign, employeeId, ct));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repository.EmployeeCallTicketAsync(otherAgent, client, employeeId, ct));
        await Assert.ThrowsAsync<UnauthorizedAccessException>(() => repository.EmployeeCallTicketAsync(requester, client, employeeId, ct));
        var direct = (await repository.EmployeeCallTicketAsync(selectedAgent, client, employeeId, ct))!;
        Assert.Equal(colleague.Id, direct.Owner);
        Assert.Equal(direct, await repository.EmployeeCallTicketAsync(agent, client, employeeId, ct));
        Assert.Equal(direct, await repository.CallTicketAsync(colleague, client, false, direct.Id, ct));
        Assert.Null(await repository.CallTicketAsync(requester, client, false, direct.Id, ct));
        var log = await repository.StartCallLogAsync(direct, agent, DateTimeOffset.UtcNow, ct);
        await repository.UpdateCallLogAsync(log, "missed", null);
        Assert.NotNull(await repository.MissedCallAsync(colleague, client, ct));
        Assert.Equal(direct.Id, Assert.Single(await repository.ConversationsAsync(colleague, client, ct, 1, 0, "Support")).Id);
        Assert.Equal(2, (await repository.SupportAlertsAsync(agent, null, ct)).AwaitingReply);

        var mediaSettings = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> {
            ["InternalInterviews:LiveKitUrl"] = "ws://localhost:7999",
            ["InternalInterviews:LiveKitApiUrl"] = "http://localhost:7999",
            ["InternalInterviews:LiveKitApiKey"] = "test-only",
            ["InternalInterviews:LiveKitApiSecret"] = new string('s', 40)
        }).Build();
        using var handler = new SupportCallTests.TestMedia();
        var transport = new InternalInterviewTransport(mediaSettings, handler, TimeProvider.System);
        using var calls = new SupportCalls(repository.CallTicketAsync, transport, TimeProvider.System, NullLogger<SupportCalls>.Instance, repository);
        var caller = Identity(104, null, null, "settings.manage");
        caller.Permissions = ["settings.manage", "employee.communication.view"];
        var started = await calls.StartEmployeeAsync(caller, client, requester.EmployeeId!.Value, ct, "");
        var callId = System.Text.Json.JsonSerializer.SerializeToElement(((IValueHttpResult)started).Value).GetProperty("id").GetGuid();
        var incoming = await calls.IncomingAsync(requester, client, ct);
        Assert.Equal(callId, System.Text.Json.JsonSerializer.SerializeToElement(((IValueHttpResult)incoming).Value).GetProperty("id").GetGuid());
        Assert.Equal(404, ((IStatusCodeHttpResult)await calls.ActAsync(colleague, client, false, callId, "accept", ct)).StatusCode);
        Assert.Equal(200, ((IStatusCodeHttpResult)await calls.ActAsync(requester, client, false, callId, "accept", ct)).StatusCode);
        await calls.ActAsync(caller, client, true, callId, "end", ct);

        var environment = new RecruitmentRosterMailDatabaseTests.SyntheticEnvironment
            { ContentRootPath = Path.Combine(Path.GetTempPath(), "ess-files-" + suffix) };
        var storage = new AttachmentStorageService(null!, environment, configuration, null!);
        var attachments = new AttachmentRepository(configuration, environment,
            new PortableIntegrationCredentialProtector(configuration, new EphemeralDataProtectionProvider(), NullLogger<PortableIntegrationCredentialProtector>.Instance),
            storage, null!, NullLogger<AttachmentRepository>.Instance);
        await attachments.InitializeAsync();
        using var source = new MemoryStream(Screenshot);
        var form = new FormCollection(new() { ["clientMessageId"] = Guid.NewGuid().ToString() },
            new FormFileCollection { new FormFile(source, 0, source.Length, "file", "image.png") });
        Assert.Null(await repository.AttachAsync(attachments, requester, null, false, peer.Id, form, ct));
        Assert.Null(await repository.AttachAsync(attachments, colleague, null, false, first.Id, form, ct));
        var upload = (await repository.AttachAsync(attachments, requester, null, false, first.Id, form, ct))!;
        Assert.Equal(upload.Id, (await repository.AttachAsync(attachments, requester, null, false, first.Id, form, ct))!.Id);
        Assert.Equal("image.png", (await repository.MessagesAsync(agent, null, true, first.Id, null, 1, ct))!.Messages.Single().FileName);
        Assert.IsType<AttachmentContentResult>(await repository.ChatDownloadAsync(attachments, agent, null, true, first.Id, upload.Id, ct));
        Assert.IsType<Microsoft.AspNetCore.Http.HttpResults.NotFound>(await repository.ChatDownloadAsync(attachments, requester, null, false, peer.Id, upload.Id, ct));
        Assert.IsType<Microsoft.AspNetCore.Http.HttpResults.NotFound>(await repository.ChatDownloadAsync(attachments, colleague, null, false, first.Id, upload.Id, ct));
        var response = (await repository.AttachAsync(attachments, agent, null, true, first.Id, form, ct))!;
        Assert.IsType<AttachmentContentResult>(await repository.ChatDownloadAsync(attachments, requester, null, false, first.Id, response.Id, ct));

        await db.ExecuteAsync("UPDATE employees SET ReportingManagerUserId=NULL WHERE Id=@Requester", new { Requester = requester.EmployeeId });
        Assert.Null(await repository.MessagesAsync(manager, null, false, report.Id, null, 30, ct));
        await Assert.ThrowsAsync<ArgumentException>(() =>
            repository.ReplyAsync(requester, null, false, report.Id, new("Former manager", null), ct));
        await db.ExecuteAsync("UPDATE employees SET ReportingManagerUserId=@Manager WHERE Id=@Colleague", new { Manager = manager.Id, Colleague = colleague.EmployeeId });
        await Assert.ThrowsAsync<ArgumentException>(() =>
            repository.ReplyAsync(manager, null, false, report.Id, new("Former report", null), ct));
    }

    private static AuthUser Identity(int id, int? employeeId, int? clientId, string permission = "ess.self") =>
        new() { Id = id, EmployeeId = employeeId, ClientId = clientId, IsActive = true, DisplayName = $"Synthetic {id}", Permissions = [permission] };

    private static Task<int> CreateClientAsync(MySqlConnection db, string name) =>
        db.ExecuteScalarAsync<int>("INSERT INTO clients(Name) VALUES (@Name); SELECT LAST_INSERT_ID();", new { Name = name });

    private static Task<int> CreateEmployeeAsync(MySqlConnection db, int client, string name, int? manager = null) =>
        db.ExecuteScalarAsync<int>("INSERT INTO employees(ClientId,FirstName,EmployeeCode,ReportingManagerUserId) VALUES (@ClientId,@Name,@Name,@Manager); SELECT LAST_INSERT_ID();",
            new { ClientId = client, Name = name, Manager = manager });

    private static async Task<AuthUser> CreateIdentityAsync(MySqlConnection db, int? employeeId, int clientId, string name)
    {
        var id = await db.ExecuteScalarAsync<int>("INSERT INTO authusers(DisplayName,ClientId,EmployeeId) VALUES (@Name,@ClientId,@EmployeeId); SELECT LAST_INSERT_ID();", new { Name = name, ClientId = clientId, EmployeeId = employeeId });
        await db.ExecuteAsync("INSERT INTO authuserroles(UserId,RoleId) VALUES (@Id,1)", new { Id = id });
        return Identity(id, employeeId, clientId);
    }

    private const string FixtureSchema = """
        CREATE TABLE IF NOT EXISTS clients (Id INT PRIMARY KEY AUTO_INCREMENT, Name VARCHAR(180) NOT NULL, IsActive BOOL NOT NULL DEFAULT TRUE);
        CREATE TABLE IF NOT EXISTS worklocations (Id INT PRIMARY KEY AUTO_INCREMENT, ClientId INT NOT NULL, Name VARCHAR(180) NOT NULL);
        CREATE TABLE IF NOT EXISTS employees (
            Id INT PRIMARY KEY AUTO_INCREMENT, ClientId INT NOT NULL, FirstName VARCHAR(120) NOT NULL, LastName VARCHAR(120) NOT NULL DEFAULT '',
            EmployeeCode VARCHAR(80) NOT NULL, Designation VARCHAR(100) NULL, Department VARCHAR(100) NULL, WorkLocationId INT NULL,
            DateOfJoining VARCHAR(20) NOT NULL DEFAULT '', ReportingManagerId INT NULL, ReportingManagerUserId INT NULL, IsActive BOOL NOT NULL DEFAULT TRUE);
        CREATE TABLE IF NOT EXISTS employee_it0000_actions (
            Id BIGINT PRIMARY KEY AUTO_INCREMENT, EmployeeId INT NOT NULL, ClientId INT NOT NULL, ActionType VARCHAR(30) NOT NULL,
            Status VARCHAR(30) NOT NULL, EffectiveFrom DATE NOT NULL);
        CREATE TABLE IF NOT EXISTS authusers (
            Id INT PRIMARY KEY AUTO_INCREMENT, ClientId INT NULL, EmployeeId INT NULL, Email VARCHAR(120) NULL, IsActive BOOL NOT NULL DEFAULT TRUE,
            MustChangePassword BOOL NOT NULL DEFAULT FALSE, DisplayName VARCHAR(190) NOT NULL, ClientAccessMode VARCHAR(20) NOT NULL DEFAULT 'Legacy');
        CREATE TABLE IF NOT EXISTS authuser_clients (UserId INT NOT NULL, ClientId INT NOT NULL, PRIMARY KEY(UserId, ClientId));
        CREATE TABLE IF NOT EXISTS authpermissions (Id INT PRIMARY KEY, Code VARCHAR(100) NOT NULL);
        CREATE TABLE IF NOT EXISTS authrolepermissions (RoleId INT NOT NULL, PermissionId INT NOT NULL, PRIMARY KEY(RoleId,PermissionId));
        CREATE TABLE IF NOT EXISTS authuserroles (UserId INT NOT NULL, RoleId INT NOT NULL, PRIMARY KEY(UserId,RoleId));
        INSERT IGNORE INTO authpermissions(Id,Code) VALUES (1,'ess.self');
        INSERT IGNORE INTO authrolepermissions(RoleId,PermissionId) VALUES (1,1);
        """;
}
