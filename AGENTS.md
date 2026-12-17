# Frevo HRMS project guidance

## Verify offer letters end to end

For offer-letter investigations and changes, use `frevo-offer-letter-wiring` when available at `C:/Users/APPC0024/.codex/skills/frevo-offer-letter-wiring/SKILL.md`. Trace the selected template and generated PDF through the actual mail attachment, HRMS sent copy, candidate joining link and logged-in employee ESS documents. Check pipeline and employee-list sources separately. Report any unverified step and preserve existing deliveries during diagnosis.

## Verify payroll calculation across entry points

For changes to payroll calculations or their inputs, apply the owner's `frevo-payroll-wiring` skill when available at `C:/Users/APPC0024/.codex/skills/frevo-payroll-wiring/SKILL.md`. Trace regular payroll, Apply Revision, Attendance Net Pay Preview, Employee Master Basic Pay, and both payslip simulations to the shared calculation and verify the affected entry points.

## Learn from Excel import incidents

For payroll Excel import, suggested-mapping, formula/source, duplicate-row, reconciliation or payslip-display incidents, apply the owner's `frevo-excel-import-learning` skill when available. Its local entrypoint is `C:/Users/APPC0024/.codex/skills/frevo-excel-import-learning/SKILL.md`.

Do not finish a confirmed import fix without retaining its reusable, anonymized pattern in `Payroll.API/FrevoPilot/docs/excel-payroll-mapping.md` where relevant to mapping, plus regression coverage for the actual failing layer. Verify retrieval of new mapping cases and keep the knowledge version consistent. The maintained workflow is in `docs/excel-payslips.md` under **Learning from import incidents**. Preserve original salary amounts/formulas and existing functionality; never promote an unverified AI suggestion or a one-off row approval into a global rule.

## Learn from resume parsing incidents

For confirmed resume parser/AI-review incidents, apply `frevo-resume-learning` when available at `C:/Users/APPC0024/.codex/skills/frevo-resume-learning/SKILL.md`. Keep a source-verified, anonymized regression and submit the checked professional pattern through the existing dedicated LLM learning gateway. Preserve shared behavior across published, bulk, pipeline and replacement entrypoints. Raw AI output is never a verified training label; distinguish accepted examples from actual evaluated/activated weight adapters.
