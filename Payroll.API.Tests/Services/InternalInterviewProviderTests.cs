using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

// The settings store and HTTP transport are in memory. Exercise the real
// credential protector, request builders, provider selection and validators.
public sealed class InternalInterviewProviderTests
{
    [Fact]
    public async Task Every_turn_uses_the_active_integration_before_a_legacy_pin()
    {
        using var model = new Simulation();
        var ai = new InternalInterviewAiService(model);
        var job = new StudioBrief("Sales Executive", "3 years", "Manage CRM renewals", ["Review renewal forecasts"],
            [new("CRM", true, 2, "Working", 80)], [], [], "Sales", []) { ClientId = 7, PositionId = 51 };
        var round = InternalInterviewAiService.RoundMaterial(job, new() { RoundCode = "Round 1", CandidateName = "Test Person" },
            71, ["CRM"], ["Improved CRM renewals by grouping accounts by risk."], 36, []);
        model.Content = """{"question":"The CRM forecast is missing on renewal day. What would you do first?","expected":"Verify renewal dates and compare the last forecast.","followUp":"How would you verify the dates?"}""";
        var draft = await ai.DraftRoundQuestionAsync(round, new("en", "Intermediate", 0, []), default);
        Assert.Contains("forecast", draft.Question);
        var first = Assert.Single(model.Requests);
        Assert.Equal("generativelanguage.googleapis.com", first.Url.Host);
        Assert.EndsWith("/gemini-simulated:generateContent", first.Url.AbsolutePath);
        Assert.Equal("application/json", first.Body.GetProperty("generationConfig").GetProperty("responseMimeType").GetString());
        Assert.Contains("JSON", first.Body.GetProperty("systemInstruction").GetProperty("parts")[0].GetProperty("text").GetString());
        Assert.Contains("CRM renewals", Prompt(first.Body));

        var question = new InternalInterviewEvent { InterviewId = 7, Id = 1111222233, Kind = "question", Text = draft.Question };
        var answer = new InternalInterviewEvent { InterviewId = 7, Id = 1111222244, QuestionEventId = question.Id, Kind = "answer",
            Text = "I verified the renewal dates. Contact test@example.invalid or 9876543210." };
        model.Active = model.Row(LocalLlmProtocol.ProviderCode, 2);
        model.Content = """{"index":0}""";
        var probe = await ai.SelectLiveFollowUpAsync(draft, question, answer, ["How would you verify the dates?"], TimeSpan.FromSeconds(2), default);
        Assert.Equal((0, "ai-bank-followup"), probe);
        Assert.Equal("gateway.invalid", model.Requests[1].Url.Host);
        Assert.Equal(LocalLlmProtocol.OutputTokens, model.Requests[1].Body.GetProperty("max_tokens").GetInt32());

        model.Active = model.Row("Gemini", 3);
        model.Content = """{"observations":[{"kind":"skillEvidence","note":"The answer addresses checking dates.","evidenceQuote":"I verified the renewal dates."}]}""";
        var review = Assert.Single(await ai.ReviewAnswerAsync(question, answer, draft.EvaluationCriteria, default));
        Assert.Equal(answer.Id, review.AnswerEventId);
        var prompt = Prompt(model.Requests[2].Body);
        Assert.DoesNotContain("test@example.invalid", prompt);
        Assert.DoesNotContain("9876543210", prompt);
        Assert.Equal(answer.Id, JsonSerializer.Deserialize<JsonElement>(prompt).GetProperty("answer").GetProperty("Id").GetInt64());
        model.Content = """{"observations":[]}""";
        Assert.Equal(1, (await ai.ReviewInterviewAsync([question], [answer], default)).AnswerCount);
        Assert.DoesNotContain("9876543210", Prompt(model.Requests[3].Body));
        model.Content = """{"question":"How would you start checking the forecast?"}""";
        Assert.Equal("How would you start checking the forecast?", await ai.ClarifyAsync(question.Text, "en", default));
        model.Content = """{"question":"Which CRM field shows when an account is due for renewal?","options":["Account owner","Contract end date","Sales territory","Account name"],"correctOptionIndex":1,"expected":"The contract end date identifies the renewal deadline."}""";
        var mcq = await ai.DraftQuestionAsync(job, new("CRM", "en", "Beginner", "", QuestionType: "MCQ"), default);
        Assert.Equal("Contract end date", mcq.Options![mcq.CorrectOptionIndex!.Value]);
        Assert.Equal(new long[] { 1, 2, 3, 3, 3, 3 }, model.Usage.Select(row => row.Id));
        Assert.All(model.Usage, row => Assert.True(row.Valid));
        Assert.Equal(6, model.Lookups.Count);
        Assert.All(model.Lookups, Assert.Null);
    }

    [Theory]
    [InlineData("Anthropic", "api.anthropic.com")]
    [InlineData("OpenAI", "api.openai.com")]
    [InlineData("Groq", "api.groq.com")]
    [InlineData("Grok", "api.x.ai")]
    [InlineData("OpenAICompatible", "gateway.invalid")]
    public async Task Other_integrations_use_their_existing_transport_and_response_format(string provider, string host)
    {
        using var model = new Simulation();
        model.Active = model.Row(provider, 22);
        Assert.Equal(0, (await model.GenerateAsync("{}", "Return JSON", default)).GetProperty("index").GetInt32());
        Assert.Equal(host, Assert.Single(model.Requests).Url.Host);
        Assert.Equal(22, Assert.Single(model.Usage).Id);
    }

    [Fact]
    public async Task Without_an_active_selection_only_an_explicit_local_setting_is_eligible()
    {
        using var model = new Simulation();
        model.Active!.IsPrimary = false;
        Assert.Null(await model.Run(null));
        Assert.Empty(model.Requests);
        model.Legacy = model.Row("Gemini", 77);
        Assert.Equal(503, (await Assert.ThrowsAsync<InternalInterviewException>(() => model.Run(77))).StatusCode);
        Assert.Empty(model.Requests);
        model.Legacy = model.Row(LocalLlmProtocol.ProviderCode, 77);
        Assert.NotNull(await model.Run(77));
        Assert.Equal("gateway.invalid", Assert.Single(model.Requests).Url.Host);
    }

    [Theory]
    [InlineData("disabled", 503)]
    [InlineData("inactive", 503)]
    [InlineData("client", 503)]
    [InlineData("key", 503)]
    [InlineData("unknown", 503)]
    [InlineData("quota", 429)]
    public async Task Unusable_selection_never_sends_or_falls_back(string reason, int status)
    {
        using var model = new Simulation();
        var selected = model.Active!;
        switch (reason)
        {
            case "disabled": selected.EnableAiScoring = false; break;
            case "inactive": selected.IsActive = false; break;
            case "client": selected.ClientId = 7; break;
            case "key": selected.ApiKeyCipherText = ""; break;
            case "unknown": selected.ProviderCode = "Unknown"; break;
            case "quota": selected.UsageRequestCount = selected.MonthlyRequestLimit; break;
        }
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() => model.Run(77));
        Assert.Equal(status, error.StatusCode);
        Assert.Empty(model.Requests);
        Assert.Empty(model.Usage);
        Assert.Null(Assert.Single(model.Lookups));
    }

    [Theory]
    [InlineData(200, """{"candidates":[]}""", 502)]
    [InlineData(200, """{"candidates":[{"finishReason":"MAX_TOKENS","content":{"parts":[{"text":"{\"index\":0}"}]}}]}""", 502)]
    [InlineData(200, """{"candidates":[{"content":{"parts":[{"text":"[]"}]}}]}""", 502)]
    [InlineData(200, "private-incomplete-json", 502)]
    [InlineData(401, """{"error":{"message":"private-candidate-data"}}""", 503)]
    [InlineData(429, """{"error":{"message":"private-quota"}}""", 429)]
    public async Task Invalid_Gemini_replies_are_counted_once_without_exposing_private_details(int http, string body, int status)
    {
        using var model = new Simulation { Status = (HttpStatusCode)http, RawBody = body };
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() => model.Run(77));
        Assert.Equal(status, error.StatusCode);
        Assert.DoesNotContain("private-", error.Message);
        var row = Assert.Single(model.Usage);
        Assert.False(row.Valid);
        Assert.DoesNotContain("private-", row.Message);
        Assert.Single(model.Requests);
        Assert.Null(Assert.Single(model.Lookups));
    }

    [Fact]
    public async Task Local_cooldown_blocks_the_next_request_without_sending_to_a_cloud_model()
    {
        using var model = new Simulation { Status = HttpStatusCode.GatewayTimeout };
        model.Active = model.Row(LocalLlmProtocol.ProviderCode, 9);
        await Assert.ThrowsAsync<InternalInterviewException>(() => model.Run(null));
        var error = await Assert.ThrowsAsync<InternalInterviewException>(() => model.Run(null));
        Assert.Contains("waiting", error.Message);
        Assert.Equal("gateway.invalid", Assert.Single(model.Requests).Url.Host);
        Assert.False(Assert.Single(model.Usage).Valid);
    }

    private static string Prompt(JsonElement body) =>
        body.GetProperty("contents")[0].GetProperty("parts")[0].GetProperty("text").GetString()!;

    private sealed class Simulation : HttpMessageHandler, IHttpClientFactory, IInternalInterviewLanguageModel
    {
        private readonly RecruitmentAiScoringService service;
        private readonly PortableIntegrationCredentialProtector protector;
        public RecruitmentAiScoringSecretRow? Active;
        public RecruitmentAiScoringSecretRow? Legacy;
        public List<long?> Lookups { get; } = [];
        public List<(Uri Url, JsonElement Body)> Requests { get; } = [];
        public List<(long Id, bool Valid, string Message)> Usage { get; } = [];
        public string Content = """{"index":0}""";
        public HttpStatusCode Status = HttpStatusCode.OK;
        public string? RawBody;

        public Simulation()
        {
            var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
                { ["IntegrationCredentialEncryption:MasterKey"] = "synthetic-interview-test" }).Build();
            protector = new(config, new EphemeralDataProtectionProvider(), NullLogger<PortableIntegrationCredentialProtector>.Instance);
            service = new(config, protector, this, NullLogger<RecruitmentAiScoringService>.Instance);
            Active = Row("Gemini", 1);
            Legacy = Row(LocalLlmProtocol.ProviderCode, 77);
        }

        public RecruitmentAiScoringSecretRow Row(string provider, long id) => new()
        {
            Id = id, IsPrimary = id != 77, EnableAiScoring = true, ProviderCode = provider,
            ModelName = provider == "Gemini" ? "gemini-simulated" : "simulated",
            EndpointUrl = "https://gateway.invalid/model", ApiKeyCipherText = protector.ProtectAi("private-test-key")
        };

        public async Task<JsonElement> GenerateAsync(string prompt, string instruction, CancellationToken ct) =>
            await Run(77, prompt, instruction, ct) ?? throw new InvalidOperationException();

        public Task<JsonElement?> Run(long? pin, string prompt = "{}", string instruction = "Return JSON", CancellationToken ct = default) =>
            service.RunInterviewProviderAsync(pin, prompt, instruction,
                id => { Lookups.Add(id); return Task.FromResult(id.HasValue ? Legacy : Active); },
                (row, _, ok, error) => { Usage.Add((row.Id, ok, error)); return Task.CompletedTask; }, ct);

        public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            var body = await request.Content!.ReadAsStringAsync(ct);
            Requests.Add((request.RequestUri!, JsonSerializer.Deserialize<JsonElement>(body)));
            Assert.DoesNotContain("private-", body + request.RequestUri);
            var json = request.RequestUri!.Host switch
            {
                "generativelanguage.googleapis.com" => JsonSerializer.Serialize(new { candidates = new[] {
                    new { finishReason = "STOP", content = new { parts = new[] { new { text = Content } } } } } }),
                "api.anthropic.com" => JsonSerializer.Serialize(new { stop_reason = "end_turn", content = new[] { new { text = Content } } }),
                _ => JsonSerializer.Serialize(new { choices = new[] { new { finish_reason = "stop", message = new { content = Content } } } })
            };
            return new(Status) { Content = new StringContent(RawBody ?? json) };
        }
    }
}
