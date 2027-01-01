namespace Payroll.API.Models;

public sealed record ClientInvoiceDesignerComponent(string Code, string Name, string Category, decimal? RatePercent);

public sealed record ClientInvoiceDesigner(string EffectiveMonth, List<string> States,
    List<ClientInvoiceDesignerComponent> Components, List<decimal> GstRates,
    List<string> ServiceChargeLabels, ClientInvoiceIssuer Issuer, List<string> DeductionReasons, bool CanManageBank = false);
