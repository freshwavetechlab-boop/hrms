# FrevoPilot hiring prompts on EESL Server100

## FrevOne pilot

The API can request a shorter response for a structured role with explicit duties, a supported skill-only requirement, or separately labelled ATS criteria. This is off by default. It uses the existing local integration, authentication, quotas and single generation slot. The browser cannot opt a client in.

For a staging trial after approval, verify the intended Test client ID in that environment. If it is 51, set `FrevoPilot__CompactHiringClients__51=true` in the **API runtime** and redeploy the API. Remove that variable or set it to `false` and restart the API to restore the original prompts for that client. No schema, frontend or Server100 change is required for this pilot.

1. Confirm a client outside the pilot still gets the original prompts. For the Test client, exercise both Windows and Q with typed and dictated briefs. Save drafts only. Check the title, department, work location, headcount, years, pay units, duties, mandatory and preferred skills, and both cutoffs. Check manual entry, template reuse and one-click creation separately.
2. Compare unseen Hindi and English briefs with an HR reviewer. Check that a title alone, unfamiliar language, extra workplace conditions, contradictory criteria and combined job/ATS instructions use the full prompt. An invalid compact response must leave the card unchanged and must not launch a second generation.
3. Measure the public path with the mobile and desktop UI. Report warm JD and ATS times separately, including p50, p95, errors and busy responses. Measure cold startup and speech overlap separately. Check cancellation and that an extra request respects the existing busy response. Keep the pilot off for other clients until quality and latency have been verified.

The isolated Server100 results (mixed median 4.24 s and p95 10.57 s) are a reference for the specific benchmark set. They exclude live network and application overhead and do not establish a production response time.

## Original Server100 measurement request

Measure and tune the existing local FrevoPilot inference service for short job, hiring request and ATS instructions. Aim for an end-to-end median of 10 seconds and a 95th percentile of 15 seconds or less on a warm, available server. Report actual numbers and any capacity limits. FrevOne still uses the configured local model for every brief.

## Scope

- Benchmark first. Use the existing service account and protected credentials. Keep the current public HTTPS endpoint, authentication, JSON response format, quotas, client isolation and ports.
- Use synthetic prompts only. Never store prompts, generated data, audio, credentials or authorization headers in logs. Record request IDs, stage timings, token counts, queue depth, rejection codes, CPU and RAM.
- Respect active users. Do not restart production during calls or inference. Leave FrevSpeech, DevSetu, FrevMeet, FrevDesk, IIS and other services untouched. Test any configuration changes in isolation and ask before production deployment.

## Test and tuning plan

1. Match the FrevOne request contract in `Payroll.API/Services/LocalLlmProtocol.cs` and the short, normal and ATS system instructions in `Payroll.API/Repositories/RecruitmentQuickRepository.Guide.cs`. The current request uses non-streaming JSON, temperature zero and a 256-token upper limit.
2. Test a cold request and at least 20 warm requests across different synthetic roles. Include Hindi and English. Respect the existing rate limit. Measure queue wait, gateway overhead, prompt evaluation, time to first token and tokens per second separately. Report p50 and p95 for each scenario.
3. Compare a resident warm model, safe thread counts, CPU batching, shared system-prefix caching and disabling hidden reasoning if supported by this runtime. Keep the current model and adapter. Validate the JSON fields and useful role-specific duties for every run. Do not truncate output, silently switch providers, or substitute cached answers.
4. Test concurrent speech traffic and one extra LLM request in isolation. Check whether an abandoned HTTP request keeps the CPU slot busy. Confirm bounded queueing, explicit busy responses with Retry-After, cancellation cleanup and recovery. Do not increase concurrency without measurements.
5. Return the smallest recommended configuration change, evidence, resource deltas, rollback and any FrevOne contract changes needed. If the target is unrealistic on this CPU, state the measured bottleneck and realistic target.

## Synthetic inputs

- Test QA Analyst, QA department, Noida. 1 opening, 2–4 years, INR 500000 to 700000 per year. Test web forms, document defects and verify fixes.
- MBA Sales Executive, Noida, 2 openings, 3 years experience. Visit retailers and develop new accounts.
- पुणे में दो सपोर्ट इंजीनियर चाहिए। 2 से 4 साल का अनुभव, बजट 5 से 7 लाख सालाना। SQL ज़रूरी है।
- For this role shortlist at 78%, reject at 32%, require SQL and prefer Excel.
