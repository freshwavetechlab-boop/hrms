# Talent Acquisition Q mode wiring

Use this reference when implementing or reviewing Bulk Hiring Needs and Bulk Publish in Q mode. Q and Classic use the same recruitment records and master data.

## City and Work Location

- Resolve the Excel `City` value against active, permitted Work Location Master records for the selected client. Match the work location name first, then the city if it identifies exactly one location.
- Save the matched work location ID and canonical name on the hiring request. Carry that same location into the open position and job posting. If several locations share the same city, ask for the exact work location in preview.
- Reuse the existing work-location service for permitted new master entries. Check for an existing match before creating an entry.

## Team and Department

- Resolve `Team / Department` against the existing Department Master available to the selected client. Ignore case and surrounding spaces when matching. For example, `it` should use the existing `IT` master value.
- Save the master's canonical value on the hiring request and carry it into the job. Use the existing Department Master service for permitted new values so they are available for future selections.

The current single Q form loads both masters. Its save flow already resolves work locations, while department input is saved as text. Bulk preview and save must resolve the department master value before persisting it.

[Q role form](payroll-ui/src/components/recruitment-q/RecruitmentQRoleEditor.tsx) · [Q save and location lookup](Payroll.API/Repositories/RecruitmentQuickRepository.cs) · [Department Master API](Payroll.API/Program.cs)

## Bulk Candidate email

- Use the required `Email` column as the candidate's primary contact for profile matching, offers and joining communications. For a new employee created from that candidate, the existing import uses the candidate email.
- The Bulk Candidate template has a single candidate email field. The former `Work Email` column has no role in this import and cannot override the candidate email.
