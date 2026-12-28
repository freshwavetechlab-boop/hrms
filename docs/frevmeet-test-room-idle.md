# DevSetu agent request for Server20

Update only DevSetuFrevMeet. Keep the current WebSocket and control URLs, authentication, pilot limits and ports. Leave FrevDesk, LiveKit, IIS, the gateway and other services untouched. Test locally first. Back up the service and avoid restarting it during active calls.

Implement automatic closure for **standalone Test meetings only**. In the existing signed FrevMeet v1 control contract these rooms use `maxParticipants=12`. Interview rooms use 15 and must keep their current behavior.

- Start a configurable 120 second timer when the last authenticated socket leaves a previously occupied room. Never start it on open, ticket issuance, a failed join or a lobby visit. Count muted and camera-off users as present.
- Cancel on a successful admission. A replacement socket or stale disconnect must not remove the current peer or close an occupied room. Check room instance, deadline and actual membership again on expiry. Enforce the deadline on admission even if a timer callback ran late. Scheduled expiry and manual host close always take precedence.
- Reuse the existing close path. Revoke outstanding tickets, release the room slot, clear timers and preserve the hashed closed-room marker until scheduled expiry across restarts. Reject open and ticket for closed rooms with HTTP 410. Make repeated close safe.
- Keep the authenticated `list` response backward compatible. Add `idleTimeoutSeconds: 120` only when the relay owns the timer for that Test room, and `closed: true` with `participants: []` for a closed room while its marker exists. An unknown or never-joined room must not be reported closed. FrevOne already reads both fields. Without the timer flag it checks attendance every 15 seconds and applies its own fallback.
- Verify never joined, last person leaving, reconnect at 119 seconds, disconnect during screen share, duplicate seat, close at 120 seconds, old link and ticket refusal, scheduled expiry, manual close and two isolated rooms including an unaffected interview. Report test results, slot release and rollback steps. Do not log tokens, media or personal details.
