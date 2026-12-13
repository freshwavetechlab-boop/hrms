namespace Payroll.API.Models;

public sealed class SaveRecruitmentQuickRole
{
    public int ClientId { get; set; }
    public Guid RequestKey { get; set; }
    public string Title { get; set; } = "";
    public string Description { get; set; } = "";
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
    public string EmploymentType { get; set; } = "";
    public string Qualification { get; set; } = "";
    public string Certifications { get; set; } = "";
    public string SourceDocumentName { get; set; } = "";
}

public sealed record RecruitmentQuickRoleResult(RecruitmentRequisition Requisition, RecruitmentJobPosting? Job = null, string Error = "");
