using System.Text.Json;
using System.Text.RegularExpressions;
using System.Globalization;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentQuickRepository(
    IConfiguration configuration, RecruitmentRepository requests, RecruitmentPipelineRepository pipelines,
    RecruitmentCaseRepository cases, RecruitmentFormRepository forms, AttachmentRepository attachments,
    RecruitmentAdminRepository admin, OrganizationRepository organization, PublicPortalUrlResolver urls,
    ILogger<RecruitmentQuickRepository>? logger = null)
{
    private const string WorkOrderPrefix = "Q-INTERNAL-";
    private const decimal MaximumAnnualSalary = 9999999999999999.99m;
    private MySqlConnection Db() => new(configuration.GetConnectionString("Default"));

    public Task<RecruitmentQuickRoleResult> SaveAsync(int clientId, SaveRecruitmentQuickRole request, AuthUser user) =>
        SaveRoleAsync(clientId, request, user);

    public Task<RecruitmentQuickRoleResult> SaveGuidedAsync(int clientId, GuidedQuickRole request, AuthUser user)
    {
        RequireAccess(clientId, user);
        if (request.Role is null || request.Publication is null) throw new InvalidOperationException("Review the role and choose how to save it.");
        if (request.Publication.Mode != "draft" && !RecruitmentPermissions.CanPublishJobs(user)) throw new UnauthorizedAccessException();
        ValidatePublication(request.Publication, DateTime.UtcNow);
        return SaveRoleAsync(clientId, request.Role, user, publication: request.Publication);
    }

    private Task<RecruitmentQuickRoleResult> SaveRoleAsync(int clientId, SaveRecruitmentQuickRole request, AuthUser user,
        BulkPostingWindow? window = null, QuickRolePublication? publication = null)
    {
        RequireAccess(clientId, user);
        if (clientId != request.ClientId) throw new UnauthorizedAccessException();
        ValidateRole(request);
        return WithClientLockAsync(clientId, async db =>
        {
            var clientName = await db.ExecuteScalarAsync<string?>("SELECT Name FROM clients WHERE Id=@ClientId AND IsActive=TRUE", new { ClientId = clientId })
                ?? throw new InvalidOperationException("Select an active client.");
            var positionCode = $"Q-{clientId}-{request.RequestKey:N}";
            var existingId = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_requisitions
WHERE ClientId=@ClientId AND ExternalPositionCode=@PositionCode", new { ClientId = clientId, PositionCode = positionCode });
            var requisition = existingId is > 0 ? await requests.GetQuickRequestAsync(existingId.Value, clientId, user) : null;
            if (existingId is > 0 && (requisition is null || requisition.RequestedByUserId != user.Id)) throw new UnauthorizedAccessException();
            if (requisition is null)
            {
                var draft = await BuildRequestAsync(db, clientName, request, positionCode, user, window);
                var (saved, error) = await requests.SaveQuickDraftAsync(draft, user);
                requisition = saved ?? throw new InvalidOperationException(error);
            }
            if (publication?.Mode == "draft") return new(requisition);
            if (RecruitmentPermissions.CanPublishJobs(user)) return await TryPublishAsync(db, requisition, user, republish: false, window, publication: publication);
            return new(requisition, Error: "Hiring request saved. A user with publish access can publish this role.");
        });
    }

    public Task<RecruitmentQuickRoleResult> PublishAsync(int clientId, long requisitionId, AuthUser user, QuickRolePublication? publication = null)
    {
        RequireAccess(clientId, user);
        if (!RecruitmentPermissions.CanPublishJobs(user)) throw new UnauthorizedAccessException();
        if (publication is not null)
        {
            if (publication.Mode == "draft") throw new InvalidOperationException("Choose a publication window.");
            ValidatePublication(publication, DateTime.UtcNow);
        }
        return WithClientLockAsync(clientId, async db =>
        {
            var request = await requests.GetQuickRequestAsync(requisitionId, clientId, user) ?? throw new UnauthorizedAccessException();
            return await TryPublishAsync(db, request, user, republish: true, publication: publication);
        });
    }

    private async Task<RecruitmentQuickRoleResult> TryPublishAsync(MySqlConnection db, RecruitmentRequisition request, AuthUser user,
        bool republish, BulkPostingWindow? window = null, bool internalIntake = false, QuickRolePublication? publication = null)
    {
        RecruitmentJobPosting? job = null;
        try
        {
            job = await FindPostingAsync(db, request, user);
            if (job?.Status == "Published" || !republish && job?.Status == "Closed") return new(request, job);
            if (request.Status is not ("Draft" or "Approved")) throw new InvalidOperationException("Finish the current approval before publishing this role.");
            if ((!internalIntake && !ValidSalary(request.SalaryMin, request.SalaryMax)) || WordCount(request.BusinessJustification) < 30)
                throw new InvalidOperationException("Add an annual salary range and at least 30 words about the role before publishing.");
            if (!internalIntake && string.IsNullOrWhiteSpace(urls.ResolveBaseUrl(null))) throw new InvalidOperationException("The public Careers URL is unavailable. Check the candidate portal deployment before publishing.");

            var formVersionId = await EnsureQuickFormAsync(db, request.ClientId, user);
            var templateId = await EnsureQuickOfferAsync(db, request.ClientId, user);
            var (pipelineId, pipelineError) = await pipelines.EnsureQuickPipelineAsync(request.ClientId, templateId, user);
            if (pipelineId <= 0) throw new InvalidOperationException(pipelineError);

            var lineId = await db.ExecuteScalarAsync<long>(@"SELECT line.Id FROM recruitment_work_order_lines line
JOIN recruitment_work_orders wo ON wo.Id=line.WorkOrderId WHERE line.RequisitionId=@Id AND wo.ClientId=@ClientId
AND line.WorkOrderId=@WorkOrderId AND line.LineNumber=@WorkOrderLineNumber AND line.Status<>'Superseded'",
                new { request.Id, request.ClientId, request.WorkOrderId, request.WorkOrderLineNumber });
            if (lineId <= 0) throw new InvalidOperationException("The Work Order line is unavailable. Review the linked Work Order before publishing.");
            var (hiringCase, caseError) = await cases.StartHiringCaseAsync(new() { WorkOrderLineId = lineId, PipelineVersionId = pipelineId }, user);
            if (hiringCase is null) throw new InvalidOperationException(caseError);
            if (hiringCase.PipelineVersionId != pipelineId) throw new InvalidOperationException("This hiring request has an existing non-Q pipeline assignment. Open it in Classic to continue.");

            await EnsureQuickJobDescriptionAsync(request, user);
            var (approved, approvalError) = await requests.ApproveQuickRequestAsync(request.Id, request.ClientId, user);
            request = approved ?? throw new InvalidOperationException(approvalError);
            var (jd, launchError) = await pipelines.EnsureApprovedRequisitionLaunchAsync(request.Id, user, approveDraft: true);
            if (jd is null || jd.Status != "Approved") throw new InvalidOperationException(launchError.Length > 0 ? launchError : "Finish the current JD approval before publishing.");

            job = await FindPostingAsync(db, request, user);
            var (prepared, prepareError) = await pipelines.SaveJobPostingAsync(new()
            {
                Id = job?.Id ?? 0, PositionId = request.OpenPositionId ?? 0, JobDescriptionVersionId = jd.Id,
                ApplicationFormVersionId = formVersionId, PublicTitle = request.PositionTitle,
                OpensAtUtc = publication is not null ? BulkIndiaMidnight(publication.From) : window is null ? job?.OpensAtUtc : window.OpensAtUtc,
                ClosesAtUtc = publication is not null ? BulkIndiaMidnight(publication.Until?.AddDays(1)) : window is null ? job?.ClosesAtUtc : window.ClosesAtUtc,
                MaximumApplications = job?.MaximumApplications,
                EnableResumeParsing = true, EnableAiParsing = false, AutoRunAts = true,
                RequireEmailOtp = job?.RequireEmailOtp ?? true, SearchEngineVisible = !internalIntake
            }, user);
            job = prepared ?? job;
            if (prepared is null) throw new InvalidOperationException(prepareError);

            var currentStage = hiringCase.Stages.FirstOrDefault(stage => stage.Id == hiringCase.CurrentStageInstanceId);
            if (currentStage?.StageCode == "JOB_PUBLISHING")
            {
                var (offerReady, moveError) = await cases.AdvanceHiringCaseAsync(hiringCase.Id, new()
                {
                    OutcomeCode = RecruitmentPipelineRepository.QuickPositionOfferOutcome, Reason = "Publish the Q role and prepare its position offer policy."
                }, user);
                if (offerReady is null) throw new InvalidOperationException(moveError);
                hiringCase = offerReady;
            }
            if (!hiringCase.Stages.Any(stage => stage.Id == hiringCase.CurrentStageInstanceId && stage.StageCode == RecruitmentPipelineRepository.QuickOfferStageCode))
                throw new InvalidOperationException("The position's Q offer stage is unavailable. Review its hiring journey before publishing.");

            var (published, publishError) = await pipelines.PublishJobPostingAsync(prepared.Id, user, allowEndedWindow: window is not null);
            if (published is null) throw new InvalidOperationException(publishError);
            published.PublicPortalBaseUrl = urls.ResolveBaseUrl(published.PublicPortalBaseUrl);
            return new(request, published);
        }
        catch (InvalidOperationException error)
        {
            return new(request, job, string.IsNullOrWhiteSpace(error.Message) ? "The role was saved. Review Q settings before publishing." : error.Message);
        }
    }

    private async Task<RecruitmentJobPosting?> FindPostingAsync(MySqlConnection db, RecruitmentRequisition request, AuthUser user)
    {
        if (request.OpenPositionId is not > 0) return null;
        var id = await db.ExecuteScalarAsync<long?>(@"SELECT Id FROM recruitment_job_postings WHERE ClientId=@ClientId AND PositionId=@OpenPositionId
ORDER BY (Status='Published') DESC,(Status='Draft') DESC,Id DESC LIMIT 1", new { request.ClientId, request.OpenPositionId });
        var job = id is > 0 ? await pipelines.GetJobPostingAsync(id.Value, user) : null;
        if (job is not null) job.PublicPortalBaseUrl = urls.ResolveBaseUrl(job.PublicPortalBaseUrl);
        return job;
    }

    private async Task<SaveRecruitmentRequisition> BuildRequestAsync(MySqlConnection db, string clientName, SaveRecruitmentQuickRole role, string positionCode,
        AuthUser user, BulkPostingWindow? window)
    {
        var requesters = await requests.GetRequestersAsync(role.ClientId, user);
        var requester = role.RequesterUserId ?? (requesters.Any(item => item.UserId == user.Id) ? user.Id : requesters.Count == 1 ? requesters[0].UserId : null);
        if (requester is not > 0 || !requesters.Any(item => item.UserId == requester)) throw new InvalidOperationException("Select an authorized requester for this client.");

        var (locationId, location) = window is null ? await ResolveWorkLocationAsync(db, role, user) : await ResolveBulkWorkLocationAsync(db, role, window, user);
        var workOrderId = await ResolveWorkOrderAsync(db, role, clientName, user);
        var skills = CleanList(role.Skills);
        var inferred = role.SkillsReviewed ? Array.Empty<string>() : await SuggestedSkillsAsync(db, role.ClientId, role.Title, role.Description);
        var preferred = CleanList(role.PreferredSkills).Concat(inferred)
            .Except(skills, StringComparer.OrdinalIgnoreCase).Take(30).ToArray();
        return new()
        {
            ClientId = role.ClientId, RequesterUserId = requester, RequestDate = DateTime.Today, PositionTitle = Clean(role.Title),
            BranchId = locationId, JobLocation = location, NumberOfOpenings = role.Openings, WorkOrderId = workOrderId,
            Department = Clean(role.Department) is { Length: > 0 } department ? department : "General",
            BusinessUnit = ClientLabel(clientName, "Business Unit", 120), CostCenter = ClientLabel(clientName, "Cost Center", 120),
            Project = ClientLabel(clientName, "Project", 160), HiringType = "", EmploymentType = Clean(role.EmploymentType),
            HiringPriority = Clean(role.Priority) is { Length: > 0 } priority ? priority : "Normal",
            BusinessJustification = Clean(role.Description), SourceNotes = Clean(role.Notes), SourceType = RecruitmentRepository.QuickRequestSource,
            ExternalPositionCode = positionCode, SourceDocumentName = Clean(role.SourceDocumentName), Currency = "INR",
            SalaryMin = role.SalaryMin, SalaryMax = role.SalaryMax, ExperienceRange = FormatExperience(role.ExperienceMin, role.ExperienceMax),
            RequiredSkills = string.Join("\n", skills), PreferredSkills = string.Join("\n", preferred),
            Qualification = Clean(role.Qualification), Certifications = Clean(role.Certifications),
            SourceParsedJson = RoleMetadata(role, skills, preferred)
        };
    }

    internal static string RoleMetadata(SaveRecruitmentQuickRole role, IEnumerable<string> skills, IEnumerable<string> preferred)
    {
        var responsibilities = CleanList(role.Responsibilities);
        return JsonSerializer.Serialize(new
        {
            responsibilities,
            quickRecruitment = new { passScore = role.PassScore, rejectScore = role.RejectScore, experienceMin = role.ExperienceMin, experienceMax = role.ExperienceMax, skills, preferredSkills = preferred }
        });
    }

    internal static string[] SavedDuties(string? metadata, string description)
    {
        if (BulkHiringMetadata(metadata ?? "")["responsibilities"] is System.Text.Json.Nodes.JsonArray list)
        {
            var saved = CleanList(list.OfType<System.Text.Json.Nodes.JsonValue>()
                .Select(item => item.TryGetValue<string>(out var value) ? value : ""));
            if (saved.Count > 0) return saved.ToArray();
        }
        return SplitDuties(description) is { Length: > 0 } duties ? duties : [description];
    }

    private async Task<(int Id, string Name)> ResolveWorkLocationAsync(MySqlConnection db, SaveRecruitmentQuickRole role, AuthUser user)
    {
        var city = Clean(role.Location);
        var allowed = await RecruitmentAccessScope.WorkLocationsAsync(db, user, role.ClientId);
        if (role.WorkLocationId is > 0)
        {
            var selected = allowed.FirstOrDefault(row => row.Id == role.WorkLocationId)
                ?? throw new InvalidOperationException("Select an active work location you can access for this client.");
            return (selected.Id, PostingLabel(selected, city));
        }

        var matches = MatchingLocations(allowed, city);
        if (matches.Count == 1) return (matches[0].Id, PostingLabel(matches[0], city));
        if (RecruitmentAccessScope.IsRestricted(user))
            throw new InvalidOperationException("Choose a permitted work location by its name.");
        if (matches.Count > 1 || !RecruitmentPermissions.CanPublishJobs(user)) return (0, city);

        var inactive = await db.ExecuteScalarAsync<bool>(@"SELECT EXISTS (SELECT 1 FROM worklocations
WHERE ClientId=@ClientId AND IsActive=FALSE AND (UPPER(TRIM(Name))=UPPER(@City) OR UPPER(TRIM(City))=UPPER(@City)))", new { role.ClientId, City = city });
        if (inactive) return (0, city);
        var id = await organization.SaveWorkLocationAsync(new() { ClientId = role.ClientId, Name = city, City = Fit(city, 100) }, user.Id);
        return (id, city);
    }

    // The branch ID scopes access. A city in a brief is public posting text,
    // not a request to display that branch's internal name.
    private static string CityLabel(WorkLocation row) => string.IsNullOrWhiteSpace(row.State)
        ? row.City.Trim() : $"{row.City.Trim()}, {row.State.Trim()}";

    internal static string PostingLabel(WorkLocation row, string input)
    {
        if (string.IsNullOrWhiteSpace(row.City) || row.Name.Trim().Equals(input, StringComparison.OrdinalIgnoreCase))
            return row.Name;
        var label = CityLabel(row);
        if (row.City.Trim().Equals(input, StringComparison.OrdinalIgnoreCase) || label.Equals(input, StringComparison.OrdinalIgnoreCase))
            return label.Length <= 160 ? label : row.City.Trim();
        return row.Name;
    }

    internal static List<WorkLocation> MatchingLocations(List<WorkLocation> allowed, string city)
    {
        bool Matches(string value) => string.Equals(value.Trim(), city, StringComparison.OrdinalIgnoreCase);
        var exact = allowed.Where(row => Matches(row.Name)).ToList();
        if (exact.Count != 0) return exact;
        var named = allowed.Where(row => row.Name.Contains(',') && Matches(row.Name.Split(',')[0])
            && (string.IsNullOrWhiteSpace(row.City) || Matches(row.City))).ToList();
        if (named.Count != 0) return named;
        return allowed.Where(row => Matches(row.City) || Matches(CityLabel(row))).ToList();
    }

    private static async Task<string[]> SuggestedSkillsAsync(MySqlConnection db, int clientId, string title, string description)
    {
        var known = await db.QueryAsync<(string SkillName, string AliasName)>(@"SELECT s.SkillName,COALESCE(a.AliasName,'') AliasName
FROM recruitment_skills s LEFT JOIN recruitment_skill_aliases a ON a.SkillId=s.Id
WHERE s.IsActive=TRUE AND s.ClientId IN (0,@ClientId) ORDER BY (s.ClientId=@ClientId) DESC,s.Id", new { ClientId = clientId });
        var text = $"{title} {description}";
        return known.Where(skill => ContainsSkillPhrase(text, skill.SkillName) || ContainsSkillPhrase(text, skill.AliasName))
            .Select(skill => skill.SkillName).Distinct(StringComparer.OrdinalIgnoreCase).Take(20).ToArray();
    }

    internal static bool ContainsSkillPhrase(string source, string? skill)
    {
        if (string.IsNullOrWhiteSpace(skill)) return false;
        skill = skill.Trim();
        return Regex.IsMatch(source, $@"(?<![\p{{L}}\p{{M}}\p{{N}}_]){Regex.Escape(skill)}(?![\p{{L}}\p{{M}}\p{{N}}_])",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    }

    private async Task<long> ResolveWorkOrderAsync(MySqlConnection db, SaveRecruitmentQuickRole request, string clientName, AuthUser user)
    {
        var number = WorkOrderPrefix + request.ClientId;
        var workOrder = await db.QuerySingleOrDefaultAsync<RecruitmentWorkOrder>(@"SELECT Id,Status FROM recruitment_work_orders
WHERE ClientId=@ClientId AND ((@WorkOrderId IS NULL AND WorkOrderNumber=@Number) OR Id=@WorkOrderId)",
            new { request.ClientId, request.WorkOrderId, Number = number });
        if (workOrder is not null && workOrder.Status is "Active" or "Draft") return workOrder.Id;
        if (workOrder is not null || request.WorkOrderId.HasValue)
            throw new InvalidOperationException("Select a Draft or Active Work Order for this client.");
        await using var tx = await db.BeginTransactionAsync();
        var (createdId, error) = await RecruitmentCaseRepository.SaveWorkOrderHeaderAsync(db, tx, new()
        {
            ClientId = request.ClientId, WorkOrderNumber = number, ReceivedAtUtc = DateTime.UtcNow,
            ReceivedFrom = clientName, Subject = "Internal Quick Recruitment", Status = "Active"
        }, user);
        if (createdId <= 0) throw new InvalidOperationException(error);
        await tx.CommitAsync();
        return createdId;
    }

    private async Task EnsureQuickJobDescriptionAsync(RecruitmentRequisition request, AuthUser user)
    {
        var existing = (await pipelines.GetJobDescriptionVersionsAsync(request.Id, user)).FirstOrDefault();
        if (existing is not null) return;
        var description = request.BusinessJustification;
        var skills = CleanList(request.RequiredSkills.Split('\n'));
        var allSkills = skills.Select(name => (name, required: true)).Concat(CleanList(request.PreferredSkills.Split('\n')).Select(name => (name, required: false))).ToList();
        var jd = new SaveRecruitmentJobDescriptionVersion
        {
            RequisitionId = request.Id, Title = request.PositionTitle, Summary = description,
            Responsibilities = SavedDuties(request.SourceParsedJson, description)
                .Select((text, i) => new RecruitmentJdResponsibility { ResponsibilityText = text, DisplayOrder = i + 1 }).ToList(),
            Skills = allSkills.DistinctBy(row => row.name, StringComparer.OrdinalIgnoreCase).Select((row, i) => new RecruitmentJdSkillRequirement
            { SkillName = row.name, IsRequired = row.required, DisplayOrder = i + 1 }).ToList(),
            Qualifications = CleanList(request.Qualification.Split('\n')).Select(name => new RecruitmentJdQualificationRequirement { QualificationName = name, IsMandatory = true }).ToList(),
            Certifications = CleanList(request.Certifications.Split('\n', ',', ';')).Select(name => new RecruitmentJdCertificationRequirement { CertificationName = name, IsMandatory = false }).ToList()
        };
        var (saved, error) = await pipelines.SaveJobDescriptionVersionAsync(jd, user);
        if (saved is null) throw new InvalidOperationException(error);
    }

    internal static void RequireAccess(int clientId, AuthUser user)
    {
        if (clientId <= 0 || user.Id <= 0 || !user.IsActive || user.MustChangePassword || !RecruitmentPermissions.CanCreateRequisitions(user)
            || !SelectedClientAccess.Allows(user, clientId) || user.ClientId.HasValue && user.ClientId != clientId)
            throw new UnauthorizedAccessException();
    }

    private Task<RecruitmentQuickRoleResult> WithClientLockAsync(int clientId, Func<MySqlConnection, Task<RecruitmentQuickRoleResult>> operation)
        => WithSetupLockAsync(clientId, operation);

    private async Task<T> WithSetupLockAsync<T>(int clientId, Func<MySqlConnection, Task<T>> operation)
    {
        await using var db = Db();
        await db.OpenAsync();
        var key = $"recruitment_q_setup_{clientId}";
        if (await db.ExecuteScalarAsync<int>("SELECT GET_LOCK(@Key,10)", new { Key = key }) != 1)
            throw new InvalidOperationException("Another Q role is being saved for this client. Please retry.");
        try { return await operation(db); }
        finally { await db.ExecuteScalarAsync<int>("SELECT RELEASE_LOCK(@Key)", new { Key = key }); }
    }

    private static string Clean(string? value) => value?.Trim() ?? "";
    private static string Fit(string value, int limit) => string.Concat(value.EnumerateRunes().Take(limit).Select(rune => rune.ToString()));
    private static string ClientLabel(string name, string suffix, int limit) => $"{Fit(name, limit - suffix.Length - 1).TrimEnd()} {suffix}";
    private static List<string> CleanList(IEnumerable<string>? values) => (values ?? []).Where(name => !string.IsNullOrWhiteSpace(name)).Select(Clean).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
    private static int WordCount(string? text) => Regex.Matches(text ?? "", @"[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*").Count;
    private static string FormatExperience(decimal? minimum, decimal? maximum)
    {
        static string Years(decimal value) => value.ToString("0.##", CultureInfo.InvariantCulture);
        if (maximum.HasValue) return $"{Years(minimum ?? 0)}–{Years(maximum.Value)} years";
        return minimum.HasValue ? $"{Years(minimum.Value)}+ years" : "";
    }
    private static bool ValidSalary(decimal min, decimal max) => min > 0 && max >= min && max <= MaximumAnnualSalary && decimal.Round(min, 2) == min && decimal.Round(max, 2) == max;

    private static void ValidateRole(SaveRecruitmentQuickRole request)
    {
        if (request.RequestKey == Guid.Empty) throw new InvalidOperationException("A unique draft reference is required.");
        if (string.IsNullOrWhiteSpace(request.Title)) throw new InvalidOperationException("Enter the role title.");
        if (string.IsNullOrWhiteSpace(request.Location) && request.WorkLocationId is not > 0) throw new InvalidOperationException("Enter the work city.");
        if (Clean(request.Location).EnumerateRunes().Count() > 160) throw new InvalidOperationException("The work city must be 160 characters or fewer.");
        if (WordCount(request.Description) < 30) throw new InvalidOperationException("Write at least 30 words about the job.");
        if (Clean(request.Description).Length > 8000) throw new InvalidOperationException("About the job must be 8,000 characters or fewer.");
        if (request.Responsibilities is { Count: > 40 } || CleanList(request.Responsibilities).Sum(s => s.Length) > 8000)
            throw new InvalidOperationException("Use up to 40 responsibilities and 8,000 characters in total.");
        if (CleanList(request.Skills).Concat(CleanList(request.PreferredSkills)).Any(name => name.EnumerateRunes().Count() > 180))
            throw new InvalidOperationException("Every skill name must be 180 characters or fewer.");
        if (request.Openings is < 1 or > 999) throw new InvalidOperationException("Enter 1 to 999 openings.");
        if (!ValidSalary(request.SalaryMin, request.SalaryMax)) throw new InvalidOperationException("Enter a positive annual salary range (INR), with maximum at least minimum.");
        if (request.ExperienceMin is < 0 or > 60 || request.ExperienceMax is < 0 or > 60 || request.ExperienceMin > request.ExperienceMax)
            throw new InvalidOperationException("Experience must be between 0 and 60 years, with maximum at least minimum.");
        if (request.ExperienceMin != decimal.Round(request.ExperienceMin ?? 0, 2) && request.ExperienceMin.HasValue
            || request.ExperienceMax != decimal.Round(request.ExperienceMax ?? 0, 2) && request.ExperienceMax.HasValue)
            throw new InvalidOperationException("Experience can have up to two decimal places.");
        if (request.RejectScore < 0 || request.PassScore > 100 || request.RejectScore >= request.PassScore)
            throw new InvalidOperationException("Set a lower review score and higher pass score between 0 and 100.");
    }
}
