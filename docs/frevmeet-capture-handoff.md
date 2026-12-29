# DevSetu agent request for Server20

Implement optional room recording and speaker transcripts in **DevSetuFrevMeet only** for FrevOne. Read the FrevOne implementation in `D:\FrevOHRMS\hrms\Payroll.API\Services\FrevMeetCapture.cs` and `FrevMeet.cs`. FrevOne is ready for the contract below. Do not change FrevOne, FrevDesk, LiveKit, IIS, the gateway, existing credentials, ports or pilot limits. Run locally first. Back up before an approved rollout and never restart during active calls. Report resource usage and rollback instructions. Do not enable capture globally.

## Existing authenticated control API

Use the current bearer authentication and POST JSON to `https://tserver2.eeslindia.org/devsetu/v1/frevmeet/control`. Keep the WebSocket protocol, URL, signed controls, origin checks, single-use tickets, extension and closure behavior unchanged. No new public endpoints. Every JSON success must return `{"ok":true,"roomId":"<same 32 lowercase hex>"}` with the additional fields described below. Keep responses under 32 KiB UTF-8 and return promptly. Downloads are binary. Never expose artifacts or controls over a browser ticket.

1. Accept optional `capture` on **open** and **ticket** for interview rooms only (maxParticipants 15). Example

   ```json
   {"version":1,"recording":true,"transcript":true,"language":"hi"}
   ```

   Accept either feature or both, language en or hi. Missing capture means both off. Never capture Test meetings (12) or FrevDesk. Validate and pin the exact policy per room, reject mismatches and never start another recording on reconnect. Return that exact object as `capture` on each successful capture open and ticket. If capture cannot start, reject the request. No silent downgrade or upgrade. An unrecognized capture version must fail. Other controls such as extend and list omit capture and preserve the pinned policy.
2. **capture-check** takes a random throwaway roomId and the same capture object. Verify capability, encoder, private storage and/or speech availability, echo capture on success. No room, ticket, recording, admission or quota reservation. Return a non-2xx error if unavailable.
3. **capture-status** takes roomId and `after`, the last saved integer sequence (initially 0). Valid even after close and scheduled expiry. Return `state` equal to `processing`, `ready` or `failed`. A ready example follows. The checksum shown is a placeholder.

   ```json
   {
     "ok":true,"roomId":"0123456789abcdef0123456789abcdef","state":"ready",
     "recording":{"sizeBytes":123456,"sha256":"<64 hex characters>","startedAtUtc":"2026-12-29T04:00:00Z","endedAtUtc":"2026-12-29T04:30:00Z"},
     "transcript":[{"seq":1,"participantId":"candidate","offsetMs":1200,"text":"Example"}],
     "more":false
   }
   ```

   Return immutable finalized pages only. Repeat recording metadata on **every** page including the last. For unrequested or permanently failed parts return null. For a successful empty transcript return []. Use failed only when no requested output can be delivered. Never report a partial recording as successful. Use monotonically ordered integer seq starting at 1, no gaps, strictly after the cursor. Use authenticated identity candidate, panel-<positive integer> or guest-<32 hex>. Offset in milliseconds from media start. Return at most 100 nonempty segments per page, at most 4000 characters each, within the JSON byte cap. Set more=true only with a nonempty page and remaining entries. Do not split phrases into individual words. Preserve the same result on retries and after restart. An expired/unrecoverable job must eventually return failed rather than retry forever.
4. **capture-download** takes roomId. Return HTTP 200 uncompressed `video/mp4` with correct Content-Length and bytes matching the SHA-256 manifest. Stream privately using the same authenticated POST. No URL, redirect, base64, path or user-supplied file names. Verify browser playback, seeking after import, gateway limits and long transfers. FrevOne defaults to 512 MiB per MP4. Configure a matching cap and fail explicitly on overflow.
5. **capture-release** takes roomId. After durable import FrevOne asks you to delete that room's spool including transcript and temporary files. Return `released:true` even on a valid retry after deletion. Never release active rooms. Preserve closure markers and prevent replay. Enforce an independent bounded spool TTL (e.g. 24 hours or less than FrevOne retention), including failed jobs and abandoned partial files.

## Implementation and verification

Start on actual admitted media only. Mix authorized audio, cameras and shared screens into one synchronized H.264/AAC MP4. Keep muted periods silent, handle reconnects and layout changes, and do not add a participant. Use bounded queues off the forwarding loop. For transcripts use per-speaker audio sent server-side to existing FrevSpeech on Server100 over HTTPS at `https://eeslindia.org/FrevSpeech/transcribe` with the protected X-Speech-Key. Obtain it only from approved secret storage. Use the supported WAV contract and respect 429, timeouts and shared speech capacity. Transcript-only must never persist raw media. Keep AI's existing answer-clip transcription independent. No chat, tokens, names, transcript contents or media in logs. Use private ACLs, size and time limits, and authenticated room-scoped lookups.

Finalize asynchronously on host close or scheduled expiry using the latest extended deadline. Immediately release the live room slot. Preserve job state across restart. Test disabled, recording-only, transcript-only, combined, bad auth, mismatched policy, replay, concurrent isolated rooms, reconnect, camera/share changes, extension, expiry, duplicate close and release, pagination, checksum, silent room, partial failure, full disk, timeout and spool cleanup. Verify public 443 with synthetic peers and media when authorized. Report the tested capacity and relay version, leaving all unrelated services untouched.
