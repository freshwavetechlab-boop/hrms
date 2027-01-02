using System.Globalization;
using System.Xml.Linq;
using Payroll.API.Models;
using Payroll.API.Repositories;

namespace Payroll.API.Services;

// The mail worker only accepts server-built workbooks. Text (including employee codes
// and values starting with '=') is always an inline string, never a formula.
internal static class BillingEmailWorkbook
{
    internal sealed record Sheet(string Name, List<object?[]> Rows, int Header = 1);
    private static readonly XNamespace Ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    private const string Styles = """
        <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
          <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
          <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF16446B"/><bgColor indexed="64"/></patternFill></fill></fills>
          <borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs>
          <cellXfs count="4"><xf/><xf fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="4" applyNumberFormat="1"/><xf fontId="1" fillId="2" applyFill="1" applyFont="1" numFmtId="4" applyNumberFormat="1"/></cellXfs>
          <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
        </styleSheet>
        """;

    internal static List<Sheet> Sheets(ReportResult report, IReadOnlyList<ClientInvoiceDocument> invoices, bool identifiers)
    {
        if (report.BillingIssues?.Count > 0 || report.Rows.Count == 0 || invoices.Count == 0 ||
            report.Rows.Any(r => r.GetValueOrDefault("Invoice") is not decimal))
            throw new InvalidOperationException("Resolve pending billing rows before emailing Excel.");
        var first = invoices[0];
        if (invoices.Any(i => i.ClientId != first.ClientId || i.Month != first.Month) ||
            invoices.Select(i => i.RegionId).Distinct().Count() != invoices.Count)
            throw new InvalidOperationException("The invoices do not share one billing scope.");
        var columns = report.Columns.Where(c => identifiers || c is not ("Account No." or "IFSC" or "UAN" or "ESIC")).ToArray();
        List<object?[]> rows = [[first.Template.BillToName, first.Month, first.Issuer.Name], columns];
        rows.AddRange(report.Rows.Select(r => columns.Select(c => r.GetValueOrDefault(c)).ToArray()));
        var totals = columns.Select((col, index) => index == 0 ? (object?)"Grand total"
            : rows.Skip(2).Any(row => row[index] is decimal or int or long)
                ? (object?)rows.Skip(2).Sum(row => Convert.ToDecimal(row[index], CultureInfo.InvariantCulture)) : null).ToArray();
        rows.Add(totals);
        var sheets = new List<Sheet> { new("Final Billing Report", rows, 2) };
        List<object?[]> summary = [["Billing Region", "Invoice number", "Taxable amount", "GST", "Invoice"]];
        var included = 0;
        foreach (var doc in invoices)
        {
            var region = doc.Template.RegionName;
            var matched = report.Rows.Where(row => doc.RegionId == null ? !row.ContainsKey("Billing Region") :
                !string.IsNullOrWhiteSpace(region) && string.Equals(row.GetValueOrDefault("Billing Region") as string, region, StringComparison.OrdinalIgnoreCase)).ToList();
            if (matched.Count == 0 || matched.Sum(row => (decimal)row["Invoice"]!) != doc.GrandTotal)
                throw new InvalidOperationException($"Invoice {doc.InvoiceNumber} does not match the approved report. Review the billing scope and totals.");
            included += matched.Count;
            summary.Add([region, doc.InvoiceNumber, doc.Subtotal, doc.Taxes.Sum(t => t.Amount), doc.GrandTotal]);
            var title = string.Concat((region ?? "Invoice").Where(c => !"[]:*?/\\".Contains(c) && !char.IsControl(c))).Trim().Trim('\'');
            var prefix = $"{sheets.Count} ";
            sheets.Add(new(prefix + string.Concat(title.EnumerateRunes().Take(14)), InvoiceRows(doc)));
        }
        if (included != report.Rows.Count || report.Rows.Sum(row => (decimal)row["Invoice"]!) != invoices.Sum(i => i.GrandTotal))
            throw new InvalidOperationException("Issue every region with billing rows before sending the consolidated workbook.");
        if (invoices.Count > 1)
        {
            summary.Add(["Grand total", null, invoices.Sum(i => i.Subtotal), invoices.Sum(i => i.Taxes.Sum(t => t.Amount)), invoices.Sum(i => i.GrandTotal)]);
            sheets.Insert(1, new("Regional totals", summary));
        }
        return sheets;
    }

    private static List<object?[]> InvoiceRows(ClientInvoiceDocument doc)
    {
        var t = doc.Template;
        var layout = t.Layout;
        List<object?[]> rows =
        [
            ["Tax invoice", doc.InvoiceNumber, doc.InvoiceDate, "Month", doc.Month],
            ["Supplier", doc.Issuer.Name], ["Registered office", doc.Issuer.Address],
            ["Supplier GSTIN", doc.Issuer.Gstin, "PAN", doc.Issuer.Pan],
            ["Bill to", t.BillToName], ["Address", t.BillToAddress], ["GSTIN", t.Gstin, "Place of supply", t.PlaceOfSupply],
            ["Work order", t.LoaNumber, t.WorkOrderDate], ["Services", t.ServiceDescription, "SAC", t.Sac],
        ];
        if (layout?.ShowEmployeeBreakdown != false)
        {
            rows.Add(["Designation", t.WageRateLabel, "Manpower", "Attendance", "Amount"]);
            rows.AddRange(doc.Groups.Select(g => new object?[] { g.Designation, g.Rate, g.Manpower, g.Attendance, g.Amount }));
        }
        rows.Add([layout?.WageLabel ?? "Wages", doc.LayoutAmounts?.Wages ?? doc.WageTotal]);
        foreach (var line in doc.LayoutAmounts?.Charges ?? doc.Charges) rows.Add([line.Label, line.Amount]);
        if (doc.LayoutAmounts is { } amounts)
        {
            rows.Add([layout?.BaseTotalLabel ?? "Total", amounts.BaseTotal]);
            foreach (var line in amounts.ServiceCharges) rows.Add([line.Label, line.Amount]);
        }
        rows.Add([layout?.TaxableTotalLabel ?? "Taxable value", doc.Subtotal]);
        foreach (var line in doc.Taxes) rows.Add([line.Label, line.Amount]);
        if (doc.LayoutAmounts?.AmountInWords is string words) rows.Add(["Amount in words", words]);
        if (layout?.ShowPaymentDetails != false)
        {
            rows.Add(["Bank", doc.Issuer.BankName, doc.Issuer.BankAddress]);
            rows.Add(["Account", doc.Issuer.AccountNumber, "IFSC", doc.Issuer.Ifsc]);
            rows.Add(["Billing email", doc.Issuer.Email1, doc.Issuer.Email2]);
        }
        if (!string.IsNullOrWhiteSpace(layout?.FooterNote)) rows.Add(["Note", layout.FooterNote]);
        rows.Add([layout?.InvoiceTotalLabel ?? "Invoice amount", doc.GrandTotal]);
        return rows;
    }

    internal static byte[] Create(List<Sheet> sheets) => ClientBillingRepository.PackWorkbook(
        sheets.Select(sheet => (sheet.Name, SheetXml(sheet))).ToArray(), Styles);

    private static string SheetXml(Sheet sheet)
    {
        XElement Cell(object? value, int i, int j)
        {
            var numeric = value is int or long or decimal or double;
            var bold = i < sheet.Header || i == sheet.Rows.Count - 1;
            return new XElement(Ns + "c", new XAttribute("r", ClientBillingRepository.Col(j + 1) + (i + 1)),
                new XAttribute("s", (bold ? 1 : 0) + (numeric ? 2 : 0)), new XAttribute("t", numeric ? "n" : "inlineStr"),
                numeric ? new XElement(Ns + "v", value) : new XElement(Ns + "is", new XElement(Ns + "t", value ?? "")));
        }
        var count = sheet.Rows.Max(r => r.Length);
        return new XElement(Ns + "worksheet",
            new XElement(Ns + "sheetViews", new XElement(Ns + "sheetView", new XAttribute("workbookViewId", 0),
                new XElement(Ns + "pane", new XAttribute("ySplit", sheet.Header), new XAttribute("topLeftCell", "A" + (sheet.Header + 1)),
                    new XAttribute("activePane", "bottomLeft"), new XAttribute("state", "frozen")))),
            new XElement(Ns + "cols", Enumerable.Range(1, count).Select(i => new XElement(Ns + "col",
                new XAttribute("min", i), new XAttribute("max", i), new XAttribute("customWidth", 1),
                new XAttribute("width", Math.Clamp(sheet.Rows.Max(row => row.ElementAtOrDefault(i - 1)?.ToString()?.Length ?? 0) + 3, 16, 65))))),
            new XElement(Ns + "sheetData", sheet.Rows.Select((row, i) => new XElement(Ns + "row",
                new XAttribute("r", i + 1), row.Select((v, j) => Cell(v, i, j)))))).ToString(SaveOptions.DisableFormatting);
    }
}
