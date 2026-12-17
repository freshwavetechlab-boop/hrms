namespace Payroll.API.Models;

public sealed record EsicPolicy(bool Enabled, decimal WageCeiling, decimal EmployeeRate, decimal EmployerRate,
    IReadOnlyList<string> WageComponentCodes);

public sealed record GratuityPolicy(decimal MinimumServiceYears, decimal DaysPerYear, int WageDivisor, decimal MaximumPayout);

public sealed record LwfPolicy(string State, IReadOnlyList<int> DeductionMonths, decimal? WageCeiling,
    decimal EmployeeAmount, decimal EmployerAmount);

public sealed record StatutoryBonusPolicy(string WageComponentCode, decimal Rate, decimal? EligibilityCeiling, decimal? CalculationCeiling);
public sealed record PayRunBonusPolicySnapshot(long? ComponentId, StatutoryBonusPolicy? Policy);

public sealed record StatutoryPolicies(EsicPolicy? Esic, GratuityPolicy? Gratuity, IReadOnlyList<LwfPolicy>? Lwf,
    long? BonusComponentId, StatutoryBonusPolicy? Bonus = null);
