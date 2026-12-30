using System.Text;
using Microsoft.Extensions.Configuration;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class InternalInterviewSpeechTests
{
    [Theory]
    [InlineData("introduction", false, null, "welcome", "en", "en-IN")]
    [InlineData("question", false, null, "question", "hi", "hi-IN")]
    [InlineData("question", true, null, "follow-up", "en", "en-IN")]
    [InlineData("question", true, "Could you give an example?", "clarification", "en", "en-IN")]
    public async Task Delivery_keeps_the_script_separate_from_voice_and_hiring_data(string kind, bool followUp,
        string? simplified, string delivery, string language, string locale)
    {
        var turn = new InternalInterviewEvent { InterviewId = 22, Text = "What would you do?", Kind = kind,
            QuestionEventId = followUp ? 14 : null, Actor = "ai-assistant" };
        using var content = InternalInterviewSpeechService.SynthesisPrompt(turn, language, simplified);
        using var json = System.Text.Json.JsonDocument.Parse(await content.ReadAsStringAsync());
        var root = json.RootElement;
        Assert.Equal(5, root.EnumerateObject().Count());
        Assert.Equal("v1", root.GetProperty("lipSync").GetString());
        Assert.Equal(simplified ?? turn.Text, root.GetProperty("text").GetString());
        Assert.Equal(delivery, root.GetProperty("delivery").GetString());
        Assert.Equal("interviewer-female", root.GetProperty("voice").GetString());
        Assert.Equal(locale, root.GetProperty("locale").GetString());
    }

    private sealed class Clarifier : IInternalInterviewLanguageModel
    {
        public int Calls;
        public Task<System.Text.Json.JsonElement> GenerateAsync(string prompt, string instruction, CancellationToken ct)
        {
            Calls++;
            using var input = System.Text.Json.JsonDocument.Parse(prompt);
            Assert.Equal(2, input.RootElement.EnumerateObject().Count());
            Assert.Equal("What would your opening sales pitch be?", input.RootElement.GetProperty("question").GetString());
            Assert.Contains("Indian English", input.RootElement.GetProperty("language").GetString());
            return Task.FromResult(System.Text.Json.JsonSerializer.SerializeToElement(new { question = "How would you start the call?" }));
        }
    }

    [Fact]
    public async Task Clarification_uses_only_the_current_question_and_replays_are_room_scoped()
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection().Build();
        config["InternalInterviews:SpeechEnabled"] = "true";
        using var service = new InternalInterviewSpeechService(config, new NoCalls(), new EngineRuntimeMonitor());
        var model = new Clarifier();
        var ai = new InternalInterviewAiService(model);
        var turn = new InternalInterviewEvent { InterviewId = 2, Id = 14, Text = "What would your opening sales pitch be?" };
        var result = await service.ClarificationAsync(turn, "en", ai, default);
        Assert.Equal("How would you start the call?", result);
        Assert.Equal(result, await service.ClarificationAsync(turn, "en", null, default));
        Assert.Equal(result, await service.ClarificationAsync(turn, "en", ai, default));
        turn.InterviewId++;
        await Assert.ThrowsAsync<InternalInterviewException>(() => service.ClarificationAsync(turn, "en", null, default));
        Assert.Equal(1, model.Calls);
    }
    [Theory]
    [InlineData("transcribe")]
    [InlineData("synthesize")]
    public async Task Speech_is_off_by_default_even_with_credentials_without_affecting_video(string operation)
    {
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> {
            ["InternalInterviews:Enabled"] = "true", ["InternalInterviews:SpeechBaseUrl"] = "http://127.0.0.1:8094",
            ["InternalInterviews:SpeechApiKey"] = "synthetic-private-speech-key-for-tests-only"
        }).Build();
        using var service = new InternalInterviewSpeechService(config, new NoCalls(), new EngineRuntimeMonitor());
        using var content = new StringContent("synthetic");
        Assert.Equal(503, (await Assert.ThrowsAsync<InternalInterviewException>(() => service.SendAsync(7, operation, content, "en", default))).StatusCode);
        Assert.True(InternalInterviewRuntimeState.Read(config).AcceptingNewSessions);
        Assert.False(InternalInterviewSpeechService.Configured(config));
        config["InternalInterviews:SpeechEnabled"] = "true";
        service.RequireEnabled();
        Assert.True(InternalInterviewSpeechService.Configured(config));
        config["InternalInterviews:SpeechApiKey"] = "";
        Assert.False(InternalInterviewSpeechService.Configured(config));
        config["InternalInterviews:SpeechApiKey"] = "synthetic-private-speech-key-for-tests-only";
        config["InternalInterviews:SpeechBaseUrl"] = "";
        Assert.False(InternalInterviewSpeechService.Configured(config));
        config["InternalInterviews:SpeechEnabled"] = "false";
        Assert.Throws<InternalInterviewException>(service.RequireEnabled);
    }
    private sealed class NoCalls : IHttpClientFactory
    {
        public HttpClient CreateClient(string name) => throw new InvalidOperationException("Disabled speech must not send HTTP requests.");
    }
    [Fact]
    public void Voice_processing_grace_is_bounded_and_does_not_depend_on_retries()
    {
        var asked = new DateTime(2026, 9, 20, 10, 0, 0, DateTimeKind.Utc);
        Assert.Equal(asked.AddSeconds(130), InternalInterviewRepository.AnswerDeadline(asked, 120, null));
        Assert.Equal(asked.AddSeconds(240), InternalInterviewRepository.AnswerDeadline(asked, 120, asked.AddSeconds(120)));
        Assert.Equal(asked.AddSeconds(130), InternalInterviewRepository.AnswerDeadline(asked, 120, asked));
    }
    [Theory]
    [InlineData("{\"text\":\"A locally transcribed answer.\"}", true)]
    [InlineData("{\"text\":\"\"}", false)]
    [InlineData("{\"text\":true}", false)]
    [InlineData("not json", false)]
    public void Transcript_contract_never_treats_empty_or_malformed_output_as_success(string json, bool valid)
    {
        if (valid) Assert.Equal("A locally transcribed answer.", InternalInterviewSpeechService.ParseTranscript(Encoding.UTF8.GetBytes(json)));
        else Assert.Throws<Payroll.API.Models.InternalInterviewException>(() => InternalInterviewSpeechService.ParseTranscript(Encoding.UTF8.GetBytes(json)));
    }
    [Fact]
    public async Task Streaming_speech_upload_limit_is_enforced_even_with_incorrect_content_length()
    {
        using var stream = new MemoryStream(new byte[100]);
        await Assert.ThrowsAsync<Payroll.API.Models.InternalInterviewException>(() => InternalInterviewSpeechService.ReadBoundedAsync(stream, 80, CancellationToken.None));
    }
}
