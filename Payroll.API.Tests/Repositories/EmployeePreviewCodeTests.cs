using Payroll.API.Repositories;
using Payroll.API.Models;

namespace Payroll.API.Tests.Repositories;

public sealed class EmployeePreviewCodeTests
{
    [Theory]
    [InlineData("syn", "", "", "", "SYN00001")]
    [InlineData("other", "syn008", "SYN009", "SYN00011", "SYN00012")]
    [InlineData("syn", "ABC001", "DEF002", "", "SYN00001")]
    [InlineData("syn", "SYN9999999999999999", "", "", "SYN10000000000000000")]
    public void DirectImportUsesPreviewNumberingAndPreservesSuppliedCodes(
        string prefix, string first, string second, string third, string expected)
    {
        List<List<string>> data = [["Employee Code", "First Name"], ["", "New Person"]];
        foreach (var code in new[] { first, second, third }.Where(value => value.Length > 0))
            data.Add([code, $"Person{data.Count}"]);
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = data });
        var original = data.Skip(2).Select(row => row[0]).ToArray();
        var reviews = EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", []);
        EmployeeRepository.ApplyGeneratedEmployeeCodes(workbook, reviews, [], prefix);
        Assert.Equal(expected, data[1][0]);
        Assert.Equal(expected, reviews[0].ProposedEmployeeCode);
        Assert.Equal(original, data.Skip(2).Select(row => row[0]));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void MixedWorkbookKeepsExistingCodesAndAllocatesTheMissingOnes(bool fullName)
    {
        var employees = Enumerable.Range(1, 200).Select(id => new Employee
        {
            Id = id, EmployeeCode = $"SYN{id:000}", FirstName = $"Current{id}", LastName = "Person"
        }).ToArray();
        List<List<string>> sheet = [fullName
            ? ["Employee ID", "Employee Code", "Employee Name"]
            : ["Employee ID", "Employee Code", "First Name", "Last Name"]];
        for (var i = 1; i <= 400; i++)
        {
            var identity = i <= 200 ? i.ToString() : "";
            var code = i == 201 ? "SYN450" : "";
            var firstName = i <= 200 ? $"Current{i}" : $"New{i}";
            sheet.Add(fullName ? [identity, code, $"{firstName} Person"] : [identity, code, firstName, "Person"]);
        }
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = sheet });
        EmployeeRepository.PrepareBasicEmployeeHeaders(workbook);
        var rows = EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", employees, allowDuplicateRowChoice: true);
        EmployeeRepository.ApplyGeneratedEmployeeCodes(workbook, rows, employees, "SYN");

        Assert.Equal(400, rows.Count);
        Assert.All(rows, row => Assert.Empty(row.BlockingReasons));
        Assert.Equal(employees.Select(employee => employee.EmployeeCode), rows.Take(200).Select(row => row.MatchedEmployeeCode));
        Assert.Equal("SYN450", rows[200].ProposedEmployeeCode);
        Assert.Equal(Enumerable.Range(451, 199).Select(i => $"SYN{i}"), rows.Skip(201).Select(row => row.ProposedEmployeeCode));

        var review = new EmployeeImportPreflightResult(Guid.NewGuid(), rows.Count, true, false, rows, DateTime.UtcNow);
        var (prepared, error) = EmployeeRepository.ApplyImportReviewDecisions(workbook, review, null);
        Assert.Null(error);
        Assert.Equal("SYN001", prepared!.Sheets["Employees"][1][1]);
        Assert.Equal("SYN451", prepared.Sheets["Employees"][202][1]);
        Assert.Equal(200, prepared.ReviewedNewEmployeeCodes.Count);
    }

    [Fact]
    public void CodeReviewPreservesNameHintsWhileFullReviewStillChecksSalary()
    {
        var employees = new Employee[] { new() { Id = 1, EmployeeCode = "SYN001", FirstName = "Existing", LastName = "Person" } };
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = [
            ["Employee Name", "Employee Code", "Annual CTC"],
            ["Existing Person", "", ""],
            ["New Person", "", "invalid"]
        ] });
        EmployeeRepository.PrepareBasicEmployeeHeaders(workbook);
        var codeReview = EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", employees,
            includeFieldChanges: false, allowDuplicateRowChoice: true, includeCodeSuggestions: true);
        Assert.Equal("SYN001", Assert.Single(codeReview[0].CodeSuggestions!).EmployeeCode);
        Assert.False(codeReview[0].CanGenerateEmployeeCode);
        Assert.True(codeReview[1].CanGenerateEmployeeCode);
        var fullReview = EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", employees);
        Assert.False(fullReview[1].CanGenerateEmployeeCode);
        Assert.NotEmpty(fullReview[1].BlockingReasons);
    }

    [Fact]
    public void OnlyAnUnmatchedBlankCodeWithoutConflictsCanBeGenerated()
    {
        var workbook = new EmployeeImportWorkbook(new()
        {
            ["Employees"] = [
                ["Employee Code", "First Name", "Work Email", "Employee ID"],
                ["", "New", "new@example.test", ""],
                ["EX12", "Supplied", "", ""],
                ["", "Matched", "existing@example.test", ""],
                ["", "Duplicate", "same@example.test", ""],
                ["", "Duplicate again", "same@example.test", ""],
                ["", "Bad ID", "", "unknown"]
            ]
        });
        var employees = new Payroll.API.Models.Employee[] { new() { Id = 321, EmployeeCode = "EX321", WorkEmail = "existing@example.test", FirstName = "Matched" } };
        var rows = EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", employees);
        Assert.True(rows[0].CanGenerateEmployeeCode);
        Assert.All(rows.Skip(1), row => Assert.False(row.CanGenerateEmployeeCode));
        Assert.Equal("EX321", rows[2].MatchedEmployeeCode);
        Assert.False(EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "update", employees)[0].CanGenerateEmployeeCode);
    }

    [Fact]
    public void BlankCodeShowsUpToThreeMaskedNameHintsWithoutSelectingAnEmployee()
    {
        var employees = Enumerable.Range(1, 4).Select(id => new Employee
        {
            Id = id, ClientId = 11, EmployeeCode = $"SYN{id:000}", FirstName = "Example", LastName = "Person",
            PersonalDetails = new() { Mobile = "9876543210" }, PaymentDetails = new() { BankAccountNo = "123456789012" }
        }).ToArray();
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = [
            ["Employee Code", "First Name", "Last Name"], ["", " EXAMPLE ", "Person"]
        ] });

        var row = Assert.Single(EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "update", employees));
        Assert.Equal("NameOnlyMatch", row.MatchStatus);
        Assert.Null(row.MatchedEmployeeId);
        Assert.Null(row.MatchedEmployeeCode);
        Assert.Empty(row.CandidateEmployees!);
        Assert.False(row.CanResolveConflict);
        Assert.False(row.CanGenerateEmployeeCode);
        Assert.Equal(new[] { "SYN001", "SYN002", "SYN003" }, row.CodeSuggestions!.Select(item => item.EmployeeCode));
        Assert.All(row.CodeSuggestions!, suggestion => {
            Assert.Equal("Example Person", suggestion.EmployeeName);
            Assert.Equal("98••••3210", suggestion.Mobile);
            Assert.Equal("••••9012", suggestion.BankAccountNo);
            Assert.Single(suggestion.MatchReasons);
            Assert.Contains("verify details", suggestion.MatchReasons[0]);
        });
        Assert.All(employees, employee => {
            Assert.Equal("9876543210", employee.PersonalDetails.Mobile);
            Assert.Equal("123456789012", employee.PaymentDetails.BankAccountNo);
        });
        // A name hint cannot silently become a new generated identity on reupload.
        var upsert = Assert.Single(EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", employees));
        Assert.Equal("NameOnlyMatch", upsert.MatchStatus);
        Assert.False(upsert.CanGenerateEmployeeCode);
        Assert.Null(upsert.MatchedEmployeeId);
    }

    [Fact]
    public void StrongConflictingIdentitiesComeBeforeNameHintsAndRemainUnresolved()
    {
        Employee[] employees = [
            new() { Id = 1, ClientId = 11, EmployeeCode = "SYN100", FirstName = "Mobile", LastName = "Match", PersonalDetails = new() { Mobile = "9912345678" } },
            new() { Id = 2, ClientId = 11, EmployeeCode = "SYN200", FirstName = "Account", LastName = "Match", PaymentDetails = new() { BankAccountNo = "123456789012" } },
            new() { Id = 3, ClientId = 11, EmployeeCode = "SYN001", FirstName = "Example", LastName = "Person" }
        ];
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = [
            ["Employee Code", "First Name", "Last Name", "Mobile", "Bank Account No"],
            ["", "Example", "Person", "9912345678", "123456789012"]
        ] });

        var row = Assert.Single(EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "upsert", employees));
        Assert.Equal("IdentityConflict", row.MatchStatus);
        Assert.Null(row.MatchedEmployeeId);
        Assert.False(row.CanGenerateEmployeeCode);
        Assert.Equal(new[] { 1, 2 }, row.CandidateEmployees!.Select(candidate => candidate.EmployeeId));
        Assert.Equal(new[] { 1, 2, 3 }, row.CodeSuggestions!.Select(suggestion => suggestion.EmployeeId));
        Assert.Contains("Exact Mobile", row.CodeSuggestions![0].MatchReasons);
        Assert.Contains("Exact Bank Account", row.CodeSuggestions![1].MatchReasons);
        Assert.Contains(row.BlockingReasons, reason => reason.Contains("Identifiers point to different employees"));
        Assert.DoesNotContain(row.IdentityEvidence!.SelectMany(evidence => evidence.Candidates), candidate => candidate.EmployeeId == 3);
    }

    [Fact]
    public void SuppliedCodesAndIdentityOnlyWorkflowsDoNotExposePreviewHints()
    {
        Employee[] employees = [new() { Id = 1, EmployeeCode = "SYN001", FirstName = "Example", LastName = "Person" }];
        var workbook = new EmployeeImportWorkbook(new() { ["Employees"] = [
            ["Employee Code", "First Name", "Last Name"], ["SYN001", "Example", "Person"], ["", "Example", "Person"]
        ] });
        var rows = EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "update", employees);
        Assert.Null(rows[0].CodeSuggestions);
        Assert.NotEmpty(rows[1].CodeSuggestions!);
        Assert.All(EmployeeRepository.BuildImportIdentityPreflightRows(workbook, "update", employees, includeFieldChanges: false), row => Assert.Null(row.CodeSuggestions));
    }
}
