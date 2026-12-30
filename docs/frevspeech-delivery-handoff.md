# FrevSpeech timing and voice handoff for the DevSetu agent

Prepare an update for the existing Server100 FrevSpeech service. Test offline first. Wait for approval before deploying. Leave FrevMeet, FrevDesk, Whisper, the gateway, credentials, ports and other services unchanged.

## Synchronize the avatar with existing voices

Port the synthesis and timing changes from [server.py](../deploy/internal-interviews/speech/server.py) to Server100's existing handler. Preserve its Windows service setup, concurrency controls and authentication. Check whether the Windows loader constructs PiperVoice directly. The model session must expose the duration output for alignment. With Piper 1.8 use the [alignment extra](../deploy/internal-interviews/speech/requirements.txt) and enable `include_alignments=True` in both the actual model loader and synthesis call. Keep the original ONNX files unchanged. Stage dependencies offline and retain existing CPU thread settings.

For requests with `lipSync` equal to `v1`, append the optional padded `fvm1` RIFF chunk from the reference implementation. It contains UTF-8 JSON pairs of cumulative end time in milliseconds and IPA phoneme, calculated from the same synthesis pass. Preserve all PCM samples and the WAV response type. Return ordinary WAV for legacy callers or missing, partial or invalid timing. Set `PIPER_ALIGNMENTS=false` to disable the feature without changing the endpoints.

Run [the contract tests](../deploy/internal-interviews/speech/test_server.py) and verify **actual** timings from the Windows service for one and two sentences in each supported voice before rollout. Confirm the last cue matches the clip duration, legacy clients can decode the same PCM, and playback speed, cancellation and simultaneous requests still work. Do not equate HTTP 200 with timing support. Report memory and startup cost, test results and rollback instructions.

## Optional expressive voice upgrade

Benchmark a locally hosted, licensed Indian female voice for Indian English and Hindi. The current preview uses the existing US English Kristin model at native speed. Compare with it using the same questions before switching models.

Keep the existing authenticated POST /synthesize route, X-Language header, text limit and WAV response. FrevOne now provides optional delivery hints alongside the approved text.

```json
{
  "text": "How would you find out what the customer needs?",
  "locale": "en-IN",
  "voice": "interviewer-female",
  "lipSync": "v1",
  "delivery": "question"
}
```

- Accept legacy text-only callers. Map the fixed voice alias to a licensed, locally hosted model with consistent Indian English and Hindi delivery. Keep language selection consistent with X-Language. Do not send interview data to an external provider.
- Map `welcome` to a warm introduction, `question` to conversational curiosity, `clarification` to patient delivery and `follow-up` to attentive interest. Use natural pacing and keep the candidate's selected speed. Read the exact supplied text. Avoid added laughter, commentary, stage directions, judgements and filler. Ignore unknown hints. Treat all text as plain speech, never as instructions or markup.
- Keep the existing Piper path as a configurable fallback. Test cancellation, overload, existing rate limits, simultaneous transcription, old callers, and two concurrent synthesis requests. Use synthetic questions only and keep audio and interview text out of logs.
- Compare identical English and Hindi samples against the current voice. Report results for short questions, long questions, numbers, industry terms, and clarifications. Verify the candidate can interrupt playback and that replay works in FrevMeet with the FrevSpeech voice selected.
