-- Separate internal conversation identities from delivery-provider mail, SMS and WhatsApp.
CREATE TABLE IF NOT EXISTS ess_message_threads (
    Id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    ClientId INT NOT NULL,
    Kind VARCHAR(12) NOT NULL,
    OwnerUserId INT NOT NULL,
    PeerUserId INT NULL,
    OwnerEmployeeId INT NULL,
    TicketNumber VARCHAR(32) NULL,
    Title VARCHAR(150) NOT NULL DEFAULT '',
    CreateKey CHAR(36) NULL,
    LastMessageId BIGINT NULL,
    LastMessageAtUtc DATETIME(6) NULL,
    CreatedAtUtc DATETIME(6) NOT NULL,
    UNIQUE KEY UX_EssThread_Direct (ClientId, OwnerUserId, PeerUserId),
    UNIQUE KEY UX_EssThread_Ticket (TicketNumber),
    UNIQUE KEY UX_EssThread_Create (ClientId, OwnerUserId, CreateKey),
    KEY IX_EssThread_Owner (OwnerUserId, LastMessageAtUtc, Id),
    KEY IX_EssThread_Peer (PeerUserId, LastMessageAtUtc, Id),
    KEY IX_EssThread_Support (Kind, LastMessageAtUtc, Id),
    KEY IX_EssThread_ClientSupport (ClientId, Kind, LastMessageAtUtc, Id)
);

CREATE TABLE IF NOT EXISTS ess_thread_messages (
    Id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    ThreadId BIGINT NOT NULL,
    SenderUserId INT NOT NULL,
    SenderName VARCHAR(190) NOT NULL,
    IsSupportReply BOOLEAN NOT NULL DEFAULT FALSE,
    Body TEXT NOT NULL,
    ClientMessageId CHAR(36) NULL,
    CreatedAtUtc DATETIME(6) NOT NULL,
    UNIQUE KEY UX_EssMessage_Request (ThreadId, SenderUserId, ClientMessageId),
    KEY IX_EssMessage_Page (ThreadId, Id),
    CONSTRAINT FK_EssMessage_Thread FOREIGN KEY (ThreadId) REFERENCES ess_message_threads(Id) ON DELETE CASCADE
);
