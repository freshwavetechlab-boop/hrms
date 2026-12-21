using System.Text.Json.Serialization;
using System.Text.Json.Nodes;

namespace Payroll.API.Models;

// A template-only command. A complete setup or new component masters must not
// accidentally be accepted by this endpoint.
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class SalaryTemplateCreateRequest
{
    public string Name { get; set; } = "";
    public string AnnualCtc { get; set; } = "";
    public bool Active { get; set; } = true;
    public bool? PfCappingEnabled { get; set; }
    public List<SalaryTemplateCreateLine> Lines { get; set; } = [];
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class SalaryTemplateCreateLine
{
    public string ComponentId { get; set; } = "";
    public string Value { get; set; } = "";
    public string CalculationType { get; set; } = "";
    public string Formula { get; set; } = "";
    public string BaseComponent { get; set; } = "";
    public string ProRataOverride { get; set; } = "";
    public string RoundingMode { get; set; } = "";
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class SalaryTemplateUpdateRequest
{
    public required SalaryTemplateCreateRequest Expected { get; init; }
    public required SalaryTemplateCreateRequest Template { get; init; }
    public SalaryTemplateRevisionConfirmation? Revision { get; init; }
    public bool SaveWithoutRevision { get; init; }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class SalaryTemplateCtcImpactRequest
{
    public required SalaryTemplateCreateRequest Expected { get; init; }
    public required SalaryTemplateCreateRequest Template { get; init; }
    public required string EffectiveMonth { get; init; }
    public string? DraftVersion { get; init; }
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record SalaryTemplateRevisionConfirmation(string EffectiveMonth, string ReviewToken, string? DraftVersion = null);

public sealed record SalaryTemplateSavedDraft(JsonObject? Template, string? Version, JsonObject Expected, bool Saved = false, string? ApprovedEffectiveMonth = null);
public sealed record SalaryTemplateDraftOption(long Id, string Name);

public sealed record SalaryTemplateRevisionDate(string? EffectiveMonth, string? Version, bool Pending);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed class SalaryTemplateRevisionDateChange
{
    public required string? EffectiveMonth { get; init; }
    public required string? ExpectedVersion { get; init; }
}

public sealed record SalaryTemplateCtcImpactRow(int EmployeeId, string EmployeeCode, string EmployeeName,
    decimal? OldCtc, decimal NewCtc, decimal? OldNet, decimal NewNet);

public sealed record SalaryTemplateCtcImpact(IReadOnlyList<SalaryTemplateCtcImpactRow> Rows, string ReviewToken);
