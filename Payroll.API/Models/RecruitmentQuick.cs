namespace Payroll.API.Models;

public sealed class SaveRecruitmentQuickRole
{
    public int ClientId { get; set; }
    public Guid RequestKey { get; set; }
    public string Title { get; set; } = "";
    public string Description { get; set; } = "";
    public List<string> Responsibilities { get; set; } = [];
    public string Department { get; set; } = "";
    public string Location { get; set; } = "";
    public int? WorkLocationId { get; set; }
    public long? WorkOrderId { get; set; }
    public int Openings { get; set; } = 1;
    public decimal? ExperienceMin { get; set; }
    public decimal? ExperienceMax { get; set; }
    public decimal SalaryMin { get; set; }
    public decimal SalaryMax { get; set; }
    public string Priority { get; set; } = "";
    public int? RequesterUserId { get; set; }
    public string Notes { get; set; } = "";
    public int PassScore { get; set; } = 60;
    public int RejectScore { get; set; } = 30;
    public List<string> Skills { get; set; } = [];
    public List<string> PreferredSkills { get; set; } = [];
    public bool SkillsReviewed { get; set; }
    public string EmploymentType { get; set; } = "";
    public string Qualification { get; set; } = "";
    public string Certifications { get; set; } = "";
    public string SourceDocumentName { get; set; } = "";
}

public sealed record RecruitmentQuickRoleResult(RecruitmentRequisition Requisition, RecruitmentJobPosting? Job = null, string Error = "");
public sealed record QuickRolePrompt(string Brief, bool AtsOnly = false, string? RoleTitle = null);
public sealed record QuickRoleSkills(string Title, string Description);
public sealed record QuickRolePublication(string Mode, DateOnly? From = null, DateOnly? Until = null);
public sealed record GuidedQuickRole(SaveRecruitmentQuickRole Role, QuickRolePublication Publication);

public sealed record RecruitmentQuickBulkRow(int RowNumber, Dictionary<string, string> Cells);
public sealed record RecruitmentQuickBulkRequest(Guid BatchKey, List<RecruitmentQuickBulkRow> Rows, bool UpdateExisting = false);
public sealed record RecruitmentQuickBulkIssue(int RowNumber, string Column, string Message);
public sealed record RecruitmentQuickBulkResult(int RowCount, int Published, List<RecruitmentQuickBulkIssue> Issues, int Updated = 0);
public sealed record RecruitmentQuickCandidateIntake(Guid RequestKey, int Openings = 1, decimal AnnualCtc = 0, bool Replacement = false);
public sealed record RecruitmentQuickCandidateBatch(List<long> PostingIds, List<RecruitmentQuickBulkRow> Rows, List<string> ResumeNames,
    bool UpdateExisting = false, RecruitmentQuickCandidateIntake? Intake = null);
public sealed record RecruitmentQuickCandidateJob(long Id, string Code, string Title, string Location, List<string> Stages);
public sealed record RecruitmentQuickCandidateJobChoice(long Id, long PositionId, string Code, string Title, string Location, int CandidateCount);
public sealed record RecruitmentQuickCandidateTemplate(List<RecruitmentQuickCandidateJob> Jobs, List<Dictionary<string, string>> Records, bool IrctcContract = false);
public sealed record RecruitmentQuickCandidateResult(int Imported, int OfferDrafts, List<RecruitmentQuickBulkIssue> Issues)
{
    public HashSet<long> PositionIds { get; } = [];
}
public sealed record RecruitmentQuickReplacement(long[] PositionIds, int[] EmployeeIds);
