using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Dapper;
using MySqlConnector;
using Payroll.API.Models;

namespace Payroll.API.Services;

internal sealed record FinalOfferRenderSnapshot(string Text, byte[] LogoBytes, byte[] SignatureBytes)
{
    private const string Prefix = "generated-final-offer/v1/";
    private const string TemplatePrefix = "recruitment-template-offer/v1\n";
    internal const string SetupTableSql = """
        CREATE TABLE IF NOT EXISTS recruitment_document_offer_render_setups (
         ClientId INT NOT NULL,SetupHash CHAR(64) NOT NULL,TemplateBody LONGTEXT NOT NULL,
         LogoBytes LONGBLOB NULL,SignatureBytes LONGBLOB NULL,PRIMARY KEY (ClientId,SetupHash));
        """;

    internal static bool IsGenerated(string storageKey) => storageKey.StartsWith(Prefix, StringComparison.Ordinal);

    private string AssetsHash()
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(Encoding.UTF8.GetBytes(Prefix + "images"));
        hash.AppendData(SHA256.HashData(LogoBytes));
        hash.AppendData(SHA256.HashData(SignatureBytes));
        return Convert.ToHexString(hash.GetHashAndReset());
    }

    internal string StorageKey(int clientId) => FormattableString.Invariant(
        $"{Prefix}{clientId}/{BrandedOfferPdfService.TemplateHash(Prefix + "text:" + Text)}/{AssetsHash()}");

    private sealed record TemplateInputs(string Subject, string Body, Dictionary<string, string> Values, List<RecruitmentRosterSalaryLine>? SalaryBreakdown)
    {
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingDefault)]
        public bool IssuedLayout { get; init; }

        // PDFsharp generates a new document identifier on each render. Preserve the
        // exact issued bytes inside the existing hash-verified snapshot as well as
        // the inputs used by readers that predate this field.
        [System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
        public byte[]? IssuedPdf { get; init; }
    }

    internal static FinalOfferRenderSnapshot ForTemplate(string subject, string body, Dictionary<string, string> values, byte[]? logo,
        List<RecruitmentRosterSalaryLine>? salaryBreakdown = null, bool issuedLayout = false, byte[]? issuedPdf = null) =>
        new(TemplatePrefix + JsonSerializer.Serialize(new TemplateInputs(subject, body, values, salaryBreakdown)
            { IssuedLayout = issuedLayout, IssuedPdf = issuedPdf }), logo ?? [], []);

    internal byte[] Render(BrandedOfferPdfService renderer)
    {
        if (!Text.StartsWith(TemplatePrefix, StringComparison.Ordinal))
            return renderer.Create(Text, LogoBytes, SignatureBytes.Length == 0 ? null : SignatureBytes);
        var inputs = JsonSerializer.Deserialize<TemplateInputs>(Text[TemplatePrefix.Length..])
            ?? throw new InvalidOperationException("The offer render input is missing.");
        if (inputs.IssuedPdf is { } issued)
        {
            if (!issued.AsSpan().StartsWith("%PDF-"u8)) throw new InvalidDataException("The issued offer is not a PDF.");
            return issued;
        }
        var values = new Dictionary<string, string>(inputs.Values, StringComparer.OrdinalIgnoreCase);
        var logo = LogoBytes.Length == 0 ? null : LogoBytes;
        var result = inputs.IssuedLayout
            ? new LayoutDocumentPdfService().Create(inputs.Body, values, logo, draft: false, salaryBreakdown: inputs.SalaryBreakdown)
            : new TemplatePdfService().Create(inputs.Subject, inputs.Body, values, logo, inputs.SalaryBreakdown);
        return result.Bytes ?? throw new InvalidOperationException(result.Error);
    }

    internal Task SaveAsync(MySqlConnection db, MySqlTransaction transaction, int clientId, string storageKey, CancellationToken cancellationToken)
    {
        var keys = storageKey.Split('/');
        return db.ExecuteAsync(new CommandDefinition("""
            INSERT INTO recruitment_document_offer_render_setups(ClientId,SetupHash,TemplateBody,LogoBytes,SignatureBytes)
            VALUES (@ClientId,@TextHash,@Text,NULL,NULL),(@ClientId,@AssetsHash,'',@LogoBytes,@SignatureBytes)
            ON DUPLICATE KEY UPDATE SetupHash=SetupHash
            """, new { ClientId = clientId, TextHash = keys[^2], AssetsHash = keys[^1], Text, LogoBytes, SignatureBytes },
            transaction, cancellationToken: cancellationToken));
    }

    internal static async Task<AttachmentFileHandle> OpenAsync(string? connectionString, string storageKey, CancellationToken cancellationToken)
    {
        var parts = storageKey[Prefix.Length..].Split('/');
        if (parts.Length != 3 || !int.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out var clientId) || clientId <= 0
            || parts.Skip(1).Any(key => key.Length != 64 || !key.All(Uri.IsHexDigit)))
            throw new FileNotFoundException("The signed offer version was not found.");

        await using var db = new MySqlConnection(connectionString);
        var input = await db.QuerySingleOrDefaultAsync<FinalOfferRenderSnapshot>(new CommandDefinition("""
            SELECT letter.TemplateBody AS Text, assets.LogoBytes, assets.SignatureBytes
            FROM recruitment_document_offer_render_setups letter
            JOIN recruitment_document_offer_render_setups assets ON assets.ClientId=letter.ClientId AND assets.SetupHash=@AssetsHash
            WHERE letter.ClientId=@ClientId AND letter.SetupHash=@TextHash
            """, new { ClientId = clientId, TextHash = parts[1], AssetsHash = parts[2] }, cancellationToken: cancellationToken));
        if (input is null || input.LogoBytes is null || input.SignatureBytes is null || input.StorageKey(clientId) != storageKey)
            throw new FileNotFoundException("The signed offer version could not be restored.");

        cancellationToken.ThrowIfCancellationRequested();
        return new AttachmentFileHandle(new MemoryStream(input.Render(new BrandedOfferPdfService()), writable: false));
    }
}
