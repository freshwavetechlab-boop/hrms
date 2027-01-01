# Internal interviews with FrevMeet

## Rollout and storage

See [service migration and diagnostics](integration-migration.md) for gateway changes, direct health checks, the source kit and rollback.

Deploy the API, Admin and ESS builds together between calls. Drain old rooms and finish any pending legacy recordings first. The only interview and test room provider is FrevMeet. FrevDesk uses its independent two-person relay. Both use existing HTTPS/WSS on port 443.

1. In **Security → Integrations → AI Integration → FrevMeet**, select **Test meetings and all interviews**. The control URL is `https://tserver2.eeslindia.org/devsetu/v1/frevmeet/control` and WebSocket URL is `wss://tserver2.eeslindia.org/devsetu/v1/frevmeet/ws`. Test-only scope disables new interviews. Off disables new rooms. Existing FrevMeet rooms retain their saved endpoints.
2. Keep the effective relay signing value. For new Coolify installations set `InternalInterviews__RelaySecret` on the API at runtime. Existing `InternalInterviews__LiveKitApiSecret` remains a fallback during the rename. Saved encrypted portal credentials keep precedence and the existing integration row stays in place. Never rotate the value without coordinating both relay verifiers. The retired server URL, API URL, API key, webhook flag and egress settings are unused.
3. For optional room capture implement the [DevSetu handoff](frevmeet-capture-handoff.md) on the relay. Without this upgrade keep both room options off. Ordinary interviews and consented FrevoPilot answer clips work independently. The speech-only Compose example is optional for sites without a speech service.
4. For MP4 recording mount a persistent private volume into every API worker and replica, for example `/data/frevmeet-recordings`. Set `InternalInterviews__RecordingDirectory` to its absolute container path. Create the directory first, grant the API read/write/delete and exclude it from public file serving. Keep an existing private mount in place for older replays. Monitor storage and quotas. Transcript-only rooms need no recording volume.
5. In interview setup, use the **Recording** and **Room transcript** switches under the language and mode selectors. Both default off. For audio, video and shared screens on a recording-only relay, turn on **Recording** and leave **Room transcript** off. A full-room transcript also requires FrevSpeech configured on the relay. The availability check does not reserve a slot. Saving checks the exact selection again and never drops an option silently. Participants see the policy before joining. The candidate must consent and guests must acknowledge the notice. AI answer clips are governed separately from whole-room transcription.

The API closes the live room first. A separate background worker reads the finalized transcript in ordered pages and imports the private MP4 through the same control URL. It checks size, SHA-256 and type before atomic publication. A failed transfer leaves the recording unavailable, and the worker retries. After local commits the worker requests spool deletion. The relay must enforce a separate temporary storage deadline. Set the spool limit no longer than the FrevOne retention window.

The panel can use **Interview report → Meeting review** or **AI evaluation report** to read the room transcript and open a protected replay. Each playback request checks the original login session, current user, client, location, panel access and retention. Old history and private MP4 files remain readable. FrevMeet participant history uses server roster observations and distinguishes browser reports. A roster sample alone cannot give an exact join or leave time.

### FrevMeet voice interviews

For new AI or Hybrid rooms select **Security → Integrations → AI Integration → FrevMeet → Test meetings and all interviews**. The relay is selected when the session starts. Existing live rooms keep their transport.

#### Prepare questions for a round

1. Use **FrevoPilot Interview Studio** to prepare common job questions. Keep the same core questions and evaluation criteria for comparable rounds. Studio uses the position JD, skills and ATS priorities. These defaults stay independent of individual applications.
2. Open the scheduled interview in FrevMeet. Select AI or Hybrid, language, level and **Question format**. **Open-ended** allows spoken or typed answers. **MCQ only** gives four choices per question. **Mixed** starts with alternating types and requires both within the configured question limit. Choose **Draft with FrevoPilot** for up to three initial round questions. Stop, edit, regenerate, discard or add more within the 40-question limit.
3. The scheduler needs access to the application and candidate. FrevoPilot uses the posting JD when available, job-related details from the active parsed résumé attached to this application, or confirmed application answers if no résumé is attached. **Job only** appears when no usable applicant evidence is available. The question mix rotates through work scenarios, personal examples, trade-offs, diagnosis and practical tasks. Review the details for accuracy. The draft is provisional and the source label describes the material sent to the model.
4. Review the criteria and allowed follow-ups. **Approve for this round** stages the extra questions in the browser. **Save interview** stores the approved questions in the room snapshot. They follow the selected common questions and never update the shared job bank. If the source changed, discard the stale set and regenerate. Saved rooms do not regenerate on reopen. A model outage leaves the job bank available.
5. After the interview, **Interviews → All answer reviews** filters retained rounds by cited criteria, points to verify, pending analysis or manual review. In **AI evaluation report**, check the actual answer and the quoted criterion before accepting a suggestion. One answer can contain both supporting evidence and a point to verify. These counts do not determine a hiring outcome.

**Device coverage** is the percentage of guided question time with both camera and entire-screen sharing reported active. Overlapping gaps count once. Missing or ambiguous device timings leave both coverage and the session score unconfirmed. **Session activity** lists local start and end times, durations and instantaneous events. Browser intervals use capture offsets so delayed reports arriving together do not appear artificially short.

**Session trust** summarizes reported session conditions for the live interviewer, Panel review and Session activity. The Admin interface starts with the whole device coverage percentage, subtracts the following points and floors the result at zero. The defaults are review heuristics. They do not measure a person's honesty and are independent of interview marks, candidate rankings and hiring decisions.

| During guided questions | Deduction | Maximum per session |
| --- | --- | --- |
| Tab or window switch | 5 per absence until return, ignoring raw blur and duplicate warnings | 20 |
| No face detected | 3 per sustained episode | 15 |
| Multiple faces detected | 5 per sustained episode | 20 |
| Face off centre | 1 per sustained episode plus 1 per complete 10 seconds after detection in that episode | 10 |

Only measured intervals add time points. An absent framing check costs no points. With no framing observations the score is labelled **Partial**. The breakdown is calculated from retained events when a report opens, including for earlier interviews. Deploy Admin only for this calculation on installations already receiving the framing events.

The optional framing check is selected by default on the AI question invitation. Candidates can turn it off before joining or stop it during questions, including on a switch warning. The tab remembers the choice for that interview. While the candidate shares the screen and camera, the detector checks fresh camera frames even when the tab is hidden. Background throttling can slow checks. Missing frames pause detection until fresh frames arrive.

The on-device detector checks the full frame and, when needed, overlapping square regions to find smaller faces. Duplicate detections are merged. Sampling runs about every 750 ms. Three consecutive readings confirm no face or multiple faces. Two single-face readings clear those alerts even at the edge. A single face outside the middle half of the preview must stay there for at least six seconds before an off-centre alert. Two centred readings clear that alert. Durations start at detection. Lighting, background photos, occlusion and camera angle can affect results. The check sends no images, coordinates or landmarks. It cannot establish gaze, head orientation or outside assistance. Framing and focus reports are for panel clarification only and do not affect device coverage or interview marks.

The AI invitation offers microphone audio by default unless the candidate muted it. The candidate can uncheck the option to type instead. The browser still controls microphone permissions and requires the user to select a specific screen preview and confirm sharing. A reconnect in the same AI or hybrid interview restores only an already live candidate microphone. It does not automatically share the screen.

Deploy the API before Admin to accept framing and blocked screen selection events. No schema, media server or model change is needed. The host sees a blocked tab, window or unverified selection while waiting for the candidate to share an entire screen. A blocked selection sends only the source category. It does not send a title or pixels, consume a switch warning or count as an additional interruption.

FrevoPilot normalizes harmless citation formatting and retries an invalid passage reference once against the same answer and rubric. Unresolved references cannot receive marks. Use **Retry FrevoPilot review** on a completed interview to rerun previously failed reviews.

#### Provider selection and answer keys

In **Security → Integrations → AI model pool**, use **Make active** on a saved, enabled provider. A change of the global ACTIVE model applies to the next inference request, including question drafting, clarification, follow-up selection and open-answer reviews. Already approved questions remain fixed until edited. Rebuild an existing draft explicitly to use a new provider. An interview request never fails over to a second provider. Other tasks using Auto Switch can promote a new global primary, which affects subsequent interview requests.

Selecting a cloud model such as Gemini sends job details, relevant professional profile excerpts and open-ended answer text to that service for the corresponding tasks. The API masks common contact patterns. This cannot guarantee removal of all personal details from free text. Review the organization's data-sharing permissions before activating cloud processing. Media, speech synthesis and transcription keep their separate FrevMeet and FrevSpeech settings.

Review all four MCQ options, select one correct answer and verify the explanation before saving. The job bank stores the options and key together. Each room keeps its own copy. The candidate receives only choices for questions already asked. Only an exact choice can be submitted. The server compares it against the saved key without any model call or follow-up. **AI evaluation report** separates correct, incorrect and unanswered MCQs. The closed-room card counts graded submissions. Qualitative feedback covers open answers only. These results leave the hiring decision with the panel.

Run the additive migration below before deploying the API and Admin UI together. There is no change to FrevMeet or FrevSpeech.

Enable the interview background workers and select an active model. Set `InternalInterviews__SpeechEnabled=true`, `InternalInterviews__SpeechBaseUrl` to the private speech service base address, and `InternalInterviews__SpeechApiKey` to the service's `SPEECH_API_KEY` (at least 32 characters). The URL and key stay on the API. Check the Whisper model and the Piper voice for the selected language before inviting candidates. The setup warning checks the settings only. It does not test service reachability or installed models.

The panel admits the candidate. The host selects **Start questions** when ready. Before guided questions, the candidate confirms camera access and shares an entire monitor. A tab, single window or unverified source is refused before video is sent. Other participants can present a window or tab. If the candidate stops sharing or turns off the camera, restoring both is required to answer. The timer keeps running. During guided questions a hidden tab or a window losing focus for at least half a second counts toward the same three warnings. The fourth reported switch closes the room, leaving the hiring decision to the approver. These are browser signals for review and cannot identify another application or verify every connected screen. The candidate hears the question on the meeting speaker. The panel sees the question text. Candidates can choose **Start talking** or opt into **Listen after questions** with their room mic on. A pause ends the clip. Muting discards an unfinished clip. Only submitting the answer sends the reviewed text for follow-up selection. The AI selects from unused approved follow-ups for that question or proceeds to the next question. The host retains control of meeting closure.

Use a test job to check playback, draft editing, mute, follow-ups, panel takeover and rejoin before rollout. The speaker has a 45-second reading allowance per AI turn. Replay and reconnection do not extend the deadline. The existing scheduled cutoff applies. No additional relay route or media recording is required.

When a candidate has consented to transcription and speaks over FrevoPilot with an active microphone, **Pause & listen when I speak** stops playback. The browser keeps up to 240 ms of recent microphone audio in memory during the prompt to preserve the first syllable. The detected answer goes to FrevSpeech for a draft. Candidates can disable interruptions independently of **Listen after questions**. To test, interrupt with “Please explain the question” and verify a simpler prompt appears without submitting an answer. Use headphones if speaker echo causes false interruptions.

For an optional expressive voice upgrade, see the [FrevSpeech delivery handoff](frevspeech-delivery-handoff.md).

### Reviewing a completed FrevMeet interview

Open **Talent Acquisition → Interviews → Interview report** for a closed room. For a completed session with transcription consent, **AI evaluation report → Questions** compares each submitted answer with the expected answer saved for that session. Follow-ups reference their main question. Instant panel questions have no saved rubric. Unsubmitted voice drafts and timeouts do not count as answers.

The existing worker processes answers after the session ends. **AI summary** links each cited excerpt to the original question. If a review fails, use **Retry failed AI review**. A response with no verifiable evidence requires manual review. **Panel review** loads only feedback visible to the current user and opens the existing feedback form. Completing the room and finalizing the hiring decision remain separate steps. Candidates cannot see expected answers, AI notes or panel feedback. Recording is optional.

### Video and answer clips

For a recorded AI or Hybrid interview, the candidate consents to both room recording and answer transcription before joining. **Start talking** and **Add more** use the existing room microphone. FrevSpeech returns editable text. **Submit with audio** attaches the original microphone clips to that answer. Editing the draft does not edit the audio. Clearing the draft removes its clips. Unchecking the attachment sends only the reviewed text. The room recording continues independently and can still contain those words. Recording OFF, typed answers and MCQs create no answer audio files.

Authorized reviewers can open **Interview report → Questions → Candidate answer** and select **Play original audio** or a numbered part. **Recording** plays the full meeting, including other speakers. Both use the same protected private volume, scoped playback tickets and retention period. Only submitted text enters scoring. Older text answers cannot be converted back to the original voice.

Use **Interview review** in the candidate’s ATS assessment or open a round from interview history. Rounds are scoped to the selected job application. In **Recording**, load the protected replay. **Full view**, **Shared screen** and **Camera** focus on regions of the same video. To inspect a different tile, zoom and drag. The camera preset assumes the screen and camera were both present in the FrevMeet layout.

Select an activity time to jump to a reported switch, warning or other session event. Marker times are approximate. Overlays use the stored session timeline and are not part of the MP4. Events outside the recorded interval remain listed without a seek action. The activity view shows the session trust deductions separately from interview marks and the panel decision. Only content from captured sources can appear in the video.

Each submission can include up to 10 parts totaling 12 MiB. Allow multipart requests up to 12 MiB plus 64 KiB of form data through the API proxy. The cumulative answer audio limit per interview equals `InternalInterviews__MaxRecordingBytes`, separate from the room MP4 limit. Plan volume capacity for both. The API checks each clip against a short-lived receipt from the successful transcription for the same invitation and question. No extra relay or speech service operation is required.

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

Before rolling out original answer playback on an existing HRMS database, run [InterviewAnswerAudio.sql](../Payroll.API/Database/InterviewAnswerAudio.sql) or the additive interview migration below. It adds nullable `AnswerEventId` and `ClipIndex` to the existing recordings table. Both stay NULL on full-room videos. Deploy the API and Admin between interviews. Avoid rolling back to a single-record maintenance worker while there are retained answer clips.

## Additive migration

The narrow migrator creates or upgrades the four interview tables. On an existing installation, the equivalent individual MySQL scripts are [the MCQ upgrade](../Payroll.API/Database/InterviewChoices.sql) for missing `ChoicesJson` and [the question weight upgrade](../Payroll.API/Database/InterviewQuestionWeight.sql) for missing `QuestionWeight`. Run the relevant script before deploying the API and admin UI. Existing bank questions keep their type and receive equal weights of 10. Existing room snapshots are unchanged. Drain rooms before rolling back to an older API or UI that cannot interpret multiple-choice questions.

### Check interview scoring

1. In Interview Studio open a job, adjust the relative weights (whole numbers from 1 to 100) and save the job default. New suggestions use matching skill or ATS criterion weights where available. An unweighted required skill starts at 20 and other topics at 10. Check those starting values for the role. Editing weights does not rescore a previously configured room.
2. Complete a consented AI or Hybrid round. Open **Interview report → AI evaluation report → Score comparison**. The panel member submits their usual feedback first. They can compare their own submitted score. A super admin sees the panel aggregate once all assigned feedback is present, using the interview’s average, median or chairperson rule.
3. For a calculation check, a 60-weight open answer marked partial (2/4) and a 40-weight correct MCQ (4/4) give 70/100. Against 76 from the panel, the difference is −6 points. Follow-ups, activity signals and human discussion carry no extra marks. Missing answers, missing evidence and old open-answer reviews without a rubric band leave the total incomplete.
4. Job validation reports the mean absolute gap and the signed AI minus panel gap, in points. It compares complete pairs from the current interview and at most 49 other retained rounds with the same job, question snapshot, asked order, mode, timing settings and panel method. Track the pair count and inspect disagreements. Agreement alone does not demonstrate predictive validity. No hiring status, ATS score or human feedback is changed by the report.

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
| `InternalInterviews__LocalModelId` | Legacy saved local model ID when no ACTIVE integration or direct Ollama URL exists |
| `InternalInterviews__OllamaBaseUrl`, `InternalInterviews__OllamaModel` | Optional direct Ollama adapter when no ACTIVE integration exists |
| `InternalInterviews__ProviderTimeoutSeconds=120` | Direct Ollama budget; existing local gateway retains its own limits |
| `InternalInterviews__RetentionDays=30` | 1–365-day evidence retention |
| `BackgroundWorkers__Enabled=true` | Existing workers plus separate internal media/AI workers |

Preserve the existing `AttachmentStorage__DataProtectionKeyPath` across API restarts/replicas. Candidate link protection reuses that application's persisted protector with a separate purpose. Losing the key volume invalidates issued candidate links; it is not an AI-key migration. Verify API allowed-origin configuration also permits the `X-Interview-Token` header from the actual portal.

### FrevDesk voice relay

In **Security → Integrations → AI Integration → FrevMeet**, save the FrevDesk endpoints. Removing the FrevDesk override preserves meeting settings and the encrypted signing secret.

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
- AI questions come from the frozen room snapshot of shared and round-specific questions. FrevoPilot may choose from up to three approved follow-ups for the current question. The introduction uses configured wording.
- Hybrid handoff may select a skill section from that frozen bank. Unknown sections are rejected. Returning to another section does not repeat already asked questions or bypass the overall question limit.
- Reviews are durable per-answer draft observations with exact answer quotes and host-bound question/answer IDs. Failed inference waits for an explicit panel retry. No browser events enter the model, and no score/hiring recommendation is saved into the recruitment workflow.
- The AI queue admits actionable live turns only: introduction, submitted answer or an elapsed response window. Waiting questions and current-turn failures do not occupy the first worker page. The voice grace matches answer admission's bounded deadline; human retry or a new control section may make a failed turn eligible again. This is tested with actual MySQL, not a claimed production concurrency benchmark.
- A separate combined review uses the complete open-ended question and answer set. It excludes browser observations, MCQ choices and AI-written per-answer prose. At most two short highlights may include directly supported cross-answer clarification, with quotes from at least two distinct answers. Host-bound answer/question IDs and timestamps link back to the original timeline. The server computes unanswered questions and counts for all formats. Human notes remain attributed separately.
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
