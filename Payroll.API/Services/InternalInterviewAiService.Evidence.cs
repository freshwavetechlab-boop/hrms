using System.Text.Json;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Services;

public sealed partial class InternalInterviewAiService
{
    // Request-local IDs let the model point at evidence without retyping SQL, Hindi,
    // punctuation or negations. Keep all characters in the prompt, including separators.
    // The persisted contract still contains only literal excerpts and original event IDs.
    internal static Dictionary<string, string> EvidenceParts(string text, string prefix, int limit, int offset = 0)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(limit, 2);
        var parts = new Dictionary<string, string>(StringComparer.Ordinal);
        for (var start = 0; start < text.Length;)
        {
            var end = Math.Min(start + limit, text.Length);
            var lastSpace = start;
            for (var i = start; i < end; i++)
            {
                if (!char.IsWhiteSpace(text[i])) continue;
                lastSpace = i + 1;
                if (text[i] == '\n' || (i > start && text[i - 1] is '.' or '!' or '?' or '।' or '。'))
                {
                    end = i + 1;
                    break;
                }
            }
            if (end < text.Length && end == start + limit && lastSpace > start && !text.AsSpan(start, lastSpace - start).IsWhiteSpace())
                end = lastSpace;
            if (end < text.Length && char.IsHighSurrogate(text[end - 1])) end--;
            parts.Add(prefix + (++offset).ToString(System.Globalization.CultureInfo.InvariantCulture), text[start..end]);
            start = end;
        }
        return parts;
    }

    private const string InvalidReviewReference = "FrevoPilot could not match the cited passage after retrying. Review the answer manually.";

    private static string? ReviewExcerpt(JsonElement item, string reference, string legacyQuote,
        IReadOnlyDictionary<string, string> parts)
    {
        // Older model adapters may still send a direct quote. Both paths go through
        // the same ordinal source check, and contradictory formats cannot be mixed.
        if (!item.TryGetProperty(reference, out var id))
            return OptionalReviewField(item, legacyQuote, legacyQuote == "evidenceQuote" ? 600 : 240);
        Require(!item.TryGetProperty(legacyQuote, out _), "FrevoPilot returned conflicting evidence formats.", 502);
        if (id.ValueKind == JsonValueKind.Null && reference == "criterionRef") return null;
        // Accept presentation differences only. Never substitute an index, infer
        // the source or silently choose the first passage for a missing ID.
        var key = id.ValueKind == JsonValueKind.String ? id.GetString()!.Trim() : "";
        if (key.Length >= 2 && ((key[0] == '[' && key[^1] == ']') || (key[0] == '`' && key[^1] == '`')))
            key = key[1..^1].Trim();
        var text = parts.GetValueOrDefault(key.ToUpperInvariant());
        Require(text != null && text.Any(char.IsLetterOrDigit), InvalidReviewReference, 502);
        return text!.Trim();
    }
}
