using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentQuickFlowTests
{
    [Theory]
    [InlineData("test@example.org", "9876543210", true)]
    [InlineData("test@example.org", "", true)]
    [InlineData("", "9876543210", true)]
    [InlineData("", "449876543210", false)]
    [InlineData("other@example.org", "9876543210", false)]
    [InlineData("test@example.org", "1111111111", false)]
    [InlineData("", "", false)]
    public void Reuse_requires_consistent_contacts(string email, string phone, bool expected)
    {
        var person = new RecruitmentCandidate { Email = "TEST@Example.org", Phone = "+91 98765 43210", ProfileStatus = "Active" };
        Assert.Equal(expected, RecruitmentTalentRepository.MatchesQuickIdentity(person, email, phone));
        person.ProfileStatus = "Archived";
        Assert.False(RecruitmentTalentRepository.MatchesQuickIdentity(person, email, phone));
    }

    [Theory]
    [InlineData("Screening", true)]
    [InlineData("Interview", true)]
    [InlineData("Offer", false)]
    [InlineData("Completed", false)]
    [InlineData("Joining", false)]
    public void Only_manual_screening_moves_have_advisory_ats(string target, bool allowed)
    {
        Assert.Equal(allowed, RecruitmentQuickPipelinePolicy.ManualReview(true, target));
        Assert.False(RecruitmentQuickPipelinePolicy.ManualReview(false, target));
    }

    [Fact]
    public void Planning_distinguishes_open_closed_and_completed_rounds()
    {
        var context = new RecruitmentInterviewSchedulingContext();
        RecruitmentTalentRepository.FillQuickSchedule(context, []);
        Assert.Equal("Round 1", context.RoundCode);
        var item = new RecruitmentInterview { Id = 12, RoundCode = "Interview Coordination", Status = "Scheduled",
            Mode = "Virtual", LocationOrLink = InternalInterviewPolicy.InternalDestination };
        RecruitmentTalentRepository.FillQuickSchedule(context, [item]);
        Assert.Equal(12, context.ActiveInterviewId);
        Assert.True(context.ActiveInternalRoom);
        item.RoomClosed = true;
        context = new();
        RecruitmentTalentRepository.FillQuickSchedule(context, [item]);
        Assert.Null(context.ActiveInterviewId);
        Assert.Equal("Round 2", context.RoundCode);
        item.Status = "Completed";
        RecruitmentTalentRepository.FillQuickSchedule(context, [item, new() { Status = "Cancelled" }]);
        Assert.Equal("Round 2", context.RoundCode);
        context = new() { RoundPlan = new() };
        RecruitmentTalentRepository.FillQuickSchedule(context, [item]);
        Assert.NotEmpty(context.SchedulingMessage);
    }
}
