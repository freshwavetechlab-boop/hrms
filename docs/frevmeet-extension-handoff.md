# DevSetu agent request for Server20

Deploy the locally tested interview timer change to **DevSetuFrevMeet only**. The updated source and regression tests are in the DevSetu 2 workspace under `.local/frevmeet-server20/rooms.mjs` and `.local/frevmeet-server20/test/relay.test.mjs`. Compare with the running version first. Preserve any later fixes including idle closure. Port only the extension changes if the files differ. Keep all existing URLs, service credentials, limits, ports, IIS, FrevDesk and LiveKit unchanged.

- Run `npm test` in the local relay directory. Verify that the existing authenticated control endpoint accepts `{"action":"extend","roomId":"<room>","previousEndUtc":"<old UTC>","endUtc":"<new UTC>"}` only for an open 15-seat interview. Confirm the new deadline in `endUtc`. Allow 1–120 whole extra minutes within the existing lifetime limit. An exact retry is idempotent. Keep strict open and ticket checks. Reject an expired, unknown, manually closed or standalone Test room.
- Back up the installed version. Use an idle deployment window. Do not restart during active meetings. Keep rollback available and never print credentials or access links.
- Verify with a private disposable interview and two synthetic peers. Extend once, retry the same command, keep both connections alive beyond the original deadline and test a fresh ticket using the new time. Confirm expiry at the extended deadline, immediate host close and isolation of a second room. Clean up the test rooms and report the results and rollback steps.

The candidate prompt, question release, browser warnings and fourth-switch close are handled by FrevOne. The relay requires no new permission to read browser data.
