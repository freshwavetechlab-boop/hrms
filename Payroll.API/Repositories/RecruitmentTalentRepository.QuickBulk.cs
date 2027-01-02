using System.Globalization;
using System.Net.Mail;
using System.Security.Cryptography;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentTalentRepository
{
    private const string BulkCandidateSource = "Q bulk candidate";
    private const string BulkDetailsReason = "Q bulk candidate details";
    private const string BulkProfileJoin = @" LEFT JOIN recruitment_application_stage_history bulkDetails ON bulkDetails.Id=CASE
WHEN a.SourceType='Q bulk candidate' OR a.SourceReferenceId IS NULL THEN a.SourceReferenceId
ELSE (SELECT MAX(history.Id) FROM recruitment_application_stage_history history
      WHERE history.ApplicationId=a.Id AND history.Reason='Q bulk candidate details') END
AND bulkDetails.ApplicationId=a.Id AND bulkDetails.Reason='Q bulk candidate details' ";
    private const string BulkScoreSql = "CAST(JSON_UNQUOTE(JSON_EXTRACT(bulkDetails.MetadataJson,'$.AtsScore')) AS DECIMAL(5,2))";
    private const string BulkInterviewSkippedSql = @"EXISTS(SELECT 1 FROM recruitment_pipeline_transition_requests skipRequest
WHERE skipRequest.ApplicationId=a.Id AND skipRequest.Status='Applied' AND skipRequest.Reason='Q bulk import: interview skipped.')";
    private static readonly string[] BulkEmployeeKeys =
        ["grade", "employmentType", "skillCategory", "reportingManagerEmail", "gender", "address", "district", "state"];
    private static readonly Dictionary<string, string> IrctcOfferWorkbookFields = new()
    {
        [IrctcQuickOfferContract.Designation] = "Offer Designation",
        [IrctcQuickOfferContract.WorkState] = "Offer Work State",
        [IrctcQuickOfferContract.RegionalOffice] = "IRCTC Regional Office",
    };

    private sealed record BulkJob(RecruitmentJobPosting Posting, RecruitmentPipelineVersion Pipeline, RecruitmentPipelineStage Initial)
    {
        public List<RecruitmentPipelineStage> Stages => Pipeline.Stages.Where(stage => stage.IsActive && stage.CardScope == "Application"
            && stage.StageType is not ("Joining" or "Completed") && stage.StageCode is not ("HIRED" or "INTERNAL_JOINING")).ToList();
    }

    private sealed record BulkCandidateRole(int RowNumber, BulkJob? Job, RecruitmentPipelineStage? Target,
        SaveRecruitmentCandidate Candidate, string ResumeName, decimal? AtsScore, decimal? OfferedCtc, DateOnly? Joining,
        Dictionary<string, string> EmployeeDetails, BulkApplicationRow? Existing, bool SaveOfferDraft);

    private sealed class BulkOfferBudget
    {
        public long PositionId { get; set; }
        public decimal SalaryMax { get; set; }
        public bool BudgetAvailable { get; set; }
        public decimal BudgetAmount { get; set; }
        public int ApprovedPositions { get; set; }
        public bool IsQuick { get; set; }
    }

    internal async Task<List<RecruitmentQuickCandidateJob>> BulkCandidateJobsAsync(int clientId, long[] postingIds, AuthUser user, RecruitmentPipelineRepository pipelines)
    {
        RequireBulkCandidateAccess(user, clientId);
        var jobs = await LoadBulkCandidateJobsAsync(clientId, postingIds, user, pipelines);
        return jobs.Select(job => new RecruitmentQuickCandidateJob(job.Posting.Id, job.Posting.PositionCode, job.Posting.PublicTitle,
            job.Posting.JobLocation, BulkTemplateStages(job))).ToList();
    }

    private static async Task<List<BulkJob>> LoadBulkCandidateJobsAsync(int clientId, IEnumerable<long> postingIds, AuthUser user, RecruitmentPipelineRepository pipelines)
    {
        var requested = postingIds.Distinct().ToArray();
        var jobs = new List<BulkJob>();
        if (requested.Length == 0) return jobs;
        var versions = new Dictionary<long, RecruitmentPipelineVersion?>();
        foreach (var posting in (await pipelines.GetJobPostingsAsync(clientId, user, requested))
            .Where(job => job.ClientId == clientId && job.Status is ("Published" or "Closed")))
        {
            var pipeline = await pipelines.ReadBulkCandidatePipelineAsync(posting, user, versions);
            var initial = pipeline?.Stages.Where(stage => stage.IsActive && stage.CardScope == "Application")
                .OrderByDescending(stage => stage.IsInitial).ThenBy(stage => stage.DisplayOrder).ThenBy(stage => stage.Id).FirstOrDefault();
            if (pipeline is not null && initial is not null) jobs.Add(new(posting, pipeline, initial));
        }
        return jobs;
    }

    private static void RequireBulkCandidateAccess(AuthUser user, int clientId)
    {
        if (clientId <= 0 || !user.IsActive || user.MustChangePassword || !CanAccessClient(user, clientId) || !SelectedClientAccess.Allows(user, clientId)
            || !RecruitmentPermissions.Has(user, "recruitment.manage")) throw new UnauthorizedAccessException();
    }

    internal static bool IsBulkCandidateUpdate(RecruitmentQuickCandidateBatch request) =>
        request.UpdateExisting || request.Rows.Any(row => !string.IsNullOrWhiteSpace(row.Cells.GetValueOrDefault("applicationCode")));

    private static readonly string[] BulkProfileKeys =
        ["firstName", "lastName", "email", "phone", "title", "company", "location", "years", "months", "notice", "currentCtc", "expectedCtc"];

    internal static bool SameBulkProfile(RecruitmentQuickBulkRow first, RecruitmentQuickBulkRow second) =>
        BulkProfileKeys.All(key => (first.Cells.GetValueOrDefault(key)?.Trim() ?? "") == (second.Cells.GetValueOrDefault(key)?.Trim() ?? ""));

    internal async Task<RecruitmentQuickCandidateResult> BulkCandidatesAsync(int clientId, RecruitmentQuickCandidateBatch request,
        AuthUser user, bool confirm, IFormFileCollection? resumeFiles, RecruitmentPipelineRepository pipelines,
        RecruitmentPipelineActionService actions, RecruitmentCandidateActionRepository candidateActions, RecruitmentCaseRepository hiringCases,
        RecruitmentQuickRepository quick, string ipAddress, string userAgent, CancellationToken cancellationToken)
    {
        RequireBulkCandidateAccess(user, clientId);
        if (request.PostingIds is null || request.Rows is not { Count: > 0 } || request.ResumeNames is null)
            throw new InvalidOperationException("Upload a candidate workbook with at least one row.");
        if (request.Rows.Any(row => row is null || row.RowNumber < 2 || row.Cells is null)
            || request.Rows.Select(row => row.RowNumber).Distinct().Count() != request.Rows.Count)
            throw new InvalidOperationException("Download a fresh template and copy your rows into it.");

        var updateExisting = IsBulkCandidateUpdate(request);
        var autoJob = !updateExisting && request.PostingIds.Count == 0;
        if (autoJob && (request.Intake is null || request.Intake.RequestKey == Guid.Empty))
            throw new InvalidOperationException("Download a fresh template for new candidates.");
        // Existing records belong to their original application and pipeline, even without a public job.
        List<BulkJob> jobs = updateExisting ? [] : autoJob ? [await BulkCandidateIntakeJobAsync(clientId)]
            : await LoadBulkCandidateJobsAsync(clientId, request.PostingIds, user, pipelines);
        var postingFilter = updateExisting && request.PostingIds.Count > 0
            ? await SelectedBulkPostingsAsync(clientId, request.PostingIds.Distinct().ToArray(), user, pipelines) : null;
        var jobsByCode = jobs.ToLookup(job => job.Posting.PositionCode, StringComparer.OrdinalIgnoreCase);
        var emailKeys = request.Rows.Select(row => NormalizeEmail(row.Cells.GetValueOrDefault("email") ?? ""))
            .Where(email => email.Length is > 0 and <= 190).Distinct().ToArray();
        await using var previewDb = Db();
        await previewDb.OpenAsync(cancellationToken);
        var irctcContract = await IrctcQuickOfferContract.FindReplacementAsync(previewDb, clientId) is not null;
        var profiles = (await previewDb.QueryAsync<RecruitmentCandidate>(@"SELECT Id,ClientId,FirstName,LastName,NormalizedEmail Email
FROM recruitment_candidates WHERE NormalizedEmail IN @Emails AND ProfileStatus<>'Archived'", new { Emails = emailKeys }))
            .ToLookup(profile => profile.Email, StringComparer.OrdinalIgnoreCase);
        var codes = request.Rows.Select(row => row.Cells.GetValueOrDefault("applicationCode")?.Trim() ?? "")
            .Where(code => code.Length is > 0 and <= 80).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
        var savedApplications = (await ReadBulkApplicationsAsync(previewDb, clientId, postingFilter, user, codes, cancellationToken))
            .ToDictionary(row => row.ApplicationCode, StringComparer.OrdinalIgnoreCase);
        var phones = request.Rows.Select(row => NormalizePhone(row.Cells.GetValueOrDefault("phone") ?? ""))
            .Where(phone => phone.Length is >= 7 and <= 15).Distinct().ToArray();
        var profilesByPhone = (await previewDb.QueryAsync<(long Id, string Phone)>(@"SELECT Id,NormalizedPhone FROM recruitment_candidates
WHERE NormalizedPhone IN @Phones AND ProfileStatus<>'Archived'", new { Phones = phones })).ToLookup(row => row.Phone, StringComparer.Ordinal);
        var budgets = (await previewDb.QueryAsync<BulkOfferBudget>(@"
SELECT p.Id PositionId,p.SalaryMax,p.BudgetAvailable,p.BudgetAmount,p.ApprovedPositions,
       r.SourceType='Quick Recruitment' IsQuick
FROM recruitment_open_positions p JOIN recruitment_requisitions r ON r.Id=p.RequisitionId
WHERE p.ClientId=@ClientId AND p.Id IN @Positions", new { ClientId = clientId, Positions = jobs.Select(job => job.Posting.PositionId)
    .Concat(savedApplications.Values.Select(row => row.PositionId)).Distinct().ToArray() }))
            .ToDictionary(row => row.PositionId);
        await previewDb.CloseAsync();
        var availableFiles = (confirm ? resumeFiles?.Select(file => file.FileName) ?? [] : request.ResumeNames)
            .ToLookup(name => Path.GetFileName(name), StringComparer.OrdinalIgnoreCase);
        var issues = new List<RecruitmentQuickBulkIssue>();
        var roles = new List<BulkCandidateRole>();
        var seen = new Dictionary<(long PositionId, string Email), int>();
        var seenCodes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var profilesInWorkbook = new Dictionary<long, RecruitmentQuickBulkRow>();
        var versions = new Dictionary<long, RecruitmentPipelineVersion?>();
        foreach (var row in request.Rows)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var before = issues.Count;
            string Cell(string key) => row.Cells.GetValueOrDefault(key)?.Trim() ?? "";
            void Issue(string column, string message) => issues.Add(new(row.RowNumber, column, message));
            string Text(string key, string column, int max, bool required = false)
            {
                var value = Cell(key);
                if (required && value.Length == 0) Issue(column, "Enter a value.");
                else if (value.Length > max) Issue(column, $"Use at most {max} characters.");
                return value;
            }
            decimal? Number(string key, string column, decimal max, bool integer = false)
            {
                var value = Cell(key);
                if (value.Length == 0) return null;
                if (decimal.TryParse(value, NumberStyles.Number, CultureInfo.InvariantCulture, out var parsed)
                    && parsed >= 0 && parsed <= max && (!integer || parsed == decimal.Truncate(parsed))) return parsed;
                Issue(column, $"Enter a {(integer ? "whole " : "")}number between 0 and {max}.");
                return null;
            }
            string Email(string key, string column, bool required, string? current = null)
            {
                var value = Text(key, column, 190, required);
                if (value.Length > 0 && value != current && (!MailAddress.TryCreate(value, out var parsed) || parsed.Address != value))
                    Issue(column, "Enter a valid email address.");
                return value;
            }

            var jobCode = autoJob && Cell("job").Length == 0 ? jobs[0].Posting.PositionCode : Cell("job");
            var code = Cell("applicationCode");
            var existing = savedApplications.GetValueOrDefault(code);
            var matches = jobsByCode[jobCode].Take(2).ToArray();
            var job = matches.Length == 1 ? matches[0] : null;
            if (updateExisting)
            {
                if (existing is null)
                {
                    Issue("Application Code", "Keep the original Application Code and choose the matching jobs, or clear the job filter.");
                    continue;
                }
                if (!existing.PositionCode.Equals(jobCode, StringComparison.OrdinalIgnoreCase))
                    Issue("Job Code", "Keep the original job for this application.");
                if (!seenCodes.Add(code))
                    Issue("Application Code", "Keep just one row for this application.");
                if (!profilesInWorkbook.TryAdd(existing.Id, row) && !SameBulkProfile(profilesInWorkbook[existing.Id], row))
                    Issue("Application Code", $"This person also appears on row {profilesInWorkbook[existing.Id].RowNumber}. Keep their profile details the same across jobs, or upload only the row to change.");
            }
            else if (job is null)
            {
                Issue("Job Code", "Choose a job code from the selected jobs with an active application pipeline.");
                continue;
            }
            var email = Email("email", "Email", required: existing is null || existing.Email.Length > 0, current: existing?.Email);
            if (job is not null && email.Length > 0 && !seen.TryAdd((job.Posting.PositionId, NormalizeEmail(email)), row.RowNumber))
                Issue("Job Code", $"This candidate and job are also listed on row {seen[(job.Posting.PositionId, NormalizeEmail(email))]}.");
            var firstName = Text("firstName", "First Name", 120, required: true);
            var lastName = Text("lastName", "Last Name", 120);
            var existingProfiles = profiles[NormalizeEmail(email)].Take(2).ToArray();
            if (existing is not null ? NormalizeEmail(existing.Email) != NormalizeEmail(email) && existingProfiles.Any(profile => profile.Id != existing.Id)
                : existingProfiles.Length > 1 || existingProfiles.Any(profile => profile.ClientId != clientId))
                Issue("Email", "Another candidate already uses this email. Check the email in Excel.");
            else if (existing is null && existingProfiles.Length == 1 && firstName.Length > 0 && !BulkCandidateNameMatches(existingProfiles[0], firstName, lastName))
                Issue("First Name", "This email is saved under a different name. Check the name and email.");
            var phone = Text("phone", "Mobile", 50, required: existing is null || existing.Phone.Length > 0);
            if (phone.Length > 0 && phone != existing?.Phone && NormalizePhone(phone).Length is < 7 or > 15)
                Issue("Mobile", "Enter a valid mobile number.");
            if (existing is not null && NormalizePhone(existing.Phone) != NormalizePhone(phone)
                && profilesByPhone[NormalizePhone(phone)].Any(profile => profile.Id != existing.Id))
                Issue("Mobile", "Another candidate already uses this mobile number.");
            var currentCompany = Text("company", "Current Company", 180);
            var currentTitle = Text("title", "Current Job Title", 180);
            var location = Text("location", "Current Location", 180);
            var years = Number("years", "Experience Years", 60, integer: true) ?? 0;
            var months = Number("months", "Experience Months", 11, integer: true) ?? 0;
            if (years * 12 + months > 720) Issue("Experience Months", "Total experience cannot exceed 60 years.");
            var currentCtc = Number("currentCtc", "Current CTC (LPA)", 1000000);
            var expectedCtc = Number("expectedCtc", "Expected CTC (LPA)", 1000000);
            var notice = Number("notice", "Notice Period (Days)", 3650, integer: true);
            var ats = Number("ats", "ATS Score (0–100)", 100);
            var resume = Cell("resume");
            if (resume.Length > 0 && (Path.GetFileName(resume) != resume || availableFiles[resume].Count() != 1))
                Issue("Resume File Name", "Select one resume with this exact filename.");

            var status = Cell("status");
            var pipeline = job?.Pipeline;
            if (existing?.PipelineVersionId is long versionId)
            {
                if (!versions.TryGetValue(versionId, out var version))
                    versions[versionId] = version = await pipelines.GetPipelineVersionAsync(versionId, user);
                pipeline = version;
            }
            var selectedStage = pipeline?.Stages.FirstOrDefault(item => item.IsActive && item.CardScope == "Application" &&
                (item.StageName.Equals(status, StringComparison.OrdinalIgnoreCase) || item.StageCode.Equals(status, StringComparison.OrdinalIgnoreCase)));
            var sameStage = existing is not null && (status.Equals(existing.StageName, StringComparison.OrdinalIgnoreCase) || selectedStage is not null && selectedStage.Id == existing.StageId);
            var stage = sameStage ? null : selectedStage;
            if (status.Length > 0 && !sameStage && (pipeline is null || stage is null
                || stage.StageType is "Joining" or "Completed"
                || RecruitmentPipelineRepository.BulkCandidatePath(pipeline, existing?.StageId ?? job?.Initial.Id ?? 0, stage.Id) is null))
                Issue("Status", "Use a job status the candidate can move to. If an interview is required, complete it before moving to Offer.");
            var ctc = Number("annualCtc", "Approved Annual CTC (INR/year)", 9999999999999999.99m);
            var joiningInput = Cell("joining");
            var joining = RecruitmentQuickRepository.ReadBulkDate(joiningInput);
            if (joiningInput.Length > 0 && joining is null) Issue("Joining Date (DD-MM-YYYY)", "Enter a valid joining date.");
            var existingJoining = existing?.ProposedJoiningDate is DateTime date ? DateOnly.FromDateTime(date) : (DateOnly?)null;
            var termsChanged = existing?.OfferedCtc != ctc || existingJoining != joining;
            var atOffer = selectedStage?.StageType == "Offer" || sameStage && pipeline?.Stages.Any(item => item.Id == existing?.StageId && item.StageType == "Offer") == true;
            var saveOffer = stage?.StageType == "Offer" || (atOffer || existing?.OfferStatus is not null) && termsChanged;
            if (existing is not null && termsChanged && !saveOffer)
                Issue("Approved Annual CTC (INR/year)", "Move this application to Offer before editing offer terms.");
            if (saveOffer)
            {
                if (!RecruitmentPermissions.Has(user, "recruitment.offer.manage")) Issue("Status", "Ask a user who can create offers to import this row.");
                if (termsChanged && existing?.OfferStatus is not (null or "Draft"))
                    Issue("Approved Annual CTC (INR/year)", "This offer has already been sent or is under review. Open it from Offers to change its terms.");
                if (ctc is null or <= 0) Issue("Approved Annual CTC (INR/year)", "Enter a positive approved annual CTC for Offer.");
                if (joiningInput.Length == 0)
                    Issue("Joining Date (DD-MM-YYYY)", "Enter a joining date for Offer.");
                if (selectedStage?.OfferConfiguration is { } offerPolicy
                    && budgets.TryGetValue(existing?.PositionId ?? job!.Posting.PositionId, out var budget))
                {
                    var limit = EffectiveOfferBudgetCeiling(NormalizeOfferBudgetBasis(offerPolicy.BudgetBasis),
                        budget.BudgetAvailable, budget.BudgetAmount, budget.ApprovedPositions, budget.SalaryMax);
                    if (limit <= 0) Issue("Approved Annual CTC (INR/year)", "Set the salary budget on this job before making an offer.");
                    else if (budget.IsQuick && ctc > limit)
                        Issue("Approved Annual CTC (INR/year)", $"Enter an annual CTC of ₹{limit.ToString("N2", CultureInfo.GetCultureInfo("en-IN"))} or less.");
                }
            }
            Email("reportingManagerEmail", "Reporting Manager Email", required: false);
            var employeeDetails = BulkEmployeeKeys.ToDictionary(key => key, Cell);
            if (irctcContract)
                foreach (var (key, label) in IrctcOfferWorkbookFields)
                {
                    var value = Text(key, label, 180, required: autoJob && saveOffer);
                    if (value.Length > 0) employeeDetails[key] = value;
                }
            foreach (var (key, value) in employeeDetails)
                if (value.Length > (key.Contains("address", StringComparison.OrdinalIgnoreCase) ? 1000 : 190))
                    Issue(key, "This value is too long.");

            if (issues.Count != before) continue;
            var profileEdit = new SaveRecruitmentCandidate
            {
                ClientId = clientId, Email = email, FirstName = firstName, LastName = lastName, Phone = phone,
                CurrentTitle = currentTitle, CurrentCompany = currentCompany, CurrentLocation = location,
                TotalExperienceMonths = (int)(years * 12 + months), NoticePeriodDays = (int?)notice,
                CurrentCtc = currentCtc * 100_000, ExpectedCtc = expectedCtc * 100_000, SourceType = BulkCandidateSource
            };
            if (existing is { ClientId: 0 } && (resume.Length > 0 || !UnchangedCandidateProfile(existing, profileEdit)))
            {
                Issue("Application Code", "Edit this shared profile and resume in the Talent Pool. You can update its application and offer here.");
                continue;
            }
            roles.Add(new(row.RowNumber, job, stage, profileEdit, resume, existing is not null && ats == existing.DisplayedScore ? existing.ImportedScore : ats,
                ctc, joining, employeeDetails, existing, saveOffer));
        }
        if (!confirm || issues.Count > 0) return new(0, 0, issues);

        BulkJob? seeded = null;
        if (autoJob)
        {
            var intake = request.Intake!;
            var posting = await quick.EnsureCandidateIntakeAsync(clientId, intake with
            {
                Openings = Math.Max(intake.Openings, roles.Count),
                AnnualCtc = Math.Max(intake.AnnualCtc, roles.Max(row => row.OfferedCtc ?? 0))
            }, user);
            await using var db = Db();
            await db.OpenAsync(cancellationToken);
            var graphs = await RecruitmentPipelineRepository.ReadBulkCandidateTemplateGraphsAsync(db, clientId, [posting.Id], cancellationToken);
            var graph = graphs.GetValueOrDefault(posting.Id) ?? throw new InvalidOperationException("The internal job has no active candidate pipeline.");
            seeded = new(posting, graph, graph.Stages.OrderByDescending(stage => stage.IsInitial).First());
        }
        int imported = 0, offers = 0;
        var positions = new HashSet<long>();
        foreach (var pending in roles)
        {
            cancellationToken.ThrowIfCancellationRequested();
            try
            {
                var row = pending;
                if (seeded is not null)
                {
                    var target = pending.Target is null ? null : seeded.Stages.FirstOrDefault(stage => stage.StageCode == pending.Target.StageCode)
                        ?? throw new InvalidOperationException("This status is unavailable on the internal job.");
                    row = pending with { Job = seeded, Target = target };
                }
                var resume = resumeFiles?.FirstOrDefault(file => string.Equals(Path.GetFileName(file.FileName), row.ResumeName, StringComparison.OrdinalIgnoreCase));
                var application = await SaveBulkApplicationAsync(row, user, pipelines, candidateActions, actions, resume, ipAddress, userAgent, cancellationToken);
                imported++;
                positions.Add(application.PositionId);
                if (row.Target is not null)
                    await MoveBulkApplicationAsync(application.Id, row.Job?.Pipeline, row.Target, user, pipelines, actions, candidateActions, hiringCases);
                if (row.SaveOfferDraft)
                {
                    await SaveBulkOfferDraftAsync(application.Id, row, user);
                    offers++;
                }
            }
            catch (InvalidOperationException error) { issues.Add(new(pending.RowNumber, "Import", error.Message)); }
            catch (UnauthorizedAccessException) { issues.Add(new(pending.RowNumber, "Import", "This application is outside your permitted scope.")); }
        }
        var result = new RecruitmentQuickCandidateResult(imported, offers, issues);
        result.PositionIds.UnionWith(positions);
        return result;
    }

    private async Task<RecruitmentCandidateApplication> SaveBulkApplicationAsync(BulkCandidateRole row, AuthUser user,
        RecruitmentPipelineRepository pipelines, RecruitmentCandidateActionRepository candidateActions, RecruitmentPipelineActionService actions,
        IFormFile? resume, string ipAddress, string userAgent, CancellationToken cancellationToken)
    {
        await using var db = Db();
        await db.OpenAsync(cancellationToken);
        var application = row.Existing is { } saved
            ? await UpdateBulkApplicationProfileAsync(db, row, saved, user)
            : await FindOrCreateBulkApplicationAsync(db, row, user);
        if (resume is not null)
            await AttachBulkCandidateResumeAsync(db, application, resume, row.AtsScore.HasValue, user, ipAddress, userAgent, cancellationToken);

        if (row.Existing is null || row.Target is not null)
        {
            var (pipelineId, pipelineError) = await pipelines.EnsureApplicationPipelineAsync(application.Id, user);
            if (!pipelineId.HasValue) throw new InvalidOperationException(pipelineError);
        }

        // A profile-only edit must not attach empty bulk metadata to a manually created application.
        if (row.Existing is not null && !HasBulkDetailsChanges(row.Existing, row.AtsScore, row.EmployeeDetails)) return application;
        var payload = JsonSerializer.Serialize(new { row.AtsScore, row.EmployeeDetails }, new JsonSerializerOptions { DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull });
        await using (var tx = await db.BeginTransactionAsync(cancellationToken))
        {
            await db.ExecuteScalarAsync<long>("SELECT Id FROM recruitment_candidate_applications WHERE Id=@Id FOR UPDATE", new { application.Id }, tx);
            var updated = await db.ExecuteAsync(@"UPDATE recruitment_application_stage_history
SET MetadataJson=JSON_SET(@Payload,'$.EmployeeDetails',JSON_MERGE_PATCH(
 COALESCE(JSON_EXTRACT(MetadataJson,'$.EmployeeDetails'),JSON_OBJECT()),JSON_EXTRACT(@Payload,'$.EmployeeDetails'))),
 ChangedByUserId=@Actor
WHERE ApplicationId=@Id AND Reason=@Reason", new { application.Id, Payload = payload, Actor = user.Id, Reason = BulkDetailsReason }, tx);
            if (updated == 0 && !await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM recruitment_application_stage_history
WHERE ApplicationId=@Id AND Reason=@Reason)", new { application.Id, Reason = BulkDetailsReason }, tx))
                await db.ExecuteAsync(@"INSERT INTO recruitment_application_stage_history (ApplicationId,FromStage,ToStage,Reason,ChangedByUserId,MetadataJson)
SELECT Id,CurrentStage,CurrentStage,@Reason,@Actor,@Payload FROM recruitment_candidate_applications WHERE Id=@Id",
                    new { application.Id, Payload = payload, Actor = user.Id, Reason = BulkDetailsReason }, tx);
            await db.ExecuteAsync(@"UPDATE recruitment_candidate_applications a
SET a.SourceReferenceId=(SELECT MAX(history.Id) FROM recruitment_application_stage_history history
 WHERE history.ApplicationId=a.Id AND history.Reason=@Reason)
WHERE a.Id=@Id AND (a.SourceType=@Source OR a.SourceReferenceId IS NULL)", new { application.Id, Reason = BulkDetailsReason, Source = BulkCandidateSource }, tx);
            await tx.CommitAsync(cancellationToken);
        }
        if (row.Existing is null)
        {
            var entry = await actions.ExecuteAsync(application.Id, "OnEntry", user);
            if (!entry.Executions.Any(item => item.ActionCode == "GENERATE_ACTION_LINK"))
                await candidateActions.EnsureForCurrentStageAsync(application.Id, user);
        }
        return application;
    }

    private async Task<RecruitmentCandidateApplication> FindOrCreateBulkApplicationAsync(MySqlConnection db, BulkCandidateRole row, AuthUser user)
    {
        var candidateRequest = row.Candidate;
        var matches = (await db.QueryAsync<RecruitmentCandidate>(@"SELECT * FROM recruitment_candidates
WHERE NormalizedEmail=@Email AND ProfileStatus<>'Archived' ORDER BY Id LIMIT 2",
            new { Email = NormalizeEmail(candidateRequest.Email) })).AsList();
        if (matches.Count > 1) throw new InvalidOperationException("Multiple profiles match the candidate email. Review the candidate before importing.");
        var candidate = matches.SingleOrDefault();
        if (candidate is not null && (candidate.ClientId != candidateRequest.ClientId || !await CanAccessCandidateAsync(db, user, candidate)))
            throw new InvalidOperationException("This email belongs to another candidate scope. Use the existing talent profile workflow.");
        if (candidate is not null && !BulkCandidateNameMatches(candidate, candidateRequest.FirstName, candidateRequest.LastName))
            throw new InvalidOperationException("The name does not match the existing profile for this email. Check the name and email in Excel.");
        if (candidate is null)
        {
            var created = await SaveCandidateAsync(candidateRequest, user);
            candidate = created.Row ?? throw new InvalidOperationException(created.Error);
        }
        var posting = row.Job?.Posting ?? throw new InvalidOperationException("Select a job for new candidates.");
        var (application, error) = await CreateApplicationAsync(new SaveCandidateApplication
        {
            CandidateId = candidate.Id, PositionId = posting.PositionId, JobPostingId = posting.Id, SourceType = BulkCandidateSource
        }, user, suppressAutoScoring: row.AtsScore.HasValue);
        if (application is null) throw new InvalidOperationException(error);
        if (application.JobPostingId is > 0 && application.JobPostingId != posting.Id)
            throw new InvalidOperationException("This candidate already has an application against another posting of this position.");

        return application;
    }

    internal static bool UnchangedCandidateProfile(BulkApplicationRow saved, SaveRecruitmentCandidate edit) =>
        saved.FirstName.Trim() == edit.FirstName && saved.LastName.Trim() == edit.LastName && saved.Email.Trim() == edit.Email && saved.Phone.Trim() == edit.Phone
        && saved.CurrentCompany.Trim() == edit.CurrentCompany && saved.CurrentTitle.Trim() == edit.CurrentTitle && saved.CurrentLocation.Trim() == edit.CurrentLocation
        && saved.TotalExperienceMonths == edit.TotalExperienceMonths && saved.NoticePeriodDays == edit.NoticePeriodDays
        && saved.CurrentCtc == edit.CurrentCtc && saved.ExpectedCtc == edit.ExpectedCtc;

    private async Task<RecruitmentCandidateApplication> UpdateBulkApplicationProfileAsync(MySqlConnection db, BulkCandidateRole row,
        BulkApplicationRow saved, AuthUser user)
    {
        var application = await ApplicationByIdAsync(db, saved.ApplicationId, user)
            ?? throw new InvalidOperationException("This application could not be found. Download the latest template.");
        if (application.ClientId != saved.ApplicationClientId || application.ClientId != row.Candidate.ClientId
            || application.PositionId != saved.PositionId || application.CandidateId != saved.Id
            || application.JobPostingId != saved.JobPostingId
            || !await RecruitmentPipelineStageAccess.AllowsApplicationAsync(db, application.Id, user))
            throw new InvalidOperationException("You can only update this candidate on their original job.");

        var edit = row.Candidate;
        if (UnchangedCandidateProfile(saved, edit)) return application;
        if (saved.ClientId != application.ClientId) throw new InvalidOperationException("Edit shared profiles in the Talent Pool.");
        edit.Id = saved.Id;
        edit.SourceType = saved.SourceType;
        edit.SourceReferenceId = saved.SourceReferenceId;
        edit.ProfileStatus = saved.ProfileStatus;
        edit.ConsentStatus = saved.ConsentStatus;
        edit.ConsentCapturedAt = saved.ConsentCapturedAt;
        edit.RetentionUntil = saved.RetentionUntil;
        edit.HighestQualification = saved.HighestQualification;
        edit.PreferredLocationsJson = saved.PreferredLocationsJson;
        edit.AllowIncompleteIdentity = string.IsNullOrWhiteSpace(saved.Email) && string.IsNullOrWhiteSpace(saved.Phone);
        var (updated, error) = await SaveCandidateAsync(edit, user);
        if (updated is null) throw new InvalidOperationException(error);
        return application;
    }

    private static bool BulkCandidateNameMatches(RecruitmentCandidate candidate, string firstName, string lastName)
    {
        static string Name(string first, string last) => string.Join(' ', $"{first} {last}".Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        return Name(candidate.FirstName, candidate.LastName).Equals(Name(firstName, lastName), StringComparison.OrdinalIgnoreCase)
            || string.IsNullOrWhiteSpace(lastName) && candidate.FirstName.Trim().Equals(firstName.Trim(), StringComparison.OrdinalIgnoreCase);
    }

    private async Task AttachBulkCandidateResumeAsync(MySqlConnection db, RecruitmentCandidateApplication application, IFormFile resume,
        bool hasImportedScore, AuthUser user, string ipAddress, string userAgent, CancellationToken cancellationToken)
    {
        using var source = resume.OpenReadStream();
        var hash = Convert.ToHexString(await SHA256.HashDataAsync(source, cancellationToken));
        var existing = await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS(SELECT 1 FROM recruitment_candidate_applications a
JOIN recruitment_candidate_resumes r ON r.Id=a.ResumeId
JOIN entity_attachments file ON file.public_id=CAST(r.AttachmentPublicId AS CHAR(36)) AND file.is_deleted=FALSE
WHERE a.Id=@Id AND UPPER(file.sha256_hash)=@Hash)", new { application.Id, Hash = hash });
        if (existing) return;
        var configurationId = await db.ExecuteScalarAsync<long?>(@"SELECT field.id FROM attachment_field_configurations field
JOIN attachment_attributes attribute ON attribute.id=field.attachment_attribute_id
WHERE field.is_active=TRUE AND attribute.is_active=TRUE AND attribute.attribute_code='RESUME'
AND field.module_code='RECRUITMENT' AND field.form_code='CANDIDATE_APPLICATION' AND field.client_id IN (0,@ClientId)
ORDER BY (field.client_id=@ClientId) DESC,field.id DESC LIMIT 1", new { application.ClientId });
        if (configurationId is null) throw new InvalidOperationException("No active global Resume attachment field is configured.");
        var result = await UploadResumeAsync(application.CandidateId, new CandidateResumeUploadRequest
        {
            FieldConfigurationId = configurationId.Value, ApplicationId = application.Id, File = resume
        }, user, ipAddress, userAgent, cancellationToken, suppressAutoScoring: hasImportedScore);
        if (result.Resume is null) throw new InvalidOperationException(result.Error);
    }

    private static async Task MoveBulkApplicationAsync(long id, RecruitmentPipelineVersion? selectedPipeline, RecruitmentPipelineStage target, AuthUser user,
        RecruitmentPipelineRepository pipelines, RecruitmentPipelineActionService actions, RecruitmentCandidateActionRepository candidateActions,
        RecruitmentCaseRepository hiringCases)
    {
        var current = await pipelines.ReadCurrentBulkStageAsync(id, user);
        var version = selectedPipeline?.Id == current.VersionId ? selectedPipeline : await pipelines.GetPipelineVersionAsync(current.VersionId, user);
        var actualTarget = version?.Stages.FirstOrDefault(stage => stage.CardScope == "Application" && stage.IsActive && stage.StageCode == target.StageCode);
        if (version is null || actualTarget is null) throw new InvalidOperationException("The requested stage is unavailable on the application's assigned pipeline.");
        var path = RecruitmentPipelineRepository.BulkCandidatePath(version, current.StageId, actualTarget.Id)
            ?? throw new InvalidOperationException("The candidate's current step cannot move to the chosen status. Check the pipeline.");
        foreach (var transition in path)
        {
            var available = await pipelines.GetAvailableTransitionsAsync(id, user);
            if (!available.Any(item => item.Id == transition.Id)) throw new InvalidOperationException("This move is unavailable. Open the candidate to check the next step.");
            var entry = await actions.ExecuteAsync(id, "OnEntry", user);
            if (entry.HasBlockingFailure && !actualTarget.StageType.Equals("Rejected", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Complete the required stage actions before moving this candidate.");
            var reason = transition.OutcomeCode == "SKIP_INTERVIEW" || actualTarget.StageType == "Offer"
                && version.Stages.Any(stage => stage.Id == transition.ToStageId && stage.StageType == "Offer") && version.Stages.Any(stage => stage.StageType == "Interview")
                && !version.Stages.Any(stage => stage.Id == transition.FromStageId && stage.StageType == "Interview")
                ? "Q bulk import: interview skipped." : "Status selected in the Q bulk candidate workbook.";
            var (result, error) = await pipelines.RequestTransitionAsync(id, new RecruitmentPipelineTransitionRequest
            {
                TransitionId = transition.Id, Reason = reason
            }, user);
            if (result?.Status != "Applied") throw new InvalidOperationException(result?.Message is { Length: > 0 } pending ? pending
                : error.Length > 0 ? error : "The transition requires approval. Review My Tasks.");
            await actions.ExecuteAsync(id, "OnExit", user);
            var nextEntry = await actions.ExecuteAsync(id, "OnEntry", user);
            if (!nextEntry.Executions.Any(item => item.ActionCode == "GENERATE_ACTION_LINK"))
                await candidateActions.EnsureForCurrentStageAsync(id, user);
            await hiringCases.AdvanceHiringCaseForCandidateMilestoneAsync(id, "ProfilesSelected", user);
        }
    }

    private async Task SaveBulkOfferDraftAsync(long applicationId, BulkCandidateRole row, AuthUser user)
    {
        await using var db = Db();
        var existing = await db.QueryFirstOrDefaultAsync<RecruitmentOffer>(@"SELECT * FROM recruitment_offers
WHERE ApplicationId=@ApplicationId AND Status NOT IN ('Rejected','Withdrawn','Expired') ORDER BY Id DESC LIMIT 1", new { ApplicationId = applicationId });
        if (existing is not null)
        {
            if (existing.OfferedCtc == row.OfferedCtc && DateOnly.FromDateTime(existing.ProposedJoiningDate) == row.Joining) return;
            if (existing.Status != "Draft") throw new InvalidOperationException("The current offer is released or pending approval. Review its terms from Offers.");
        }
        var (offer, error) = await SaveOfferAsync(new SaveRecruitmentOffer
        {
            Id = existing?.Id ?? 0, ApplicationId = applicationId, OfferedCtc = row.OfferedCtc!.Value, RenderOnDemand = true,
            Currency = existing?.Currency ?? "INR", ExpiryDate = existing?.ExpiryDate, Remarks = existing?.Remarks ?? "",
            ExpectedOfferTemplateId = existing?.OfferTemplateId,
            ProposedJoiningDate = row.Joining!.Value.ToDateTime(TimeOnly.MinValue)
        }, user, allowPastJoiningDate: true);
        if (offer is null) throw new InvalidOperationException(error);
    }

    private sealed record QuickAcceptedTerms(long Id, decimal AnnualCtc, DateTime JoiningDate, int WorkLocationId, string EmploymentType);

    private async Task<string> ApplyQuickJoiningDetailsAsync(MySqlConnection db, MySqlTransaction tx,
        RecruitmentCandidateApplication application, Employee employee)
    {
        var accepted = await db.QuerySingleOrDefaultAsync<QuickAcceptedTerms>(@"
SELECT o.Id,o.OfferedCtc AnnualCtc,o.ProposedJoiningDate JoiningDate,COALESCE(p.BranchId,0) WorkLocationId,p.EmploymentType
FROM recruitment_offers o JOIN recruitment_candidate_applications a ON a.Id=o.ApplicationId
JOIN recruitment_open_positions p ON p.Id=a.PositionId
WHERE o.ApplicationId=@Id AND o.Status='Accepted'
 AND (a.SourceType='Q bulk candidate' OR EXISTS(SELECT 1 FROM entity_attachments letter
  WHERE letter.public_id=o.OfferLetterAttachmentPublicId AND letter.storage_key LIKE 'generated-final-offer/v1/%'))
ORDER BY o.Id DESC LIMIT 1 FOR UPDATE", new { application.Id }, tx);
        if (accepted is null) return "";
        if (accepted.AnnualCtc <= 0) return "The accepted offer must have a positive Approved Annual CTC.";
        var reviews = await RecruitmentDocumentCollectionRepository.ReadQuickDocumentReviewsAsync(db, application.ClientId, [application.CandidateId], tx);
        if (!reviews.TryGetValue(application.CandidateId, out var review) || !review.Ready)
            return review?.Status ?? "Awaiting documents";

        var raw = await db.ExecuteScalarAsync<string?>(@"SELECT CAST(MetadataJson AS CHAR) FROM recruitment_application_stage_history
WHERE ApplicationId=@Id AND Reason=@Reason ORDER BY Id DESC LIMIT 1", new { application.Id, Reason = BulkDetailsReason }, tx);
        using var payload = JsonDocument.Parse(string.IsNullOrWhiteSpace(raw) ? "{}" : raw);
        var details = payload.RootElement.TryGetProperty("EmployeeDetails", out var fields) ? fields : default;
        string Value(string key, string fallback = "") => details.ValueKind == JsonValueKind.Object
            && details.TryGetProperty(key, out var field) && field.ValueKind == JsonValueKind.String
            && !string.IsNullOrWhiteSpace(field.GetString()) ? field.GetString()! : fallback;

        employee.AnnualCtc = accepted.AnnualCtc;
        var salaryTemplate = await ReadQuickOfferSalaryAsync(db, accepted.Id, accepted.AnnualCtc, tx);
        if (salaryTemplate is not null) employee.SalaryStructureId = salaryTemplate.TemplateId.ToString(CultureInfo.InvariantCulture);
        employee.DateOfJoining = accepted.JoiningDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        if (accepted.WorkLocationId > 0)
        {
            var active = await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM worklocations WHERE Id=@WorkLocationId AND ClientId=@ClientId AND IsActive=TRUE)",
                new { accepted.WorkLocationId, application.ClientId }, tx);
            if (!active) return "The job's work location is inactive. Update it before importing the employee.";
            employee.WorkLocationId = accepted.WorkLocationId;
        }
        employee.Grade = Value("grade", employee.Grade);
        employee.Gender = Value("gender", employee.Gender);
        var reportingManagerEmail = Value("reportingManagerEmail");
        if (reportingManagerEmail.Length > 0)
        {
            var managers = (await employees.GetManagerUsersAsync(application.ClientId)).Where(user =>
                user.Email.Equals(reportingManagerEmail, StringComparison.OrdinalIgnoreCase)).Take(2).ToList();
            if (managers.Count != 1) return "The reporting manager email must match one active user for this client.";
            employee.ReportingManagerUserId = managers[0].Id;
        }
        var personal = employee.PersonalDetails;
        personal.EmploymentType = Value("employmentType", accepted.EmploymentType);
        personal.SkillCategory = Value("skillCategory");
        personal.Address = Value("address");
        personal.CorrespondenceAddress = Value("correspondenceAddress");
        personal.PermanentAddress = Value("permanentAddress");
        personal.City = Value("homeCity");
        personal.District = Value("district");
        personal.State = Value("state");
        personal.DateOfBirth = review.DateOfBirth;
        personal.PanNumber = review.VerifiedNumbers.GetValueOrDefault("PAN", "");
        personal.AadhaarNumber = review.VerifiedNumbers.GetValueOrDefault("AADHAAR", "");
        personal.UanNumber = review.VerifiedNumbers.GetValueOrDefault("UAN", "");
        personal.EsicNumber = review.VerifiedNumbers.GetValueOrDefault("ESIC", "");
        employee.PaymentDetails.BankAccountNo = review.VerifiedNumbers.GetValueOrDefault("BANK", "");
        employee.PaymentDetails.IfscCode = review.BankIfsc;
        employee.PersonalJson = JsonSerializer.Serialize(personal);
        employee.PaymentJson = JsonSerializer.Serialize(employee.PaymentDetails);
        return "";
    }
}
