# Moving FrevOne calling and interview services

**Security → Integrations → AI Integration → Environment & migration** shows the current Payroll.API instance. Download the ENV example before moving. Keep the previous configuration for rollback. The example omits secret values. The existing database holds model settings, encrypted overrides, room metadata and pause flags.

## What travels

The source kit contains FrevMeet, the two-person FrevDesk relay, FrevSpeech and local tests. Build it from the HRMS repository with Node 24 using `node tools/integration-migration/build.mjs "<DevSetu checkout>/.local" "<new directory>"`. It does not include production data, the LLM, model weights, interpreters, service wrappers, certificates, credentials or recordings. Install those separately on the target. Review model licences before moving any speech assets.

## Prepare the new host

1. Keep the existing service online while preparing the replacement. Use private service accounts and restrict the configuration and media directories to those accounts. Each backend binds to loopback. Publish the existing HTTPS and WSS routes through the gateway. Preserve WebSocket upgrades and browser Origin headers.
2. In each Node folder run `npm ci --ignore-scripts` and `npm test` before replacing example origins. The bundled tests use local sockets and synthetic data. Restore protected verifier files privately. Never put credential values in the source archive.
3. For FrevDesk create `relay.local.json` from `relay.local.example.json`, set the new public base ending in `/devsetu/` and restore the existing issuerHash. Start `node relay.mjs` with the FrevDesk folder as its working directory. Default port is 8971.
4. For FrevMeet edit `settings.json` to allow the real HTTPS portal origins. Restore `control.sha256` and the protected closed-room markers in `state` when cutting over. Start `node server.mjs` from this directory. Default port is 8972. Keep pilot limits until separately load tested.
5. For FrevSpeech install the pinned Python dependencies in `requirements.txt`, the approved Whisper directory under `models/whisper`, the two Piper voices `models/en.onnx` and `models/hi.onnx` with matching .json files, and the existing private `speech.sha256`. Run `python speech_host.py` on loopback port 8094. Use the Windows adapter as the entry point.
6. For optional capture restore the private Python runtime at `FrevMeet/.capture-runtime/python.exe` with the same validated PyAV and NumPy versions. Create protected `capture.private/spool` and restore `capture.private/speech.key` for transcripts. **Set FREVMEET_SPEECH_BASE_URL on the new FrevMeet service** to the full trusted speech HTTPS base including its prefix. This is separate from the Payroll.API speech setting. The packaged worker has no fallback to the old domain. Enable capture by copying `capture.config.example.json` to `capture.config.json` after setup. Restart the new service and verify both capabilities.
7. Configure automatic startup and recovery on the new host. Keep the new service private until all routes have passed checks.

| Public route | Local route |
| --- | --- |
| /devsetu/v1/voice-relay/ticket | 8971 /ticket |
| /devsetu/v1/voice-relay/ws | 8971 /ws |
| /devsetu/v1/frevmeet/control | 8972 /v1/frevmeet/control |
| /devsetu/v1/frevmeet/ws | 8972 /v1/frevmeet/ws |
| /FrevSpeech/health, /FrevSpeech/transcribe, /FrevSpeech/synthesize | 8094 with /FrevSpeech stripped |

## Cut over

- Let all existing meetings, calls and capture transfers finish first. Preserve private database backups, encryption keys, and recording storage. New rooms can be stopped in the FrevMeet tab. A changed trusted gateway can invalidate pinned routes, even for pending imports.
- In Payroll.API and any workers update `InternalInterviews__DevSetuTicketOrigin` to the new HTTPS origin without a path and `InternalInterviews__SpeechBaseUrl` to the new speech base. Keep the effective relay secret aligned with both verifiers. An encrypted portal signing secret takes precedence over the server secret. Keep the private recording volume at the configured absolute directory. Redeploy the affected API instances.
- For independent checks set optional `InternalInterviews__RelayHealthUrl` to a separate private HTTPS URL reachable by Payroll.API, for example a protected internal proxy for FrevMeet's loopback GET /health. It must return JSON containing `ok: true` or `status: "ok"` without requiring a key in the URL. Expose only readiness on the internal route. Without a separate route the host is unverified during gateway outages.
- In Environment & migration use **Align saved routes** for standard paths. This replaces custom URLs in both saved overrides while preserving the scope and switches. Custom paths can instead be edited separately. Check the active provider and local recovery settings under **AI model pool** if the LLM moved.
- Verify both WebSocket upgrades, gateway, credential checks, capture and speech. Status refreshes while the page is open, with up to 20 seconds of cached results. No health request creates a room or submits speech. Verify real browser media separately with an authorized test pair before resuming calls.

## Roll back

Pause new sessions and finish any in-flight work. Restore the previous gateway routes, private volume, server variables, service verifier files and portal URLs. Redeploy the API, check status and restore the previous scope and pause switches. Never target two relays for the same active room.
