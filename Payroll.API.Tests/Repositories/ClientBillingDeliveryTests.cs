using System.IO.Compression;
using System.Xml.Linq;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;
using static Payroll.API.Repositories.ReportingRepository;

namespace Payroll.API.Tests.Repositories;

public class ClientBillingDeliveryTests
{
    private static readonly BillingReportLocation[] Sites =
    [
        new(1, "Site A", true) { State = "Assam" },
        new(2, "Site B", true) { State = "Assam" },
        new(3, "HQ", true) { State = "Delhi" },
    ];

    private static BillingContact Contact(string key, string to) => new(key, "SPOC", "", to + "@example.org", []);

    [Fact]
    public void Routing_respects_the_issued_scope_and_never_guesses_a_multi_site_recipient()
    {
        var state = Contact("state:Assam", "state");
        var site = Contact("location:1", "site");
        var region = Contact("region:1", "region");
        var office = Contact("office", "office");
        Assert.Equal(state, ResolveContact(new(1, [state]), Sites, 1, [1, 2], null));
        Assert.Equal(site, ResolveContact(new(1, [site, state]), Sites, 1, [1], null));
        Assert.Equal(region, ResolveContact(new(1, [office, region, site, state]), Sites, 1, [1, 2], null));
        Assert.Equal(office, ResolveContact(new(1, [office, state]), Sites, null, [1, 2, 3], null, true));
        Assert.Equal("", ResolveContact(new(1, [office]), Sites, 1, [1, 2], null).Email);
        Assert.Equal("old@example.org", ResolveContact(new(1, []), Sites, 1, [1, 2], "old@example.org").Email);
        Assert.Throws<InvalidOperationException>(() => ResolveContact(new(1, [site, state]), Sites, 1, [1, 2], null));
        Assert.Throws<InvalidOperationException>(() => ResolveContact(new(1, [state]), Sites, 1, [1, 3], "old@example.org"));
        Assert.Throws<InvalidOperationException>(() => ResolveContact(new(1, [state, state with { Scope = "location:2", Cc = ["copy@example.org"] }]), Sites, 1, [1, 2], null));
    }

    private static ClientInvoiceDocument Doc(int? id, string? region, decimal amount) =>
        new(5, "ABC", "2026-11", "GST/" + id, "2026-12-01",
            new("Issuer", "", "", "", "", "", "", "", "", "", "", ""),
            new() { RegionName = region, BillToName = "Client" }, [], 1, 10, amount, [], amount, [], amount, null)
        { RegionId = id };

    private static ReportResult Report() => new()
    {
        Columns = ["Employee Code", "Employee Name", "Billing Region", "Invoice", "UAN", "Account No.", "IFSC", "ESIC"],
        Rows = [
            new() { ["Employee Code"] = "0001", ["Employee Name"] = "=test&<", ["Billing Region"] = "A & B", ["Invoice"] = 80.25m, ["UAN"] = "sensitive-uan" },
            new() { ["Employee Code"] = "0001", ["Employee Name"] = "=test&<", ["Billing Region"] = "Delhi", ["Invoice"] = 19.75m, ["Account No."] = "sensitive-bank" }
        ]
    };

    [Fact]
    public void Consolidated_workbook_keeps_split_rows_and_adds_one_sheet_per_invoice_without_leaking_identifiers()
    {
        ClientInvoiceDocument[] invoices = [Doc(1, "A & B", 80.25m), Doc(3, "Delhi", 19.75m)];
        var sheets = BillingEmailWorkbook.Sheets(Report(), invoices, false);
        Assert.Equal(4, sheets.Count);
        Assert.Equal(100m, sheets[0].Rows[^1][3]);
        Assert.Equal(100m, sheets[1].Rows[^1][4]);
        using var archive = new ZipArchive(new MemoryStream(BillingEmailWorkbook.Create(sheets)));
        XDocument Read(string path)
        {
            using var stream = archive.GetEntry(path)!.Open();
            return XDocument.Load(stream);
        }
        XNamespace ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        Assert.Equal(4, Read("xl/workbook.xml").Descendants(ns + "sheet").Count());
        var report = Read("xl/worksheets/sheet1.xml");
        Assert.Empty(report.Descendants(ns + "f"));
        Assert.Equal(2, report.Descendants(ns + "t").Count(t => t.Value == "0001"));
        Assert.Contains(report.Descendants(ns + "t"), t => t.Value == "=test&<");
        Assert.Contains(report.Descendants(ns + "v"), v => v.Value == "80.25");
        Assert.DoesNotContain("sensitive", report.ToString());
        Assert.Equal("sensitive-uan", BillingEmailWorkbook.Sheets(Report(), invoices, true)[0].Rows[2][4]);
    }

    [Fact]
    public void Workbook_requires_matching_totals_regions_and_clients_even_when_the_grand_total_agrees()
    {
        var report = Report();
        var first = Doc(1, "A & B", 80.25m);
        var second = Doc(3, "Delhi", 19.75m);
        Assert.Throws<InvalidOperationException>(() => BillingEmailWorkbook.Sheets(report, [first], false));
        Assert.Throws<InvalidOperationException>(() => BillingEmailWorkbook.Sheets(report, [first with { GrandTotal = 81 }, second with { GrandTotal = 19 }], false));
        Assert.Throws<InvalidOperationException>(() => BillingEmailWorkbook.Sheets(report, [first, second with { ClientId = 2 }], false));
        report.Rows.RemoveAt(1);
        Assert.Equal(2, BillingEmailWorkbook.Sheets(report, [first], false).Count);
        report.Rows[0].Remove("Billing Region");
        report.Columns.Remove("Billing Region");
        Assert.Equal(2, BillingEmailWorkbook.Sheets(report, [Doc(null, null, 80.25m)], false).Count);
        report.BillingIssues = ["Incomplete allocation"];
        Assert.Throws<InvalidOperationException>(() => BillingEmailWorkbook.Sheets(report, [Doc(null, null, 80.25m)], false));
    }

    [Fact]
    public void A_different_approved_run_cannot_be_mailed_even_for_the_same_invoice_total()
    {
        Dictionary<int, int[]> original = new() { [7] = [4, 6], [9] = [8] };
        VerifyMailSources(original, new() { [9] = [8], [7] = [6, 4] });
        Assert.Throws<InvalidOperationException>(() => VerifyMailSources(original, new() { [7] = [4, 6], [9] = [9] }));
        Assert.Throws<InvalidOperationException>(() => VerifyMailSources(original, new() { [7] = [4, 6] }));
    }

    [Fact]
    public void Review_shows_every_split_location_once_without_modifying_the_pay()
    {
        var employee = new PayRunEmployee { NetPay = 27654.32m, PayableDays = 28 };
        PayRunRepository.SetReviewLocations(employee, [(3, "HQ", "Delhi"), (2, "B", "Assam"), (1, "A", " Assam "), (1, "A", "Assam")]);
        Assert.Equal("A / B / HQ", employee.WorkLocationName);
        Assert.Equal("Assam / Delhi", employee.WorkState);
        Assert.Equal(27654.32m, employee.NetPay);
        Assert.Equal(28, employee.PayableDays);
    }
}
