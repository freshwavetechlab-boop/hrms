using Payroll.API.Models;
using Payroll.API.Repositories;
using static Payroll.API.Repositories.EmployeeRepository;

namespace Payroll.API.Tests.Repositories;

public sealed class EmployeeImportValidationTests
{
    private static List<EmployeeImportPreflightRow> Review(List<List<string>> rows, Employee[]? employees = null,
        ImportMasterValue[]? drops = null, ImportLocation[]? locations = null)
    {
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = rows });
        PrepareBasicEmployeeHeaders(workbook);
        var reviews = BuildImportIdentityPreflightRows(workbook, "upsert", employees ?? [], allowDuplicateRowChoice: true);
        CheckEmployeeUploadRows(rows, employees ?? [], reviews, drops ?? [], locations ?? [], "upsert");
        FinalizeImportDuplicateGroups(reviews);
        return reviews;
    }

    [Fact]
    public void InactiveMastersAreRowIssuesAndReviewedSkipKeepsTheOther399WithOriginalNumbers()
    {
        List<List<string>> rows = [["Employee Code", "First Name", "Designation", "Department", "Employee Grade", "Employee Type", "Skill Category"]];
        rows.AddRange(Enumerable.Range(1, 400).Select(i => new List<string> { $"SYN{i}", $"Person{i}", "New Role", "Services", "G1", "FT", "Skilled" }));
        rows[19] = ["SYN19", "Example", "Old Role", "Archive", "G0", "Ended", "Old Skill"];
        var reviews = Review(rows, drops: [
            new("Designation", "old role", false), new("Department", "Archive", false),
            new("Employee Grade", "G0", false), new("Employment Type", "Ended", false),
            new("Employee Category", "Old Skill", false), new("Department", "Services", true), new("Department", "Services", false)
        ]);
        var bad = Assert.Single(reviews.Where(x => x.BlockingReasons.Count > 0));
        Assert.Equal(20, bad.RowNumber);
        Assert.Equal("Example", bad.ImportedEmployeeName);
        Assert.Equal(5, bad.BlockingReasons.Count);
        Assert.All(bad.BlockingReasons, reason => Assert.Contains("inactive", reason));
        Assert.Null(bad.ClearableColumns);
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = rows });
        var result = new EmployeeImportPreflightResult(Guid.NewGuid(), 400, true, true, reviews, DateTime.UtcNow);
        var (prepared, error) = ApplyImportReviewDecisions(workbook, result, """[{"sheet":"Employees","rowNumber":20,"action":"skip"}]""");
        Assert.Null(error);
        Assert.Equal(400, prepared!.Sheets["Employees"].Count);
        Assert.Equal("SYN20", prepared.Sheets["Employees"][19][0]);
        Assert.Equal(21, prepared.SourceRowNumbers![19]);
        Assert.Equal(401, prepared.SourceRowNumbers[^1]);
        Assert.Equal("Old Role", rows[19][2]);
    }

    [Theory]
    [InlineData("UAN", "123456789012", "1234-5678-9012")]
    [InlineData("ESIC Number", "1234567890", "12345 67890")]
    [InlineData("PAN", "ABCDE1234Z", "abcde1234z")]
    [InlineData("Aadhaar", "234567890123", "2345 6789 0123")]
    [InlineData("Mobile No", "9876543210", "+91 9876543210")]
    [InlineData("Account No", "00123456789", "00123456789")]
    [InlineData("Email", "example@example.test", "EXAMPLE@example.test")]
    public void DuplicateIdentifiersAreClearableOnBothRowsOnly(string field, string left, string right)
    {
        List<List<string>> rows = [["Employee Code", "First Name", field, "IFSC Code"],
            ["S1", "One", left, "ABCD0123456"], ["S2", "Two", right, "ABCD0123456"], ["S3", "Three", "", "ABCD0123456"]];
        var results = Review(rows);
        Assert.All(results.Take(2), r => { Assert.Equal(new[] { 2 }, r.ClearableColumns); Assert.NotEmpty(r.BlockingReasons); });
        Assert.Empty(results[2].BlockingReasons);
        Assert.Null(results[2].ClearableColumns);
        Assert.Equal(left, rows[1][2]);
        Assert.Equal(right, rows[2][2]);
        rows[1][2] = rows[2][2] = "";
        Assert.All(Review(rows), r => Assert.Empty(r.BlockingReasons));
    }

    [Fact]
    public void BadFormatsCanBeClearedEvenWithoutADuplicateAndKeysAreProtected()
    {
        List<List<string>> rows = [["Employee Code", "First Name", "PAN", "Aadhaar", "Mobile", "IFSC Code", "UAN", "ESIC", "Account No", "Email", "DOB", "Gender", "Payment Mode"],
            [new string('Z', 51), new string('A', 101), "BAD", "012345678912", "mobile", "BAD", "12", "98", "4.3E+8", "bad", "31/02/2026", "unknown", "bad"]];
        var review = Assert.Single(Review(rows));
        Assert.Equal(Enumerable.Range(2, 11), review.ClearableColumns);
        Assert.Contains(review.BlockingReasons, s => s.Contains("50 characters"));
        Assert.Contains(review.BlockingReasons, s => s.Contains("100 characters"));
    }

    [Fact]
    public void AFormattingMistakeDoesNotCauseAValidValueOnAnotherRowToBeCleared()
    {
        var review = Review([["Employee Code", "First Name", "Mobile", "UAN"],
            ["S1", "One", "x9876543210", "x123456789012"], ["S2", "Two", "9876543210", "123456789012"]]);
        Assert.Equal(new[] { 2, 3 }, review[0].ClearableColumns);
        Assert.Null(review[1].ClearableColumns);
    }

    [Fact]
    public void SavedUanAndEsicAreCheckedAgainstOtherEmployeesAndNeverRemovedFromTheirOwner()
    {
        var owner = new Employee { Id = 10, EmployeeCode = "S1", FirstName = "One",
            PersonalDetails = new() { UanNumber = "123456789012", EsicNumber = "1234567890" } };
        var results = Review([["Employee Code", "First Name", "UAN", "ESIC"],
            ["S2", "Other", "123456789012", "1234567890"]], [owner]);
        Assert.Equal(new[] { 2, 3 }, results[0].ClearableColumns);
        Assert.All(results[0].BlockingReasons, reason => Assert.Contains("S1", reason));
        Assert.Empty(Review([["Employee Code", "First Name", "UAN", "ESIC"], ["S1", "One", "123456789012", "1234567890"]], [owner])[0].BlockingReasons);
    }

    [Fact]
    public void MismatchedLocationClearsOnlyIdAndRechecksName()
    {
        ImportLocation[] locations = [new(5, "Central", true), new(6, "South", true), new(7, "Closed", false), new(8, "South", true)];
        List<List<string>> rows = [["Employee Code", "First Name", "Work Location Id", "Work Location"],
            ["S1", "One", "6", "Central"], ["S2", "Two", "", "Closed"], ["S3", "Three", "", "South"],
            ["S4", "Four", "6", "South"], ["S5", "Five", "", "New location"]];
        var result = Review(rows, locations: locations);
        Assert.Equal(new[] { 2 }, result[0].ClearableColumns);
        Assert.Contains(result[1].BlockingReasons, reason => reason.Contains("inactive"));
        Assert.Contains(result[2].BlockingReasons, reason => reason.Contains("More than one"));
        Assert.All(result.Skip(3), row => Assert.Empty(row.BlockingReasons));
        rows[1][2] = "";
        Assert.Empty(Review(rows, locations: locations)[0].BlockingReasons);
        Assert.Equal("Central", rows[1][3]);
    }

    [Fact]
    public void ReportingLoopsAndInactiveManagersDoNotBlockUnrelatedRows()
    {
        List<List<string>> rows = [["Employee Code", "First Name", "Reporting Manager User Id"],
            ["S1", "One", "12"], ["S2", "Two", "11"], ["S3", "Three", "13"], ["S4", "Four", ""]];
        var people = Enumerable.Range(1, 4).Select(i => new Employee { Id = i, EmployeeCode = $"S{i}", FirstName = rows[i][1] }).ToArray();
        var results = Review(rows, people);
        CheckImportManagers(rows, results, [new(11, 1, "", true), new(12, 2, "", true), new(13, 3, "", false)], []);
        Assert.All(results.Take(3), row => Assert.Contains(row.BlockingReasons, reason => reason.Contains("Reporting Manager")));
        Assert.Equal(new[] { false, false, true, false }, results.Select(row => row.NeedsReportingManager));
        Assert.Empty(results.Last().BlockingReasons);
    }
}
