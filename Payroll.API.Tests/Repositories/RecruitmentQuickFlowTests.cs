using Payroll.API.Models;
using Payroll.API.Repositories;
using Payroll.API.Services;

namespace Payroll.API.Tests.Repositories;

public sealed class RecruitmentQuickFlowTests
{
    [Theory]
    [InlineData("Live", "Ready", 0, "Live", false)]
    [InlineData("Waiting", "Ready", 0, "Waiting", false)]
    [InlineData("Live", "Closing", 0, null, true)]
    [InlineData("Completed", "Ready", 0, null, true)]
    [InlineData("Live", "Ready", -30, null, false)]
    public void Room_status_belongs_only_to_the_current_session(string status, string mediaState, int offset, string? expected, bool closed)
    {
        var now = DateTime.UtcNow;
        var room = new RecruitmentInterview { RoomEndsAtUtc = now.AddMinutes(30) };
        var session = new InternalInterviewSession { Status = status, MediaState = mediaState, ScheduledEndUtc = now.AddMinutes(30 + offset) };
        RecruitmentTalentRepository.ApplyRoomStatus(room, session, now);
        Assert.Equal(expected, room.RoomStatus);
        Assert.Equal(closed, room.RoomClosed);
    }

    private static RecruitmentCandidate SavedProfile() => new()
    {
        Id = 19, ClientId = 4, CandidateCode = "C19", FirstName = "Test", LastName = "Person",
        Email = "Test@example.org", Phone = "+91 98765 43210"
    };

    [Theory]
    [InlineData("test@example.org", "09876543210", true, true)]
    [InlineData("TEST@example.org ", "9876543211", true, false)]
    [InlineData("new@example.org", "9876543210", false, true)]
    [InlineData("test@example.org", "", true, false)]
    [InlineData("test@example.org", "449876543210", true, false)]
    public void Profile_review_compares_normalized_contacts_without_changing_the_saved_values(string email, string phone, bool emailMatches, bool phoneMatches)
    {
        var saved = SavedProfile();
        var review = RecruitmentTalentRepository.ReviewQuickMatch(saved, new(4, 23, email, phone), false, "Open");
        Assert.Empty(review.BlockedReason);
        Assert.Equal(emailMatches, review.Profile!.EmailMatches);
        Assert.Equal(phoneMatches, review.Profile.PhoneMatches);
        Assert.Equal("Test Person", review.Profile.Name);
        Assert.Equal("+91 98765 43210", review.Profile.Phone);
        Assert.Equal("Test@example.org", saved.Email);
    }

    [Fact]
    public void Another_job_can_use_the_same_profile_but_duplicate_closed_and_restricted_applications_are_blocked()
    {
        var saved = SavedProfile();
        var lookup = new QuickCandidateLookup(4, 22, saved.Email, "9876543211");
        Assert.Contains("already applied", RecruitmentTalentRepository.ReviewQuickMatch(saved, lookup, true, "Open").BlockedReason);
        var next = lookup with { PositionId = 23 };
        Assert.Empty(RecruitmentTalentRepository.ReviewQuickMatch(saved, next, false, "Open").BlockedReason);
        foreach (var status in new[] { "Closed", "Cancelled", "Filled" })
            Assert.NotEmpty(RecruitmentTalentRepository.ReviewQuickMatch(saved, next, false, status).BlockedReason);
        saved.ProfileStatus = "Inactive";
        Assert.Contains("Inactive", RecruitmentTalentRepository.ReviewQuickMatch(saved, next, false, "Open").BlockedReason);
        saved.ProfileStatus = "Active";
        saved.ConsentStatus = "Revoked";
        Assert.Contains("revoked", RecruitmentTalentRepository.ReviewQuickMatch(saved, next, false, "Open").BlockedReason);
        saved.ConsentStatus = "Granted";
        saved.RetentionUntil = DateTime.UtcNow.AddDays(-1);
        Assert.Contains("expired", RecruitmentTalentRepository.ReviewQuickMatch(saved, next, false, "Open").BlockedReason);
    }

    [Fact]
    public void Confirmation_requires_the_same_single_profile_client_and_saved_contacts()
    {
        var saved = SavedProfile();
        var confirmation = new QuickProfileConfirmation(4, saved.Email, "9876543211", "Test Person", saved.Email, saved.Phone);
        Assert.True(RecruitmentTalentRepository.StillMatchesConfirmation([saved], 19, confirmation));
        Assert.False(RecruitmentTalentRepository.StillMatchesConfirmation([], 19, confirmation));
        Assert.False(RecruitmentTalentRepository.StillMatchesConfirmation([saved, new()], 19, confirmation));
        Assert.False(RecruitmentTalentRepository.StillMatchesConfirmation([saved], 20, confirmation));
        Assert.False(RecruitmentTalentRepository.StillMatchesConfirmation([saved], 19, confirmation with { ClientId = 9 }));
        saved.Phone = "9123456789";
        Assert.False(RecruitmentTalentRepository.StillMatchesConfirmation([saved], 19, confirmation));
    }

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
