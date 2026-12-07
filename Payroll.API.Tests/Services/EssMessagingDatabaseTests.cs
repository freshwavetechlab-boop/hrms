using Dapper;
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

        var create = new StartEssSupportTicket("Attendance", "First support ticket", Guid.NewGuid().ToString(), null);
        var first = Assert.IsType<EssChatConversation>(await repository.OpenSupportAsync(requester, null, create, ct));
        Assert.Equal(first.Id, (await repository.OpenSupportAsync(requester, null, create, ct))!.Id);
        Assert.StartsWith("FVO-", first.TicketNumber);
        var second = Assert.IsType<EssChatConversation>(await repository.OpenSupportAsync(requester, null,
            new("Payslip", "Second support ticket", Guid.NewGuid().ToString(), null), ct));
        Assert.NotEqual(first.TicketNumber, second.TicketNumber);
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
            Id INT PRIMARY KEY AUTO_INCREMENT, ClientId INT NULL, EmployeeId INT NULL, IsActive BOOL NOT NULL DEFAULT TRUE,
            MustChangePassword BOOL NOT NULL DEFAULT FALSE, DisplayName VARCHAR(190) NOT NULL, ClientAccessMode VARCHAR(20) NOT NULL DEFAULT 'Legacy');
        CREATE TABLE IF NOT EXISTS authuser_clients (UserId INT NOT NULL, ClientId INT NOT NULL, PRIMARY KEY(UserId, ClientId));
        CREATE TABLE IF NOT EXISTS authpermissions (Id INT PRIMARY KEY, Code VARCHAR(100) NOT NULL);
        CREATE TABLE IF NOT EXISTS authrolepermissions (RoleId INT NOT NULL, PermissionId INT NOT NULL, PRIMARY KEY(RoleId,PermissionId));
        CREATE TABLE IF NOT EXISTS authuserroles (UserId INT NOT NULL, RoleId INT NOT NULL, PRIMARY KEY(UserId,RoleId));
        INSERT IGNORE INTO authpermissions(Id,Code) VALUES (1,'ess.self');
        INSERT IGNORE INTO authrolepermissions(RoleId,PermissionId) VALUES (1,1);
        """;
}
