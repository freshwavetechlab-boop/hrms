using System.Text.Json;
using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Services;

public sealed class InterviewScoringTests
{
    private static readonly JsonSerializerOptions Web = InternalInterviewSession.Json;
    private static InterviewQuestion Open(int weight = 60) => new()
    {
        Id = 21, PositionId = 7, ClientId = 51, Skill = "Sales", Question = "How do you qualify a lead?",
        EvaluationCriteria = "Establish budget and timing", QuestionWeight = weight
    };
    private static InternalInterviewSession Room(string mode = "Hybrid") => new()
    {
        InterviewId = 11, Status = "Completed", TranscriptionConsent = true,
        ConfigurationJson = JsonSerializer.Serialize(new { mode, maxQuestions = 2, questionFormat = "Mixed" }),
        QuestionsJson = JsonSerializer.Serialize(new InterviewQuestion[] { Open(), new() {
            Id = -2, ClientId = 51, PositionId = 7, QuestionWeight = 40, QuestionType = "MCQ", Skill = "Pipeline",
            Question = "Where do you record the lead?", Options = ["CRM", "ERP", "Chat", "Email"], CorrectOptionIndex = 0
        } }, Web)
    };
    private static List<InternalInterviewEvent> Events(string band = "partial", string selected = "CRM")
    {
        var q = new InternalInterviewEvent { InterviewId = 11, Id = 1, Kind = "question", Actor = "ai-assistant",
            Source = "bank:21", Text = Open().Question };
        var a = new InternalInterviewEvent { InterviewId = 11, Id = 2, QuestionEventId = 1,
            Kind = "answer", Actor = "candidate", Text = "I ask for the budget." };
        var output = JsonSerializer.SerializeToElement(new { rubricBand = band, score = 99, observations = new[] {
            new { kind = "skillEvidence", note = "Budget was addressed.", evidenceQuote = "ask for the budget", criterionQuote = "budget" }
        } });
        var review = InternalInterviewAiService.ValidateReview(output, q, a, Open().EvaluationCriteria);
        return [q, a,
            new() { InterviewId = 11, Id = 3, Kind = "question", QuestionEventId = 1, Actor = "ai-assistant", Source = "bank:21", Text = "Why?" },
            new() { InterviewId = 11, Id = 4, Kind = "answer", QuestionEventId = 3, Actor = "candidate", Text = "Example" },
            new() { InterviewId = 11, Id = 5, Kind = "question", Actor = "ai-assistant", Source = "bank:-2", Text = "Where do you record the lead?" },
            new() { InterviewId = 11, Id = 6, Kind = "answer", Actor = "candidate", QuestionEventId = 5, Text = selected },
            new() { InterviewId = 11, Id = 7, Kind = "ai-review", EventKey = "review:2", QuestionEventId = 1,
                Source = "frevopilot", Actor = "ai-assistant", Text = JsonSerializer.Serialize(review, Web) }];
    }

    [Theory]
    [InlineData("complete", "CRM", 100)]
    [InlineData("substantial", "ERP", 45)]
    [InlineData("partial", "CRM", 70)]
    [InlineData("limited", "CRM", 55)]
    [InlineData("contradicted", "Chat", 0)]
    public void Mixed_weights_use_only_main_answers_and_the_frozen_key(string band, string option, int expected)
    {
        var room = Room();
        var events = Events(band, option);
        events.Add(new() { InterviewId = 11, Id = 8, Kind = "question-window", Actor = "candidate" });
        events.Add(new() { InterviewId = 12, Id = 9, Kind = "answer", Actor = "candidate", QuestionEventId = 1 });
        var marks = InterviewScoring.Calculate(room, events.AsEnumerable().Reverse());
        Assert.Equal(2, marks.Items.Count);
        Assert.Equal((decimal)expected, marks.Total);
        Assert.Equal(60, marks.Items[0].Weight);
        Assert.Equal(40, marks.Items[1].Weight);
    }

    [Fact]
    public void Missing_or_untrusted_evidence_cannot_produce_a_total()
    {
        var room = Room("AI");
        Assert.Null(InterviewScoring.Calculate(room, Events("perfect")).Total);
        Assert.Null(InterviewScoring.Calculate(room, Events(selected: "Not an option")).Total);
        foreach (var index in new[] { 0, 1, 4, 5, 6 })
        {
            var missing = Events();
            missing.RemoveAt(index);
            Assert.Null(InterviewScoring.Calculate(room, missing).Total);
        }
        var events = Events();
        events[^1].Text = "[]";
        Assert.Null(InterviewScoring.Calculate(room, events).Total);
        events[^1].Text = "broken";
        Assert.Null(InterviewScoring.Calculate(room, events).Total);
        events = Events();
        events[1].Text = "Different answer";
        Assert.Null(InterviewScoring.Calculate(room, events).Total);
        events = Events();
        events[^1].Actor = "panel:5";
        Assert.Null(InterviewScoring.Calculate(room, events).Total);
        events = Events();
        events[^1].InterviewId = 7;
        Assert.Null(InterviewScoring.Calculate(room, events).Total);
        Assert.Null(InterviewScoring.Calculate(Room("Human"), Events()).Total);
        room.TranscriptionConsent = false;
        Assert.Null(InterviewScoring.Calculate(room, Events()).Total);
        room.TranscriptionConsent = true;
        room.Status = "Live";
        Assert.Null(InterviewScoring.Calculate(room, Events()).Total);
    }

    [Fact]
    public void Legacy_questions_have_equal_weights_and_weight_only_edits_change_the_plan_version()
    {
        Assert.Equal(10, JsonSerializer.Deserialize<InterviewQuestion>("{}", Web)!.QuestionWeight);
        var config = new InternalInterviewConfiguration();
        Assert.NotEqual(InternalInterviewRepository.MakePlan(config, [Open()]).Version,
            InternalInterviewRepository.MakePlan(config, [Open(55)]).Version);
        foreach (var invalid in new[] { -1, 0, 101 })
            Assert.Throws<InternalInterviewException>(() => InternalInterviewPolicy.ValidateQuestion(Open(invalid)));
        InternalInterviewPolicy.ValidateQuestion(Open(1));
        InternalInterviewPolicy.ValidateQuestion(Open(100));
    }

    [Fact]
    public void Assigned_reviewers_only_compare_their_own_feedback_after_submission()
    {
        var reviewer = new AuthUser { Id = 5, IsActive = true, ClientId = 51, Permissions = ["recruitment.interview.panel"] };
        var interview = new RecruitmentInterview { Id = 11, PanelUserIds = [5, 6] };
        RecruitmentTalentRepository.PanelAggregateScore[] other =
        [
            new() { InterviewId = 12, PanelUserId = 5, OverallScore = 95 },
            new() { InterviewId = 11, PanelUserId = 6, OverallScore = 80 }
        ];
        Assert.Equal(new PanelReference(null, 0, 1, "Own", true),
            RecruitmentTalentRepository.ScoringReference(reviewer, interview, other));
        Assert.Equal(new PanelReference(0, 1, 1, "Own", false), RecruitmentTalentRepository.ScoringReference(reviewer,
            interview, [..other, new() { InterviewId = 11, PanelUserId = 5, OverallScore = 0 }]));
    }

    [Theory]
    [InlineData("Average", 60)]
    [InlineData("Median", 70)]
    [InlineData("Chairperson", 80)]
    public void Aggregate_uses_the_existing_panel_method_and_requires_all_assigned_members(string method, int expected)
    {
        var admin = new AuthUser { Id = 1, IsActive = true, Roles = ["super_admin"] };
        var interview = new RecruitmentInterview { Id = 11, PanelUserIds = [5, 6, 7], PanelAggregationMethod = method };
        RecruitmentTalentRepository.PanelAggregateScore[] rows =
        [
            new() { InterviewId = 11, PanelUserId = 5, OverallScore = 30 },
            new() { InterviewId = 11, PanelUserId = 6, OverallScore = 70 },
            new() { InterviewId = 11, PanelUserId = 7, OverallScore = 80, PanelRole = "Chairperson" }
        ];
        Assert.Equal((decimal)expected, RecruitmentTalentRepository.ScoringReference(admin, interview, rows).Total);
        Assert.Null(RecruitmentTalentRepository.ScoringReference(admin, interview, rows.Take(2)).Total);
        Assert.Null(RecruitmentTalentRepository.ScoringReference(admin, interview, [rows[0], rows[1], rows[1]]).Total);
    }

    [Fact]
    public void Signed_gaps_cannot_cancel_absolute_error_and_no_pairs_is_not_perfect_agreement()
    {
        Assert.Equal(new PanelAgreement(0, null, null), InterviewScoring.Agreement([]));
        Assert.Equal(new PanelAgreement(3, 6, -2), InterviewScoring.Agreement([6, -9, -3]));
        Assert.Equal(new PanelAgreement(2, 10, 0), InterviewScoring.Agreement([10, -10]));
    }
}
