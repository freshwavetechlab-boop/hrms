# FrevoPilot hiring prompts on EESL Server100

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
