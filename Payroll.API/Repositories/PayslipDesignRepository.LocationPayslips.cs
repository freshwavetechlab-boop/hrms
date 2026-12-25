using System.Data;
using System.Globalization;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class PayslipDesignRepository
{
    public async Task<PayslipDesignPdf?> CreateLocationPdfAsync(int clientId, int payRunId, int workLocationId,
        int? employeeId = null, string? partKey = null)
    {
        if (employeeId.HasValue != (partKey is not null) || (partKey is not null && string.IsNullOrWhiteSpace(partKey)))
            throw new InvalidOperationException("Select one employee and an exact location payslip to preview.");

        await using var db = Db();
        await db.OpenAsync();
        await using var tx = await db.BeginTransactionAsync(IsolationLevel.RepeatableRead, isReadOnly: true);
        var parts = await EssMssRepository.ReadLocationPayslipPartsAsync(db, tx, clientId, payRunId, workLocationId, employeeId, partKey);
        if (parts.Count == 0) return null;
        if (employeeId.HasValue && parts.Count != 1)
            throw new InvalidOperationException("More than one saved payslip matched this location part. Review the saved payroll.");

        var saved = parts[0].Saved;
        var template = await ReadActiveTemplateAsync(db, tx, clientId);
        await RequireReferenceProfileBeforeFallbackAsync(db, tx, clientId, payRunId, template);
        template = SelectRenderingTemplate(template, clientId);
        if (template.Theme is not (NativePayslipDesignService.Theme or NativePayslipDesignService.StandardTheme))
            throw new InvalidOperationException("Select an active Excel Layout for this client in Payroll Setup → Payslip Templates to preview or download location payslips.");

        PayslipDesignProfile? profile = null;
        if (template.Theme == NativePayslipDesignService.Theme)
        {
            profile = await ReadProfileAsync(db, clientId, template.Id, tx)
                ?? throw new InvalidOperationException("Review and save this client's payslip design in Payroll Setup → Payslip Templates.");
            NativePayslipDesignService.ValidateProfile(profile, template);
            if (!NativePayslipDesignScope.Applies(profile, saved.PayPeriod))
                throw new InvalidOperationException("This payslip design does not cover the selected payroll month. Check the payroll months in Payroll Setup → Payslip Templates.");
        }

        var currencies = profile is null ? null : (await new PayRunRepository(configuration, new TaxEngineRepository(configuration), nativeCurrencyProtector: protector)
            .ReadNativeCurrencyRunStageAsync(db, tx, clientId, payRunId))?.Rows.ToDictionary(row => row.EmployeeId);
        var references = profile is null ? null : await ReadReferenceInformationOverridesAsync(db, tx, profile, template, payRunId,
            saved.PayPeriod, parts.Select(part => part.Saved.EmployeeId).Distinct().ToArray());
        var draft = saved.RunStatus is "Draft" or "Pending Approval";
        var rows = new List<ExcelPayslipRow>();
        var employerTotals = new Dictionary<string, decimal>(StringComparer.Ordinal);
        var splitEmployees = new Dictionary<int, NativePayslipDesignData>();
        var monthlyInfoCodes = new HashSet<string>(StringComparer.Ordinal);
        if (profile is not null)
            foreach (var field in profile.Fields.Where(field => field.Visible && field.Kind == "info"))
                if (NativePayslipMonthlyComponentInformation.TryCode(field.InfoToken, out var code)) monthlyInfoCodes.Add(code);
        foreach (var part in parts)
        {
            var data = CreateLocationPayslipData(part.Saved, part.Split);
            var currency = currencies is null ? null : currencies.GetValueOrDefault(data.EmployeeId)
                ?? throw new InvalidOperationException("This employee is outside the complete protected native currency run.");
            if (part.Split && (currency is not null || monthlyInfoCodes.Count > 0))
            {
                if (!splitEmployees.TryGetValue(data.EmployeeId, out var employee))
                {
                    employee = CreateLocationPayslipData(part.Employee, split: false);
                    splitEmployees.Add(data.EmployeeId, employee);
                    // The full receipt attests employee totals, not a particular location's amounts.
                    if (currency is not null)
                        NativePayslipDesignService.ProjectWithFrozenCurrency(profile!, template, employee, currency, allowDraft: draft);
                }
                currency = null;
                // A verified monthly component allocated entirely to a different part contributes zero here.
                var partCodes = data.Lines.Select(line => line.Code).ToHashSet(StringComparer.Ordinal);
                data.Lines.AddRange(employee.Lines.Where(line => monthlyInfoCodes.Contains(line.Code) && !partCodes.Contains(line.Code))
                    .Select(line => line with { MonthlyAmount = 0, Amount = 0 }));
            }

            var row = profile is null ? NativePayslipDesignService.ProjectStandard(template, data, allowDraft: draft)
                : NativePayslipDesignService.ProjectWithFrozenCurrency(profile, template, data, currency, allowDraft: draft);
            if (profile is not null && references is not null)
                ApplyFrozenReferenceInformation(profile, template, data, row, references[data.EmployeeId]);
            row.Id = $"{data.EmployeeId}:{part.Key}";
            row.SourceRow = rows.Count + 1;
            // YTD belongs to the consolidated employee payslip. This output represents one location.
            rows.Add(row);
            if (currency is not null) employerTotals.Add(row.Id, NativePayslipDesignService.AccountedEmployerTotal(currency));
        }

        var batch = new ExcelPayslipBatch { ClientId = clientId, ClientName = saved.ClientName, Month = saved.PayPeriod,
            SimpleLayout = profile?.SimpleLayout ?? false };
        await tx.CommitAsync();
        var bytes = pdf.Create(batch, rows, amountDecimalPlaces: profile?.AmountDecimalPlaces ?? 2,
            presentation: NativePayslipDesignService.Presentation(profile, template, draft: draft, employerTotals: employerTotals));
        var name = employeeId.HasValue
            ? $"payslip-{new string(saved.EmployeeCode.Where(ch => char.IsLetterOrDigit(ch) || ch is '-' or '_').ToArray())}-{saved.PayPeriod}-{parts[0].LocationId}.pdf"
            : $"payroll-{payRunId}-{saved.PayPeriod}-locations.pdf";
        return new(bytes, name);
    }

    private static NativePayslipDesignData CreateLocationPayslipData(EssMssRepository.EssPayslipRow saved, bool split)
    {
        var lines = NativePayslipDesignService.ReadLines(saved.DetailsJson);
        var payrollDays = split ? saved.TotalWorkingDays : SavedPayrollAttendancePresentation.PayrollDays(saved.DetailsJson,
            saved.ClientId, saved.EmployeeId, saved.PayPeriod, saved.PresentDays, saved.PayableDays) ?? saved.TotalWorkingDays;
        var monthlyGross = split ? lines.Where(line => NativePayslipDesignService.LineKind(line.Category) == "earning").Sum(line => line.MonthlyAmount)
            : saved.MonthlyGross;
        string Number(decimal value) => value.ToString("0.############################", CultureInfo.InvariantCulture);
        return new()
        {
            NativeRowId = saved.PayRunEmployeeId, ClientId = saved.ClientId, EmployeeId = saved.EmployeeId,
            EmployeeCode = saved.EmployeeCode, EmployeeName = saved.EmployeeName, ClientName = saved.ClientName,
            Month = saved.PayPeriod, Status = saved.RunStatus, Gross = saved.GrossPay + saved.OneTimeEarnings,
            Deductions = saved.StatutoryDeductions + saved.OneTimeDeductions, NetPay = saved.NetPay, Lines = lines,
            Information = new()
            {
                ["DESIGNATION"] = saved.Designation, ["DEPARTMENT"] = saved.Department, ["GRADE"] = saved.Grade,
                ["CURRENT_ANNUAL_CTC"] = Number(saved.AnnualCtc), ["WORK_LOCATION"] = saved.WorkLocation, ["EMAIL"] = saved.WorkEmail,
                ["JOINING_DATE"] = saved.DateOfJoining, ["MOBILE"] = saved.Mobile, ["UAN"] = saved.UanNumber, ["ESIC"] = saved.EsicNumber,
                ["PAN"] = saved.PanNumber, ["AADHAAR"] = saved.AadhaarNumber, ["ADDRESS"] = saved.Address,
                ["BANK_ACCOUNT"] = saved.BankAccountNo, ["BANK_NAME"] = saved.BankName, ["IFSC"] = saved.IfscCode,
                ["SAVED_MONTHLY_GROSS"] = Number(monthlyGross), ["PAYROLL_DAYS"] = Number(payrollDays),
                ["PRESENT_DAYS"] = saved.PresentDays is decimal present ? Number(present) : "Not supplied", ["PAYABLE_DAYS"] = Number(saved.PayableDays)
            }
        };
    }
}
