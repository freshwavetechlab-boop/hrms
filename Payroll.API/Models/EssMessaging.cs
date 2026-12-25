namespace Payroll.API.Models;

public sealed record EssDirectoryPerson(int Id, int? EmployeeId, int? ManagerUserId, string Name, string Designation, string Department, string WorkLocation, bool IsManager, bool CanChat);
public sealed record EssMessagingClient(int Id, string Name);
public sealed record EssDirectoryPage(IReadOnlyList<EssDirectoryPerson> People, bool HasMore, IReadOnlyList<EssMessagingClient> Clients);
public sealed record EssChatConversation(
    long Id, string Kind, string? TicketNumber, string Title, string LastMessage, DateTime? LastMessageAt,
    bool LastMessageFromSelf, string? EmployeeName, string? EmployeeCode, int ClientId, bool HasScreenshot = false);
public sealed record EssSupportInbox(IReadOnlyList<EssChatConversation> Tickets, bool HasMore);
public sealed record EssSupportAlerts(int AwaitingReply, long LatestMessageId);
public sealed record EssChatMessage(long Id, string Body, string SenderName, bool FromSelf, DateTime CreatedAt,
    string? CallState = null, int? CallSeconds = null, string? FileName = null, long? FileBytes = null);
public sealed record EssChatPage(IReadOnlyList<EssChatMessage> Messages, bool HasMore);
public sealed record StartEssDirectChat(int? EmployeeId, int? ManagerUserId);
public sealed record StartEssSupportTicket(string? Subject, string? Body, string? ClientMessageId, int? ClientId, byte[]? Screenshot = null);
public sealed record SendEssChatMessage(string? Body, string? ClientMessageId);
