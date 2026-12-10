namespace Payroll.API.Models;

public sealed class RecruitmentApplicationsPageQuery
{
    public int? ClientId { get; init; }
    public long? PositionId { get; init; }
    public long? CandidateId { get; init; }
    public long? ApplicationId { get; init; }
    public string? Search { get; init; }
    public string? Source { get; init; }
    public string? Stage { get; init; }
    public string? Eligibility { get; init; }
    public string? ScoreBand { get; init; }
    public string? QuickFilter { get; init; }
    public string? Sort { get; init; }
    public string? ColumnSort { get; init; }
    public string? Direction { get; init; }
    public string? ColumnFilters { get; init; }
    public int? Page { get; init; }
    public int? PageSize { get; init; }
    public bool? IncludeFacets { get; init; }
    public bool? ExcludeTalentPool { get; init; }
}

public sealed class RecruitmentApplicationsPage
{
    public IReadOnlyList<RecruitmentCandidateApplication> Rows { get; set; } = [];
    public long Total { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; init; }
    public IReadOnlyList<string> Stages { get; set; } = [];
    public Dictionary<string, long> Counts { get; } = [];
    public Dictionary<string, string[]> FilterOptions { get; } = [];
}
