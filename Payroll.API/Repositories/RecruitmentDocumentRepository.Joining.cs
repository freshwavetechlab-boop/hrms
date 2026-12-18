using System.Globalization;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;
using Payroll.API.Services;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    internal const string RosterAcceptanceAction = "Candidate acceptance recorded";
    private const string RosterAnnualPayRequired = "Enter a positive annual CTC and release the updated offer before importing into Employee Master.";

    // Letter release, HR-recorded acceptance and explicit Employee Master import
    // are separate steps. Acceptance attests the exact letter, never a signature.
    public async Task<IReadOnlyList<RecruitmentJoiningCandidate>> GetRosterJoiningCandidatesAsync(int clientId, AuthUser user)
    {
        RosterJoiningReadAccess(user, clientId);
        await using var db = Db(); await db.OpenAsync(); await EnsureAsync(db);
        var locations = await RecruitmentAccessScope.WorkLocationsAsync(db, user, clientId);
        var rows = (await db.QueryAsync<RecruitmentDocumentRosterRow>(RosterJoiningRowsSql + """
 WHERE r.ClientId=@ClientId AND EXISTS (
    SELECT 1 FROM recruitment_document_roster_releases releaseRow WHERE releaseRow.ClientId=r.ClientId AND releaseRow.RosterId=r.Id)
 ORDER BY r.Id
""", new { ClientId = clientId })).ToList();
        await RecruitmentEmployeeMasterSync.ApplyAsync(db, rows, joiningProjection: true);
        rows = rows.Where(row => CanSeeLocation(user, row.WorkLocationId, locations)).ToList();
        if (rows.Count == 0) return [];
        var releases = (await ReadRosterOfferReleasesAsync(db, clientId, rows.Select(row => row.Id).ToArray(), []))
            .ToDictionary(release => release.RosterId);
        var audits = (await db.QueryAsync<RosterJoiningAudit>("SELECT RosterId,CreatedAt,CAST(NewValuesJson AS CHAR) Payload FROM recruitment_document_roster_audit WHERE ClientId=@ClientId AND RosterId IN @Ids AND Action=@Action ORDER BY Id", new { ClientId = clientId, Ids = rows.Select(row => row.Id).ToArray(), Action = RosterAcceptanceAction }))
            .ToLookup(audit => audit.RosterId);
        var clientName = await db.ExecuteScalarAsync<string>("SELECT Name FROM clients WHERE Id=@ClientId", new { ClientId = clientId }) ?? "";
        var annualizeRemuneration = AnnualizeRosterRemuneration(configuration, clientId);
        return rows.Where(row => releases.ContainsKey(row.Id)).Select(row =>
        {
            var release = releases[row.Id];
            var receipt = audits[row.Id].FirstOrDefault(audit => IsRosterAcceptanceForRelease(audit.Payload, release.Id, release.PdfHash, release.RevisionKey));
            var candidate = RosterJoiningProjection(row, clientName, release.Id, receipt is not null);
            if (receipt is not null) candidate.AcceptedAtUtc = DateTime.SpecifyKind(receipt.CreatedAt, DateTimeKind.Utc);
            candidate.ReleasedOfferPay = RosterOfferPay(release, annualizeRemuneration);
            if (candidate.ImportStatus == "Ready" && candidate.ReleasedOfferPay is not { Monthly: false, Amount: > 0 })
            {
                candidate.ImportStatus = "Review";
                candidate.Issue = RosterAnnualPayRequired;
            }
            return candidate;
        }).ToList();
    }

    public async Task<RecruitmentJoiningBatchResult> AcceptSelectedRosterOffersAsync(int clientId, IReadOnlyList<long> ids, AuthUser user)
    {
        IssueAccess(user, clientId);
        ValidateIds(ids.ToList());
        await using var db = Db(); await db.OpenAsync(); await EnsureAsync(db);
        var locations = await RecruitmentAccessScope.WorkLocationsAsync(db, user, clientId);
        if (!await db.ExecuteScalarAsync<bool>("SELECT EXISTS(SELECT 1 FROM clients WHERE Id=@ClientId AND IsActive=TRUE)", new { ClientId = clientId }))
            throw new InvalidOperationException("Select an active client before recording offer acceptance.");
        var result = new RecruitmentJoiningBatchResult();
        foreach (var id in ids)
        {
            var item = new RecruitmentJoiningItemResult { SourceType = "Roster", SourceId = id, RosterRowId = id, RowKey = "roster:" + id };
            result.Items.Add(item);
            await using var transaction = await db.BeginTransactionAsync();
            try
            {
                // Release/edit also lock the roster row, so a concurrent repeat
                // click cannot write a second acceptance event for this release.
                var row = await db.QuerySingleOrDefaultAsync<RecruitmentDocumentRosterRow>(RosterJoiningRowsSql + " WHERE r.Id=@Id AND r.ClientId=@ClientId FOR UPDATE", new { Id = id, ClientId = clientId }, transaction);
                if (row is not null) await RecruitmentEmployeeMasterSync.ApplyAsync(db, [row], transaction);
                if (row is null || !CanSeeLocation(user, row.WorkLocationId, locations))
                    throw new InvalidOperationException("The selected released letter is unavailable in your client or work locations.");
                item.CandidateName = row.CandidateName;
                item.EmployeeId = row.EmployeeId; item.EmployeeCode = row.EmployeeCode;
                if (row.ProfileStatus == "Archived") throw new InvalidOperationException("The linked candidate is archived. Review the candidate before recording acceptance.");
                var release = await db.QueryFirstOrDefaultAsync<RosterJoiningRelease>("SELECT Id,RosterId,PdfHash,RevisionKey,InputsHash FROM recruitment_document_roster_releases WHERE ClientId=@ClientId AND RosterId=@Id ORDER BY ReleasedAt DESC,Id DESC LIMIT 1 FOR UPDATE", new { Id = id, ClientId = clientId }, transaction)
                    ?? throw new InvalidOperationException("Release this offer letter before recording candidate acceptance.");
                var currentValues = ReadValues(row.ValuesJson);
                if (row.WorkLocationId is not > 0) throw new InvalidOperationException("Link a current work location and release the letter before recording acceptance.");
                ApplyLocationValues(currentValues, await ActiveLocationAsync(db, clientId, row.WorkLocationId.Value, transaction));
                var clientName = await db.ExecuteScalarAsync<string>("SELECT Name FROM clients WHERE Id=@Id", new { Id = clientId }, transaction) ?? "";
                var organizationName = await db.ExecuteScalarAsync<string>("SELECT Name FROM organizations ORDER BY Id LIMIT 1", transaction: transaction) ?? "";
                PrepareReleaseValues(row, currentValues, clientName, organizationName, row.OfferNumber);
                if (Hash(SerializeValues(currentValues)) != release.InputsHash) throw new InvalidOperationException("Release the corrected current details before recording acceptance. Earlier acceptance history is retained.");
                var payloads = await db.QueryAsync<string>("SELECT CAST(NewValuesJson AS CHAR) FROM recruitment_document_roster_audit WHERE RosterId=@Id AND ClientId=@ClientId AND Action=@Action", new { Id = id, ClientId = clientId, Action = RosterAcceptanceAction }, transaction);
                if (payloads.Any(payload => IsRosterAcceptanceForRelease(payload, release.Id, release.PdfHash, release.RevisionKey)))
                {
                    item.Status = "Already accepted"; item.Message = "Acceptance for this released letter was already recorded.";
                }
                else
                {
                    var receipt = JsonSerializer.Serialize(new { version = 1, releaseId = release.Id, release.PdfHash, release.RevisionKey, acceptedForJoining = true, source = "HR bulk confirmation" }, Json);
                    await db.ExecuteAsync("INSERT INTO recruitment_document_roster_audit(RosterId,ClientId,Action,NewValuesJson,ActorUserId) VALUES(@Id,@ClientId,@Action,@Receipt,@UserId)", new { Id = id, ClientId = clientId, Action = RosterAcceptanceAction, Receipt = receipt, UserId = user.Id }, transaction);
                    item.Status = "Accepted"; item.Message = "HR recorded candidate acceptance. Use Employees > Import selected from Talent Acquisition after joining.";
                }
                await transaction.CommitAsync();
            }
            catch (InvalidOperationException error)
            {
                await transaction.RollbackAsync(); item.Status = "Review"; item.Message = error.Message;
            }
        }
        return result;
    }

    public async Task<RecruitmentJoiningBatchResult> ImportSelectedRosterJoiningCandidatesAsync(int clientId, IReadOnlyList<long> ids, AuthUser user, bool importReleasedForEss = false)
    {
        RosterJoiningReadAccess(user, clientId);
        if (!user.Permissions.Any(permission => permission is "employees.manage" or "settings.manage")) throw new UnauthorizedAccessException();
        ValidateIds(ids.ToList());
        await using var db = Db(); await db.OpenAsync(); await EnsureAsync(db);
        await EmployeeRepository.PrepareRecruitmentSaveAsync(db);
        var locations = await RecruitmentAccessScope.WorkLocationsAsync(db, user, clientId);
        var result = new RecruitmentJoiningBatchResult();
        foreach (var id in ids)
        {
            var item = new RecruitmentJoiningItemResult { SourceType = "Roster", SourceId = id, RosterRowId = id, RowKey = "roster:" + id };
            result.Items.Add(item);
            await using var transaction = await db.BeginTransactionAsync();
            try
            {
                // The original release path uses this same client/row lock order.
                // Employee identity is re-read under it before any explicit hire.
                var client = await db.QuerySingleOrDefaultAsync<Client>("SELECT * FROM clients WHERE Id=@ClientId AND IsActive=TRUE FOR UPDATE", new { ClientId = clientId }, transaction)
                    ?? throw new InvalidOperationException("Select an active client before importing employees.");
                var row = await db.QuerySingleOrDefaultAsync<RecruitmentDocumentRosterRow>(RosterJoiningRowsSql + " WHERE r.Id=@Id AND r.ClientId=@ClientId FOR UPDATE", new { Id = id, ClientId = clientId }, transaction);
                if (row is not null) await RecruitmentEmployeeMasterSync.ApplyAsync(db, [row], transaction);
                if (row is null || !CanSeeLocation(user, row.WorkLocationId, locations)) throw new InvalidOperationException("The selected candidate is unavailable in your client or work locations.");
                item.CandidateName = row.CandidateName; item.EmployeeId = row.EmployeeId; item.EmployeeCode = row.EmployeeCode;
                if (row.EmployeeId is > 0 && !string.IsNullOrWhiteSpace(row.EmployeeCode))
                {
                    item.Status = "Already imported"; item.Message = "The candidate already has an Employee Master link. No employee details were changed.";
                    await transaction.CommitAsync(); continue;
                }
                if (row.ProfileStatus == "Archived") throw new InvalidOperationException("The linked candidate is archived. Review the candidate before importing.");
                var release = await db.QueryFirstOrDefaultAsync<RosterJoiningRelease>("SELECT Id,RosterId,PdfHash,RevisionKey,InputsHash FROM recruitment_document_roster_releases WHERE ClientId=@ClientId AND RosterId=@Id ORDER BY ReleasedAt DESC,Id DESC LIMIT 1 FOR UPDATE", new { Id = id, ClientId = clientId }, transaction)
                    ?? throw new InvalidOperationException("Release the offer letter and record candidate acceptance before importing.");
                var payloads = await db.QueryAsync<string>("SELECT CAST(NewValuesJson AS CHAR) FROM recruitment_document_roster_audit WHERE RosterId=@Id AND ClientId=@ClientId AND Action=@Action", new { Id = id, ClientId = clientId, Action = RosterAcceptanceAction }, transaction);
                if (!payloads.Any(payload => IsRosterAcceptanceForRelease(payload, release.Id, release.PdfHash, release.RevisionKey)))
                    throw new InvalidOperationException("Record candidate acceptance for the latest released offer before importing.");
                if (row.WorkLocationId is null or <= 0) throw new InvalidOperationException("Link the candidate's existing client work location before importing.");
                var location = await ActiveLocationAsync(db, clientId, row.WorkLocationId.Value, transaction);
                var organization = await db.QueryFirstOrDefaultAsync<Organization>("SELECT * FROM organizations ORDER BY Id LIMIT 1", transaction: transaction);
                var values = ReadValues(row.ValuesJson); ApplyLocationValues(values, location);
                PrepareReleaseValues(row, values, client.Name, organization?.Name ?? "", row.OfferNumber);
                if (Hash(SerializeValues(values)) != release.InputsHash)
                    throw new InvalidOperationException("Candidate or offer details changed after release. Release and confirm the updated letter before importing.");
                var offer = (await ReadRosterOfferReleasesAsync(db, clientId, [row.Id], [], transaction)).SingleOrDefault();
                if (offer is null || offer.Id != release.Id || ReadRosterOfferValues(offer) is not { } offerValues)
                    throw new InvalidOperationException("The released offer values could not be verified. Review and release the offer again before importing.");
                var annualize = AnnualizeRosterRemuneration(configuration, clientId);
                if (RosterOfferPay(offerValues, annualize, offer.ReleasedValuesJson is null) is not { Monthly: false, Amount: > 0 } pay)
                    throw new InvalidOperationException(RosterAnnualPayRequired);
                // Legacy badges can use audit history. Use it for payroll only
                // when its amount matches the inputs verified against the release.
                var issuedValues = offer.ReleasedValuesJson is null ? values : offerValues;
                var verifiedPay = RosterOfferPay(issuedValues, annualize, false);
                if (offer.ReleasedValuesJson is null && (verifiedPay is not { Monthly: false } || verifiedPay.Amount != pay.Amount))
                    throw new InvalidOperationException("The recorded CTC differs from the verified offer. Release the corrected offer before importing.");
                values["annualCtc"] = pay.Amount.ToString(CultureInfo.InvariantCulture);
                var current = await EmployeeRepository.ReadExcelPayrollIdentitySnapshotAsync(db, transaction, clientId);
                await LinkReleasedEmployeeAsync(db, transaction, row, values, issuedValues, location, current, user, row.OfferNumber, locations.Select(item => item.Id).ToHashSet(), client.Code, importReleasedForEss);
                item.EmployeeId = row.EmployeeId;
                item.EmployeeCode = await db.ExecuteScalarAsync<string>("SELECT EmployeeCode FROM employees WHERE Id=@Id AND ClientId=@ClientId", new { Id = row.EmployeeId, ClientId = clientId }, transaction) ?? "";
                item.Status = "Imported"; item.Message = "Candidate imported into Employee Master.";
                await transaction.CommitAsync();
            }
            catch (InvalidOperationException error)
            {
                await transaction.RollbackAsync(); item.Status = "Review"; item.Message = error.Message;
            }
            catch (MySqlException error) when (error.Number is 1062 or 1452)
            {
                await transaction.RollbackAsync(); item.Status = "Review";
                item.Message = "The employee identity or required configuration conflicts with an existing record. Review this candidate before importing.";
            }
        }
        return result;
    }

    private static void RosterJoiningReadAccess(AuthUser user, int clientId)
    {
        if (user.Id <= 0 || !user.IsActive || user.MustChangePassword || clientId <= 0 || !SelectedClientAccess.Allows(user, clientId)
            || user.ClientId.HasValue && user.ClientId != clientId
            || !(RecruitmentPermissions.Has(user, "recruitment.candidate.manage", "recruitment.offer.manage", "recruitment.offer.issue")
                 || user.Permissions.Contains("employees.manage", StringComparer.OrdinalIgnoreCase) || user.Permissions.Contains("settings.manage", StringComparer.OrdinalIgnoreCase)))
            throw new UnauthorizedAccessException("The joining list is outside your permitted client scope.");
    }

    internal static bool IsRosterAcceptanceForRelease(string payload, long releaseId, string pdfHash, string revisionKey)
    {
        if (releaseId <= 0 || pdfHash.Length != 64 || revisionKey.Length != 64) return false;
        try
        {
            using var document = JsonDocument.Parse(payload);
            var root = document.RootElement;
            return root.ValueKind == JsonValueKind.Object
                && root.TryGetProperty("version", out var version) && version.ValueKind == JsonValueKind.Number && version.TryGetInt32(out var value) && value == 1
                && root.TryGetProperty("releaseId", out var release) && release.ValueKind == JsonValueKind.Number && release.TryGetInt64(out var id) && id == releaseId
                && root.TryGetProperty("pdfHash", out var pdf) && pdf.ValueKind == JsonValueKind.String && pdf.GetString() == pdfHash
                && root.TryGetProperty("revisionKey", out var revision) && revision.ValueKind == JsonValueKind.String && revision.GetString() == revisionKey
                && root.TryGetProperty("acceptedForJoining", out var accepted) && accepted.ValueKind == JsonValueKind.True
                && root.TryGetProperty("source", out var source) && source.ValueKind == JsonValueKind.String
                && (source.GetString() == "HR bulk confirmation" || source.GetString() == "Candidate portal"
                    && root.TryGetProperty("requestId", out var request) && request.ValueKind == JsonValueKind.Number
                    && request.TryGetInt64(out var requestId) && requestId > 0);
        }
        catch (JsonException) { return false; }
    }

    internal static RecruitmentJoiningCandidate RosterJoiningProjection(RecruitmentDocumentRosterRow row, string clientName, long releaseId, bool accepted)
    {
        var values = ReadValues(row.ValuesJson);
        DateTime.TryParseExact(values.GetValueOrDefault("joiningDate"), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var joining);
        decimal.TryParse(values.GetValueOrDefault("annualCtc", "").Replace(",", ""), NumberStyles.Number, CultureInfo.InvariantCulture, out var ctc);
        var linked = row.EmployeeId is > 0 && !string.IsNullOrWhiteSpace(row.EmployeeCode);
        return new() { SourceType = "Roster", SourceId = row.Id, RowKey = "roster:" + row.Id, RosterRowId = row.Id, ReleaseId = releaseId,
            AcceptanceRecorded = accepted, OfferId = 0, OfferNumber = row.OfferNumber, CandidateId = row.CandidateId, CandidateCode = row.CandidateCode, CandidateName = row.CandidateName,
            ClientId = row.ClientId, ClientName = clientName, PositionTitle = values.GetValueOrDefault("positionTitle", ""),
            JobLocation = row.WorkLocation, ProposedJoiningDate = joining, OfferedCtc = ctc, Currency = "INR", OfferStatus = accepted ? "Accepted" : "Released",
            EmployeeId = row.EmployeeId, EmployeeCode = row.EmployeeCode, ImportStatus = linked ? "Imported" : accepted ? "Ready" : "Pending acceptance",
            Issue = linked || accepted ? "" : "Record candidate acceptance before importing into Employee Master." };
    }

    private const string RosterJoiningRowsSql = """
SELECT r.Id,r.ClientId,r.CandidateId,r.TemplateId,r.WorkLocationId,r.OfferNumber,CAST(r.ValuesJson AS CHAR) ValuesJson,
       c.CandidateCode,TRIM(CONCAT_WS(' ',c.FirstName,c.LastName)) CandidateName,c.Email,c.Phone,c.ProfileStatus,
       COALESCE(r.EmployeeId,c.EmployeeId) EmployeeId,COALESCE(e.EmployeeCode,'') EmployeeCode,COALESCE(w.Name,'') WorkLocation
FROM recruitment_document_roster r JOIN recruitment_candidates c ON c.Id=r.CandidateId AND c.ClientId=r.ClientId
LEFT JOIN employees e ON e.Id=COALESCE(r.EmployeeId,c.EmployeeId) AND e.ClientId=r.ClientId
LEFT JOIN worklocations w ON w.Id=r.WorkLocationId AND w.ClientId=r.ClientId
""";
    private sealed class RosterJoiningRelease
    {
        public long Id { get; set; }
        public long RosterId { get; set; }
        public string PdfHash { get; set; } = "";
        public string RevisionKey { get; set; } = "";
        public string InputsHash { get; set; } = "";
        public string? SetupHash { get; set; }
        public string? ReleasedValuesJson { get; set; }
        public string? LegacyValuesJson { get; set; }
    }
    private sealed class RosterJoiningAudit { public long RosterId { get; set; } public DateTime CreatedAt { get; set; } public string Payload { get; set; } = ""; }
}
