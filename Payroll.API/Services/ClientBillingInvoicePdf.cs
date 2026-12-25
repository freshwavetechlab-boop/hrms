using System.Globalization;
using Payroll.API.Models;
using PdfSharp.Drawing;
using PdfSharp.Pdf;

namespace Payroll.API.Services;

public static class ClientBillingInvoicePdf
{
    private sealed record Cell(string Text, int Span = 1, bool Bold = false, bool Right = false);
    private static readonly CultureInfo Culture = CultureInfo.GetCultureInfo("en-IN");
    private static Cell Money(decimal value) => new(value.ToString("N2", Culture), Right: true);
    private static Cell Units(decimal value) => new(value.ToString("#,##0.####", Culture), Right: true);
    private static string DateLabel(string? value, string inputFormat, string outputFormat) =>
        DateTime.TryParseExact(value, inputFormat, CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)
            ? date.ToString(outputFormat, CultureInfo.InvariantCulture) : value ?? "";

    // The issued document already contains the rounded figures and the authorized seal choice.
    public static byte[] Render(ClientInvoiceDocument invoice)
    {
        DocumentFontResolver.EnsureInitialized();
        using var pdf = new PdfDocument();
        pdf.Info.Title = $"Invoice {invoice.InvoiceNumber}";
        pdf.Info.Author = invoice.Issuer.Name;
        const double margin = 28, padding = 4;
        double[] columnEdges = [0, 140, 232, 313, 421, 539];
        var regular = new XFont("LayoutSans", 10);
        var bold = new XFont("LayoutSans", 10, XFontStyleEx.Bold);
        var title = new XFont("LayoutSans", 15, XFontStyleEx.Bold);
        var border = new XPen(XColor.FromArgb(105, 113, 121), .5);
        var highlight = new XSolidBrush(XColor.FromArgb(240, 243, 245));
        var sealUrl = invoice.SealDataUrl;
        using var sealStream = sealUrl == null ? null
            : new MemoryStream(Convert.FromBase64String(sealUrl[(sealUrl.IndexOf(',') + 1)..]));
        using var seal = sealStream == null ? null : XImage.FromStream(sealStream);

        XGraphics? graphics = null;
        double y = 0, bottom = 0;
        void BeginPage()
        {
            graphics?.Dispose();
            var page = pdf.AddPage();
            page.Size = PdfSharp.PageSize.A4;
            graphics = XGraphics.FromPdfPage(page);
            y = margin;
            bottom = page.Height.Point - margin;
        }

        void Row(Cell[] cells, bool shaded = false, bool centered = false, bool heading = false,
            bool signature = false, Cell[]? repeatHeader = null)
        {
            var column = 0;
            var lines = cells.Select(cell =>
            {
                var width = columnEdges[column + cell.Span] - columnEdges[column];
                column += cell.Span;
                var font = heading ? title : cell.Bold ? bold : regular;
                return (cell, width, font, wrapped: ExcelPayslipPdfService.Wrap(graphics!, cell.Text, font, width - 2 * padding));
            }).ToArray();
            var lineHeight = lines.Max(c => c.font.Size) + 2;
            var lineCount = lines.Max(c => c.wrapped.Count);
            var fullHeight = Math.Max(signature ? 58 : 0, lineCount * lineHeight + 2 * padding);
            if (y > margin && y + fullHeight > bottom)
            {
                BeginPage();
                if (repeatHeader != null) Row(repeatHeader, shaded: true);
            }
            var offset = 0;
            while (offset < lineCount)
            {
                var count = Math.Min(lineCount - offset, Math.Max(1, (int)((bottom - y - 2 * padding) / lineHeight)));
                var height = Math.Max(signature ? 58 : 0, count * lineHeight + 2 * padding);
                var x = margin;
                foreach (var (cell, width, font, wrapped) in lines)
                {
                    graphics!.DrawRectangle(border, shaded ? highlight : XBrushes.White, x, y, width, height);
                    if (signature && cell.Span == 3 && seal != null)
                    {
                        var scale = Math.Min((width - 2 * padding) / seal.PixelWidth, (height - 2 * padding) / seal.PixelHeight);
                        var w = seal.PixelWidth * scale;
                        var h = seal.PixelHeight * scale;
                        graphics.DrawImage(seal, x + (width - w) / 2, y + (height - h) / 2, w, h);
                    }
                    var visible = Math.Clamp(wrapped.Count - offset, 0, count);
                    var lineY = y + (height - visible * lineHeight) / 2;
                    var align = centered ? XStringFormats.TopCenter : cell.Right ? XStringFormats.TopRight : XStringFormats.TopLeft;
                    for (var i = 0; i < visible; i++)
                    {
                        graphics.DrawString(wrapped[offset + i], font, XBrushes.Black, new XRect(x + padding, lineY, width - 2 * padding, lineHeight), align);
                        lineY += lineHeight;
                    }
                    x += width;
                }
                y += height;
                offset += count;
                if (offset < lineCount)
                {
                    BeginPage();
                    if (repeatHeader != null) Row(repeatHeader, shaded: true);
                }
            }
        }

        void Pair(string a, string b, string c, string d) =>
            Row([new(a, Bold: true), new(b, 2), new(c, Bold: true), new(d)]);
        void Amount(string label, decimal value, bool total = false) =>
            Row([new(label, 4, true), Money(value) with { Bold = total }], shaded: total);

        var issuer = invoice.Issuer;
        var template = invoice.Template;
        var custom = template.Layout;
        var amounts = custom == null ? null : invoice.LayoutAmounts;
        try
        {
            BeginPage();
            if (custom != null) Row([new("Tax invoice", 5, true)], shaded: true, centered: true);
            Row([new(issuer.Name, 5)], centered: true, heading: true);
            Row([new($"Registered office: {issuer.Address}", 5)], centered: true);
            Pair("GSTIN", issuer.Gstin, "PAN", issuer.Pan);
            Pair("State", issuer.State, "State code", issuer.StateCode);
            Pair("Bill to", template.BillToName, "Month", DateLabel(invoice.Month + "-01", "yyyy-MM-dd", "MMM-yy"));
            Pair("Billing address", template.BillToAddress, "Invoice no.", invoice.InvoiceNumber);
            Pair("Place of supply / services", template.PlaceOfSupply, "Invoice date", DateLabel(invoice.InvoiceDate, "yyyy-MM-dd", "dd.MM.yyyy"));
            Pair("Client GSTIN", template.Gstin, "LOA no.", template.LoaNumber);
            Pair("Service description", template.ServiceDescription, "Work order date", DateLabel(template.WorkOrderDate, "yyyy-MM-dd", "dd.MM.yyyy"));
            Row([new("SAC code", Bold: true), new(template.Sac, 4)]);

            if (custom?.ShowEmployeeBreakdown != false)
            {
                Cell[] header = [new("Designation", Bold: true), new(Label(template.WageRateLabel, "Rate"), Bold: true),
                    new("Manpower", Bold: true), new("Attendance", Bold: true), new("Amount", Bold: true)];
                Row(header, shaded: true);
                foreach (var group in invoice.Groups)
                    Row([new(group.Designation), group.Rate is decimal rate ? Money(rate) : new(""), Units(group.Manpower),
                        Units(group.Attendance), Money(group.Amount)], repeatHeader: header);
                Row([new(Label(custom?.WageLabel, "Total"), 2, true), Units(invoice.Manpower), Units(invoice.Attendance), Money(invoice.WageTotal)], shaded: true);
            }
            else Amount(Label(custom.WageLabel, "Total wages"), amounts?.Wages ?? invoice.WageTotal, true);
            foreach (var charge in amounts?.Charges ?? invoice.Charges) Amount(charge.Label, charge.Amount);
            if (amounts is { ServiceCharges.Count: > 0 })
            {
                Amount(Label(custom?.BaseTotalLabel, "Total before service charge"), amounts.BaseTotal, true);
                foreach (var charge in amounts.ServiceCharges) Amount(charge.Label, charge.Amount);
            }
            Amount(Label(custom?.TaxableTotalLabel, custom == null ? "Subtotal" : "Taxable value"), invoice.Subtotal, true);
            foreach (var tax in invoice.Taxes) Amount(tax.Label, tax.Amount);
            Amount(Label(custom?.InvoiceTotalLabel, custom == null ? "Gross total" : "Invoice amount"), invoice.GrandTotal, true);
            if (custom?.ShowAmountInWords == true && amounts?.AmountInWords is { Length: > 0 } words)
                Row([new("Amount in words", Bold: true), new(words, 4)]);
            if (custom?.ShowPaymentDetails != false)
            {
                Row([new("Payment instructions", 5, true)], shaded: true);
                Pair("NEFT / Transfer", issuer.BankName, "IFSC code", issuer.Ifsc);
                Pair("Bank address", issuer.BankAddress, "Account no.", issuer.AccountNumber);
                var emails = string.Join("\n", new[] { issuer.Email1, issuer.Email2 }.Where(email => !string.IsNullOrWhiteSpace(email)));
                if (emails.Length > 0) Row([new("Billing email", Bold: true), new(emails, 4)]);
            }
            if (custom?.FooterNote is { Length: > 0 } note) Row([new(note, 5)]);
            Row([new("For and on behalf of", 2), new(issuer.Name, 3, true)]);
            Row([new("Authorized signatory", 2, true), new("", 3)], signature: true);
        }
        finally { graphics?.Dispose(); }
        using var output = new MemoryStream();
        pdf.Save(output, false);
        return output.ToArray();
    }

    private static string Label(string? value, string fallback) => string.IsNullOrWhiteSpace(value) ? fallback : value;
}
