using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Repositories;

public sealed partial class RecruitmentDocumentRepository
{
    private static Task<IEnumerable<RosterJoiningRelease>> ReadRosterOfferReleasesAsync(MySqlConnection db, int clientId, long[] rosterIds, long[] sentIds, MySqlTransaction? tx = null) =>
        db.QueryAsync<RosterJoiningRelease>("""
SELECT rr.Id,rr.RosterId,rr.PdfHash,rr.RevisionKey,rr.InputsHash,
       render.SetupHash,render.ValuesJson ReleasedValuesJson,
       CASE WHEN render.ReleaseId IS NULL THEN CAST(COALESCE(history.OldValuesJson,r.ValuesJson) AS CHAR) END LegacyValuesJson
FROM recruitment_document_roster_releases rr
JOIN recruitment_document_roster r ON r.Id=rr.RosterId AND r.ClientId=rr.ClientId
LEFT JOIN recruitment_document_offer_render_inputs render ON render.ReleaseId=rr.Id AND render.ClientId=rr.ClientId
LEFT JOIN recruitment_document_roster_audit history ON history.Id=(
    SELECT edit.Id FROM recruitment_document_roster_audit edit
    WHERE render.ReleaseId IS NULL AND edit.ClientId=rr.ClientId AND edit.RosterId=rr.RosterId
      AND edit.CreatedAt>rr.ReleasedAt AND edit.OldValuesJson IS NOT NULL
      AND edit.Action IN ('Edit inputs','Update from source','Corrected version imported')
    ORDER BY edit.Id LIMIT 1)
WHERE rr.ClientId=@ClientId AND rr.RosterId IN @RosterIds AND (rr.Id IN @SentIds OR rr.Id=(
    SELECT latest.Id FROM recruitment_document_roster_releases latest
    WHERE latest.ClientId=rr.ClientId AND latest.RosterId=rr.RosterId
    ORDER BY latest.ReleasedAt DESC,latest.Id DESC LIMIT 1))
ORDER BY rr.ReleasedAt DESC,rr.Id DESC
""", new { ClientId = clientId, RosterIds = rosterIds, SentIds = sentIds }, tx);

    private static Dictionary<string, string>? ReadRosterOfferValues(RosterJoiningRelease release)
    {
        var stored = release.ReleasedValuesJson;
        if (stored is not null && Hash(release.SetupHash + "|" + stored) != release.PdfHash) return null;
        // Before frozen render inputs, the roster edit audit is the structured
        // record available for display. It cannot attest the contents of the PDF.
        var json = stored ?? release.LegacyValuesJson;
        return string.IsNullOrWhiteSpace(json) ? null : ReadValues(json);
    }

    private static decimal RosterOfferAmount(IReadOnlyDictionary<string, string> values, string key)
    {
        if (!values.TryGetValue(key, out var raw)) return -1;
        var amount = raw.Replace("₹", "").Replace("INR", "", StringComparison.OrdinalIgnoreCase).Trim();
        if (amount.EndsWith("/-", StringComparison.Ordinal)) amount = amount[..^2].TrimEnd();
        return amount == raw ? RosterSalaryAmount(values, key) : RosterSalaryAmount(new Dictionary<string, string> { [key] = amount }, key);
    }

    private static RecruitmentRosterOfferPay? RosterOfferPay(IReadOnlyDictionary<string, string> values, bool annualize, bool fromRosterHistory)
    {
        var annual = RosterOfferAmount(values, "annualCtc");
        if (annual > 0) return new(annual, false, false, fromRosterHistory);
        var monthly = RosterOfferAmount(values, "monthlyGross");
        return monthly > 0 ? new(annualize ? monthly * 12 : monthly, !annualize, annualize, fromRosterHistory) : null;
    }

    private static RecruitmentRosterOfferPay? RosterOfferPay(RosterJoiningRelease release, bool annualize) =>
        ReadRosterOfferValues(release) is { } values ? RosterOfferPay(values, annualize, release.ReleasedValuesJson is null) : null;

    private async Task ApplyRosterOfferPayAsync(MySqlConnection db, int clientId, List<RecruitmentDocumentRosterRow> rows)
    {
        var released = rows.Where(row => row.ReleasedAt.HasValue).ToArray();
        if (released.Length == 0) return;
        var releases = await ReadRosterOfferReleasesAsync(db, clientId, released.Select(row => row.Id).ToArray(),
            released.Where(row => row.LastSentOfferReleaseId.HasValue).Select(row => row.LastSentOfferReleaseId!.Value).Distinct().ToArray());
        var byRoster = releases.ToLookup(release => release.RosterId);
        var annualize = AnnualizeRosterRemuneration(configuration, clientId);
        foreach (var row in released)
        {
            if (byRoster[row.Id].FirstOrDefault() is not { } latest) continue;
            row.ReleasedOfferPay = RosterOfferPay(latest, annualize);
            if (row.LastSentOfferReleaseId == latest.Id) row.SentOfferPay = row.ReleasedOfferPay;
            else if (byRoster[row.Id].FirstOrDefault(release => release.Id == row.LastSentOfferReleaseId) is { } sent)
                row.SentOfferPay = RosterOfferPay(sent, annualize);
        }
    }
}
