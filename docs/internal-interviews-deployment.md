# Internal interviews with FrevMeet

## Rollout and storage

Deploy the API, Admin and ESS builds together between calls. Drain old rooms and finish any pending legacy recordings first. The only interview and test room provider is FrevMeet. FrevDesk uses its independent two-person relay. Both use existing HTTPS/WSS on port 443.

1. In **Security → Integrations → FrevMeet**, select **Test meetings and interviews**. The control URL is `https://tserver2.eeslindia.org/devsetu/v1/frevmeet/control` and WebSocket URL is `wss://tserver2.eeslindia.org/devsetu/v1/frevmeet/ws`. Test-only scope disables new interviews. Off disables new rooms. Existing FrevMeet rooms retain their saved endpoints.
2. Keep the effective relay signing value. For new Coolify installations set `InternalInterviews__RelaySecret` on the API at runtime. Existing `InternalInterviews__LiveKitApiSecret` remains a fallback during the rename. Saved encrypted portal credentials keep precedence and the existing integration row stays in place. Never rotate the value without coordinating both relay verifiers. The retired server URL, API URL, API key, webhook flag and egress settings are unused.
3. For optional room capture implement the [DevSetu handoff](frevmeet-capture-handoff.md) on the relay. Without this upgrade keep both room options off. Ordinary interviews and consented FrevoPilot answer clips work independently. The speech-only Compose example is optional for sites without a speech service.
4. For MP4 recording mount a persistent private volume into every API worker and replica, for example `/data/frevmeet-recordings`. Set `InternalInterviews__RecordingDirectory` to its absolute container path. Create the directory first, grant the API read/write/delete and exclude it from public file serving. Keep an existing private mount in place for older replays. Monitor storage and quotas. Transcript-only rooms need no recording volume.
5. In interview setup expand **Recording & room transcript**. Both options default off. Saving either probes the configured relay before configuration is committed. Screen sharing is included in a video recording. Participants see the policy before joining. The candidate must consent and guests must acknowledge the notice. AI answer clips are governed separately from whole-room transcription.

The API closes the live room first. A separate background worker reads the finalized transcript in ordered pages and imports the private MP4 through the same control URL. It checks size, SHA-256 and type before atomic publication. A failed transfer leaves the recording unavailable, and the worker retries. After local commits the worker requests spool deletion. The relay must enforce a separate temporary storage deadline. Set the spool limit no longer than the FrevOne retention window.

The panel can use **Interview report → Meeting review** or **AI evaluation report** to read the room transcript and open a protected replay. Each playback request checks the original login session, current user, client, location, panel access and retention. Old history and private MP4 files remain readable. FrevMeet participant history uses server roster observations and distinguishes browser reports. A roster sample alone cannot give an exact join or leave time.

### FrevMeet voice interviews

For new AI or Hybrid rooms select **Security → Integrations → FrevMeet → Test meetings and interviews (Human, AI, Hybrid)**. Save a Studio question set with complete approved follow-ups, choose a nonzero follow-up limit, then save the interview configuration. The relay is selected when the session starts. Existing live rooms keep their transport.

Enable the interview background workers and configure the existing local interview model. Set `InternalInterviews__SpeechEnabled=true`, `InternalInterviews__SpeechBaseUrl` to the private speech service base address, and `InternalInterviews__SpeechApiKey` to the service's `SPEECH_API_KEY` (at least 32 characters). The URL and key stay on the API. Check the Whisper model and the Piper voice for the selected language before inviting candidates. The setup warning checks the settings only. It does not test service reachability or installed models.

The panel admits the candidate. The host selects **Start questions** when ready. Before guided questions, the candidate confirms camera access and shares an entire monitor. A tab, single window or unverified source is refused before video is sent. Other participants can present a window or tab. If the candidate stops sharing or turns off the camera, restoring both is required to answer. The timer keeps running. During guided questions a hidden tab or a window losing focus for at least half a second counts toward the same three warnings. The fourth reported switch closes the room, leaving the hiring decision to the approver. These are browser signals for review and cannot identify another application or verify every connected screen. The candidate hears the question on the meeting speaker. The panel sees the question text. Candidates can choose **Speak answer** or opt into **Listen after questions** with their room mic on. A pause ends the clip. Muting discards an unfinished clip. Only **Submit answer** sends the reviewed text for follow-up selection. The AI selects from unused approved follow-ups for that question or proceeds to the next question. The host retains control of meeting closure.

Use a test job to check playback, draft editing, mute, follow-ups, panel takeover and rejoin before rollout. The speaker has a 45-second reading allowance per AI turn. Replay and reconnection do not extend the deadline. The existing scheduled cutoff applies. No additional relay route, database migration or media recording is required for this feature on an existing internal interview installation.

### Reviewing a completed FrevMeet interview

Open **Talent Acquisition → Interviews → Interview report** for a closed room. For a completed session with transcription consent, **AI evaluation report → Questions** compares each submitted answer with the expected answer saved for that session. Follow-ups reference their main question. Instant panel questions have no saved rubric. Unsubmitted voice drafts and timeouts do not count as answers.

The existing worker processes answers after the session ends. **AI summary** links each cited excerpt to the original question. If a review fails, use **Retry failed AI review**. A response with no verifiable evidence requires manual review. **Panel review** loads only feedback visible to the current user and opens the existing feedback form. Completing the room and finalizing the hiring decision remain separate steps. Candidates cannot see expected answers, AI notes or panel feedback. Recording is optional.

### Video and answer clips

The schedule editor's **Interview with Frevo One** switch selects the existing
internal-video flow. OFF keeps the ordinary external meeting/location and invite
flow. The persisted `Internal HRMS interview` marker is retained for compatibility;
no new delivery column or schema migration is needed. Turning it off on an existing
schedule revokes its old candidate link, retains evidence, and requests room closure
through maintenance. An unstarted cancelled session may be configured again with
fresh links/consent; a started session needs another round. Do not stop the maintenance
worker while a room is still closing.

`InternalInterviews__Enabled` remains the deployment-level video gate. A disabled or
draining service cannot be selected for a new internal session; external scheduling
does not depend on it. Turning this global gate off does not invent external meeting
URLs for already scheduled internal interviews: HR must edit their meeting details.

`InternalInterviews__SpeechEnabled=false` is the default and independently blocks
answer-clip STT and question TTS, including direct API calls. Camera/microphone conferencing, optional
recording consent, and consented written answers/AI review remain separate. Ordinary
call audio is **not** STT/TTS. The saved `transcriptionEnabled` field also covers
written-answer storage consent; it is not an instruction to start a speech service.
The optional `roomTranscriptEnabled` flag requests speaker transcription through Server20 with its own protected connection to FrevSpeech. Saving candidate answers alone never enables room transcription.

## Existing installations

This change uses existing interview configuration JSON, session state, events and recording rows. No new migration is needed for an installation already using internal interviews. For a first installation follow the original feature migration below.

## Additive migration

Four feature-owned tables: `recruitment_internal_interview_sessions`, `recruitment_interview_questions`, `recruitment_internal_interview_events`, `recruitment_internal_interview_recordings`. No existing recruitment-table columns are altered. The narrow migrator also upgrades early local preview versions of these four tables.

After backup and explicit target verification, set the intended connection in the command environment and run:

```powershell
dotnet run --project Payroll.API -- --migrate-internal-interviews
```

Do not use `--prod`/the old full migrator as a shortcut. `appsettings.json` can target shared production, whereas Development is currently loopback. The automated repository tests create/drop only their own GUID-named local database; they do not migrate the configured `payroll` database.

## HRMS API environment (secrets belong only in deployment settings)

| Setting | Purpose |
| --- | --- |
| `InternalInterviews__Enabled=true` | Enable only after migration/service verification; default false |
| `InternalInterviews__DrainMode=true` | Pause new configuration, links, consent and session starts; existing live interviews, review and maintenance continue. Default false |
| `InternalInterviews__MaintenanceEnabled=true` | Explicitly keep room closure/retention running with the feature disabled. Default false; requires the additive tables and existing global workers enabled |
| `InternalInterviews__PublicPortalBaseUrl` | Portal HTTPS origin; localhost HTTP only for local testing |
| `InternalInterviews__RelaySecret` | Effective signing secret shared with both relay verifiers. Keep server-only. |
| `InternalInterviews__FrevMeetScope` | Optional server default of `off`, `test` or `all`. Saved meeting settings take precedence. |
| `InternalInterviews__FrevDeskRelayEnabled` | Optional server default for the standard DevSetu FrevDesk endpoints. |
| `InternalInterviews__RecordingDirectory` | API-side absolute path to the private shared recording mount |
| `InternalInterviews__MaxRecordingBytes=536870912` | Final replay-size guard; not a live filesystem quota |
| `InternalInterviews__SpeechBaseUrl=http://speech:8094` | Private speech sidecar |
| `InternalInterviews__SpeechEnabled=false` | Independent STT/TTS opt-in; default off; does not mute the video-call microphone |
| `InternalInterviews__SpeechApiKey` | Same private sidecar credential |
| `InternalInterviews__LocalModelId` | Optional explicit existing saved local model ID; otherwise the current primary must be local |
| `InternalInterviews__OllamaBaseUrl`, `InternalInterviews__OllamaModel` | Optional verified direct Ollama adapter, not necessary for the existing gateway |
| `InternalInterviews__ProviderTimeoutSeconds=120` | Direct Ollama budget; existing local gateway retains its own limits |
| `InternalInterviews__RetentionDays=30` | 1–365-day evidence retention |
| `BackgroundWorkers__Enabled=true` | Existing workers plus separate internal media/AI workers |

Preserve the existing `AttachmentStorage__DataProtectionKeyPath` across API restarts/replicas. Candidate link protection reuses that application's persisted protector with a separate purpose. Losing the key volume invalidates issued candidate links; it is not an AI-key migration. Verify API allowed-origin configuration also permits the `X-Interview-Token` header from the actual portal.

### FrevDesk voice relay

In **Security → Integrations → FrevMeet**, save the FrevDesk endpoints. Removing the FrevDesk override preserves meeting settings and the encrypted signing secret.

| Field | Server20 value |
| --- | --- |
| Transport identifier | `devsetu-websocket` |
| WebSocket URL | `wss://tserver2.eeslindia.org/devsetu/v1/voice-relay/ws` |
| Ticket Endpoint | `https://tserver2.eeslindia.org/devsetu/v1/voice-relay/ticket` |

Both browsers must open FrevOne over HTTPS, including for local testing. Both relay
endpoints must use the same trusted authority. Admins can edit the paths directly.
For a change of authority set `InternalInterviews__DevSetuTicketOrigin` on Payroll.API
to the new trusted HTTPS origin. Neither URL should contain credentials, queries or fragments.

#### Server20 ticket and voice flow

1. After acceptance and microphone permission each participant requests a ticket
   using their own authenticated call route. Payroll.API checks the active call and
   ticket ownership and posts `roomId`, `participantId` (admin or employee) and the
   browser's HTTPS `Origin` to DevSetu. The call GUID without separators is the room ID.
2. Payroll.API derives the server-only bearer using HMAC-SHA256 with the effective
   relay secret as the UTF-8 key and `devsetu-frevone-voice-ticket-v1` as the
   UTF-8 message, encoded as unpadded Base64url. If that secret rotates, update the
   relay's issuer digest too. Keep the bearer out of the portal, URLs and logs.
3. The browser sends `{"type":"auth","ticket":"..."}` first on the WebSocket.
   Each ticket is single use and expires in 30 seconds. A reconnect requests a
   fresh ticket. The client verifies the `ready.media` format and starts forwarding
   only after `peer.connected` is true.
4. Each binary frame contains 20 ms of 16 kHz mono signed little-endian PCM16,
   320 samples or 640 bytes. TLS terminates at the relay.
5. When both browsers support VP8 and the relay confirms `peer.canVideo`,
   participants can start or stop camera and screen sharing independently.
   Older clients continue with audio. Reconnecting stops both video sources.
   Participants must explicitly restart them after reconnecting.

## Devices and operation

The existing session now includes a browser-local pre-join camera preview, microphone
level meter, explicit speaker-test confirmation and camera/microphone/speaker selectors.
No device is opened on page load. Candidate checks appear after consent. Stop,
unmount/link change and late permission replies release acquired tracks. Device IDs
and preferences remain in page memory, not server logs or persistent storage.

Join respects selected inputs and camera/microphone-off choices. Inputs start
independently so a camera denial does not discard working audio.
If the browser blocks audio, use Enable meeting audio.
Voice-answer capture and AI question playback reuse the selected input/output.
Optional checks do not reject candidates or bypass any server consent/access guard.

Use HTTPS (localhost is suitable for local checks). Where output-device selection
is unsupported, choose the speaker through system/browser settings. A rendered
preview and moving level meter are local device checks, **not** verification of
remote reception, echo quality, recording, relay connectivity or STT accuracy.
Actual headset/webcam, permission revoke/unplug during a call, reconnect and
two-person audio/video tests remain required before enabling real interviews.
See [browser media permissions](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)
and [audio output selection](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/setSinkId).

- Typed answers and voice drafts require consent. Local STT fills an editable draft; it is not an automatically submitted answer. The fixed 120-second voice-processing/review allowance is anchored to the first voice request and never extends the overall scheduled end.
- AI questions come from the immutable selected bank. Follow-ups are at most three explicit approved question lines; Qwen may select a relevant allowed line, not invent another topic. Initial introduction/bank flow is labelled configured flow, not model-generated output.
- Hybrid handoff may select a skill section from that frozen bank. Unknown sections are rejected. Returning to another section does not repeat already asked questions or bypass the overall question limit.
- Reviews are durable per-answer draft observations with exact answer quotes and host-bound question/answer IDs. Failed inference waits for an explicit panel retry. No browser events enter the model, and no score/hiring recommendation is saved into the recruitment workflow.
- The AI queue admits actionable live turns only: introduction, submitted answer or an elapsed response window. Waiting questions and current-turn failures do not occupy the first worker page. The voice grace matches answer admission's bounded deadline; human retry or a new control section may make a failed turn eligible again. This is tested with actual MySQL, not a claimed production concurrency benchmark.
- A separate combined review uses the complete submitted question/answer set, never browser observations or AI-written per-answer prose as source evidence. At most two short highlights may include directly supported cross-answer clarification, with quotes from at least two distinct answers. Host-bound answer/question IDs and timestamps link back to the original timeline. Unanswered questions/counts are computed by the host, not invented by the model. Human notes remain attributed separately.
- Combined input must fit the current 12,000-byte content budget (including system instructions) and 256-output-token local profile. Oversized transcripts fail visibly; no silent truncation, partial-input summary or automatic cloud fallback. This is not exhaustive analysis. Larger-session context/chunking and real-model accuracy still require validation. Failed combined analysis does not erase per-answer drafts and waits for an explicit human retry; successful work is idempotent. Recovered failures remain as history, not current warnings.
- Media startup/closure is persisted and retried by the server. Closure failures remain visible; do not assume users disconnected until closure is confirmed. There is a bounded maintenance cadence, not a promise of immediate closure if the media server/network is unavailable.
- Open and ticket calls for capture rooms require explicit confirmation of the requested policy. Reconnect must retain the same policy and artifact. Replay needs a verified local recording and a short-lived session-bound playback ticket.
- Live room participants are checked against fresh active-user/client/location/role/panel access on the maintenance cadence. Removal failures remain visible; do not promise immediate revocation while media/network is unavailable.
- When an unstarted original interview is rescheduled, Use updated schedule revokes old links/consent and preserves the question snapshot/audit. A started session cannot be reset. Question-bank edits affect future configuration, not the consented snapshot.
- Retention removes only the known interview file, transcript, notes and AI drafts after confirmed room closure; it does not delete the candidate or original hiring record. Downloaded copies cannot be revoked retroactively.
- Prefer `Enabled=true`, `DrainMode=true` for planned maintenance: admission is blocked in repository methods as well as UI; live sessions can reconnect, save answers, complete and produce draft reviews. Leave `BackgroundWorkers__Enabled=true`. After rooms close, use `Enabled=false`, `MaintenanceEnabled=true` to continue retention/private-media finalization without exposing the feature or accepting new work. If disabled while a session is still active, maintenance cancels only that internal session and requests room closure; the original hiring result is untouched. The server records the reason. Closure can still fail and retry, so verify `MediaState=Closed` before shutting down the media service.
- All-off defaults remain inert on installations without these tables. `BackgroundWorkers__Enabled=false` remains the global stop/isolation switch and disables maintenance too; at least one correctly configured worker instance must remain running until room closure and retention responsibilities are transferred. Configuration changes across API replicas need coordinated deployment, not a promise of instantaneous global drain.
- If a waiting/unstarted session reaches its deadline while admission is paused, maintenance cancels that internal session with the maintenance reason instead of blaming the candidate with No Show. Reschedule through the existing HR workflow.
- Payload-free candidate browser events use a bounded, credential-fingerprint-partitioned sessionStorage retry queue. No bearer credential or clipboard content is persisted. Offline/reload retries retain the original event ID; expired/revoked/closed sessions stop accepting evidence and show unconfirmed counts rather than bypassing security.

## Verification commands and release checklist

```powershell
node tools/test-internal-interview-backend.mjs
$env:HRMS_TEST_UI_URL='http://127.0.0.1:5184'
node tools/test-internal-interview-ui.mjs
# Separate opt-in: actual Program/auth/recruitment API with a disposable full local database.
# Requires built UI preview and permission to create/drop its GUID test database.
node tools/test-internal-interview-backend.mjs --portal
```

Speech HTTP contract tests: `python deploy/internal-interviews/speech/test_server.py` (mock voices/STT, no downloads). A temporary signed portable Python was used for these checks; this does not validate actual Whisper/Piper packages/models.
Before enabling capture for candidates verify authorized two-browser media, playback and seeking, guest consent, automatic expiry, extension, reconnection, retention and private file cleanup with synthetic data. Check speech load and quota behavior. Keep the previous application artifacts and service configuration for rollback. Drain active rooms and capture jobs before switching versions.
