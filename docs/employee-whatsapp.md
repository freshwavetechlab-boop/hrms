# Employee WhatsApp

Use **Security → Integrations → Notifications → Channels → WhatsApp → Add account** with an administrator who manages settings. Select the intended client, enter the business number including its country code and select **Save & link WhatsApp**. Scan the QR from WhatsApp → Linked devices. Check the displayed number and run **Test connection**. The QR and status controls are available when editing the saved account.

## First production setup

HRMS has its own [OpenWA Compose service](../deploy/whatsapp/compose.yml) and session volume. It uses a QR-linked WhatsApp Web account. No desktop application, Frevo Business API, existing Sales credential or Sales volume is needed.

The employee drawer uses one-to-one conversations. The pinned gateway handles messaging, media, voice conversion and call invitations directly. Frevo Business adds a group-creation bridge and a separate desktop window for interactive WhatsApp calls. Neither is required for employee chat. The pinned engine looks up the most recent 100 live messages for edits, reactions and deletions. Older messages may still appear in history.

1. On the same Docker host as Payroll.API, add a separate Docker Compose resource in Coolify using the HRMS repository and `deploy/whatsapp/compose.yml`. Leave domains and published ports empty. Use an existing private Docker network shared with the API. The gateway needs outbound internet access for WhatsApp.
2. Set the runtime variables below. Use two independent random secrets generated for HRMS, for example two separate outputs of `openssl rand -hex 32`. Store these in the deployment secret manager. The [example file](../deploy/whatsapp/.env.example) lists names only.
3. Start the gateway first. Wait for its readiness check to pass, then deploy Payroll.API and payroll-ui. ESS stays unchanged.
4. From the repository root on the Docker host, check connectivity from the API container with the command below. Then link the HRMS business phone from Notifications. Test with a designated employee before opening access to other users.

| Runtime variable | Set on | Value |
| --- | --- | --- |
| `HRMS_API_NETWORK` | Gateway | Exact Docker network name shared with Payroll.API |
| `OpenWA__ApiKey` | Gateway and Payroll.API | Same new secret on both. Compose maps this to OpenWA's master key. The browser never needs it. |
| `HRMS_WHATSAPP_PEPPER` | Gateway | Second independent secret, kept stable for this gateway |
| `OpenWA__BaseUrl` | Payroll.API | Omit for the default `http://hrms-openwa:2785`. A custom origin must use HTTPS. Remove any old laptop override. |

```sh
docker exec -i <api-container-name> node --input-type=module < deploy/whatsapp/check.mjs
```

### Operations

The probe checks readiness and authenticated session-list access without opening a chat or sending anything. A healthy gateway still needs a linked phone. Pairing creates a session named from `OpenWA__SessionPrefix` (default `frevo-hrms`), client ID (0 for global), and provider ID. Keep the prefix stable. The linked number must match the saved business number. **Stop session** stops the browser session. Unlink the device on the phone to revoke pairing.

The default resource budget is 2 GB and one simultaneous business number. For multiple client numbers, plan memory and process capacity, then increase `HRMS_WHATSAPP_SESSIONS`, `HRMS_WHATSAPP_MEMORY` and the process limit as required. Test the intended number of concurrent sessions. Run a single gateway replica per volume.

Keep `frevo-hrms-whatsapp-state` mounted at `/app/data` across upgrades. This holds both SQLite files, linked sessions and media. Keep the API data protection keys persistent too. Back up the volume with the gateway stopped, protect the backup and verify restore before upgrades. On rollback use the matching image, data snapshot and secrets. Do not remove the volume during redeploy. Monitor available disk space, memory, session status and readiness. Recheck pairing after a restart since WhatsApp can revoke a device session.

## Employee drawer

Open **Employee Master → Employee mailbox → WhatsApp**. The backend resolves the employee from the client and employee IDs. A valid, unique mobile is required. The default country code is +91. A global account checks for shared numbers across clients. A paused client connection blocks delivery through the global account.

Viewing requires `employee.communication.view`. Sending, making call links and changing messages also require `employee.communication.send`. The existing outbound suppression setting blocks sending. The drawer polls every 15 seconds while active and visible. Opening the thread syncs incoming messages and delivery receipts into the existing communication records. Media is fetched from the linked gateway as needed. A missing attachment on that gateway cannot be downloaded.

The composer supports files up to 50 MB each. Allow multipart requests with room for form headers through the proxy. Voice recording requires microphone access in a secure browser context. **Call link** creates an audio or video invitation. Sending it is a separate action and the actual call opens in WhatsApp.

No schema script is required. Before using live employee numbers, check a dedicated test client and phone for pairing, first message, reply, file preview, voice playback, call link, read receipts and account reconnection.
