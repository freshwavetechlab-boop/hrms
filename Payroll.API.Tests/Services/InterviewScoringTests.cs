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
    private static List<InternalInterviewEvent> Events(string? band = "partial", string selected = "CRM")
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

    private static InternalInterviewEvent Recheck(string band = "partial")
    {
        var item = Events(band)[^1];
        item.Id = 9;
        item.EventKey = "review:2:grade";
        return item;
    }

    [Fact]
    public void Recheck_fills_only_the_missing_grade_without_counting_the_answer_twice()
    {
        var events = Events(null);
        var room = Room("AI");
        var original = events[^1].Text;
        var missing = InterviewScoring.Calculate(room, events);
        Assert.Null(missing.Total);
        Assert.Equal("missingGrade", missing.Items[0].Reason);
        Assert.True(missing.Items[0].CanRecheck);
        events.Add(new() { InterviewId = 11, Id = 8, Kind = "ai-recheck", EventKey = "request:review:2:grade",
            Actor = "panel:7", Source = "panel", QuestionEventId = 1 });
        Assert.Null(InterviewScoring.Calculate(room, events).Total);
        events.Add(Recheck());
        var marked = InterviewScoring.Calculate(room, events.AsEnumerable().Reverse());
        Assert.Equal(70m, marked.Total);
        Assert.Collection(marked.Items, open =>
        {
            Assert.Equal("partial", open.Result);
            Assert.Equal(2, open.Points);
            Assert.False(open.CanRecheck);
        }, choice => Assert.Equal(4, choice.Points));
        Assert.Equal(original, events.Single(e => e.EventKey == "review:2").Text);
    }

    [Theory]
    [InlineData("complete", 100)]
    [InlineData("contradicted", 40)]
    public void Recheck_cannot_replace_a_verified_grade_even_when_zero(string band, int total)
    {
        var events = Events(band);
        events.Add(Recheck());
        var marks = InterviewScoring.Calculate(Room(), events);
        Assert.Equal((decimal)total, marks.Total);
        Assert.Equal(band, marks.Items[0].Result);
        Assert.False(marks.Items[0].CanRecheck);
    }

    [Fact]
    public void Recheck_cannot_bypass_a_mislinked_or_out_of_order_original_review()
    {
        var room = Room();
        foreach (var invalidate in new Action<InternalInterviewEvent>[] {
            e => e.QuestionEventId = 3, e => e.Id = 1
        })
        {
            var events = Events(null);
            invalidate(events[^1]);
            Assert.False(InterviewScoring.Calculate(room, events).Items[0].CanRecheck);
            events.Add(Recheck());
            var marks = InterviewScoring.Calculate(room, events);
            Assert.Null(marks.Items[0].Points);
            Assert.Null(marks.Total);
        }
    }

    [Fact]
    public void Recheck_requires_original_feedback_and_verified_evidence_for_the_same_answer()
    {
        var events = Events(null);
        var room = Room();
        events.RemoveAt(events.Count - 1);
        events.Add(Recheck());
        var pending = InterviewScoring.Calculate(room, events);
        Assert.Null(pending.Total);
        Assert.Equal("pending", pending.Items[0].Result);
        Assert.False(pending.Items[0].CanRecheck);
        foreach (var invalidate in new Action<InternalInterviewEvent>[] {
            e => e.Id = 6, e => e.InterviewId = 12, e => e.QuestionEventId = 3, e => e.Actor = "panel:5",
            e => e.Source = "panel", e => e.EventKey = "review:4:grade", e => e.Text = "broken",
            e => e.Text = e.Text.Replace("ask for the budget", "invented answer"),
            e => e.Text = e.Text.Replace("\"budget\"", "\"invented criterion\"")
        })
        {
            events = Events(null);
            var grade = Recheck();
            invalidate(grade);
            events.Add(grade);
            var marks = InterviewScoring.Calculate(room, events);
            Assert.Null(marks.Items[0].Points);
            Assert.Null(marks.Total);
        }
    }

    [Theory]
    [InlineData("nothing")]
    [InlineData("N/A")]
    [InlineData("")]
    public void Placeholder_criteria_are_never_scored_or_rechecked(string placeholder)
    {
        var room = Room();
        var bank = room.Questions;
        bank[0].EvaluationCriteria = placeholder;
        room.QuestionsJson = JsonSerializer.Serialize(bank, Web);
        var marks = InterviewScoring.Calculate(room, Events(null));
        Assert.Null(marks.Total);
        Assert.Equal("missingCriteria", marks.Items[0].Reason);
        Assert.False(marks.Items[0].CanRecheck);
    }

    [Fact]
    public void An_evidenced_off_topic_response_scores_zero_but_a_missing_answer_does_not()
    {
        var events = Events();
        events[1].Text = "I would rather not answer this question.";
        events[^1].Text = JsonSerializer.Serialize(new[] { new InterviewDraftObservation(1, 2, "needsHumanReview",
            "The candidate declined to answer.", events[1].Text, "budget", RubricBand: "offTopic") }, Web);
        var marks = InterviewScoring.Calculate(Room(), events);
        Assert.Equal(40m, marks.Total);
        Assert.Equal("offTopic", marks.Items[0].Result);
        Assert.Equal(0, marks.Items[0].Points);
        Assert.False(marks.Items[0].CanRecheck);
        events.RemoveAt(1);
        Assert.Null(InterviewScoring.Calculate(Room(), events).Total);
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
