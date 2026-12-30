using Payroll.API.Models;
using Payroll.API.Services;
using static Payroll.API.Services.InternalInterviewPolicy;

namespace Payroll.API.Repositories;

public sealed partial class InternalInterviewRepository
{
    // Public event data always comes from this room's frozen snapshot, including private
    // negative IDs. A later edit to the position's bank cannot change an interview key.
    internal static InterviewQuestion? ChoiceQuestion(IReadOnlyList<InterviewQuestion> bank, InternalInterviewEvent turn)
    {
        if (turn.Kind != "question" || turn.QuestionEventId.HasValue) return null;
        return bank.FirstOrDefault(q => q.QuestionType == "MCQ" && turn.Source == "bank:" + q.Id);
    }

    internal static void AttachAskedChoices(IReadOnlyList<InterviewQuestion> bank, IEnumerable<InternalInterviewEvent> events)
    {
        foreach (var turn in events)
        {
            if (ChoiceQuestion(bank, turn) is not { } q) continue;
            turn.QuestionType = "MCQ";
            turn.Options = q.Options;
        }
    }

    internal static void ValidateSelection(InterviewQuestion question, string answer)
    {
        Require(question.QuestionType == "MCQ" && question.Options.Contains(answer, StringComparer.Ordinal),
            "Select one of the options shown for the current question.");
    }

    internal static InterviewDraftObservation GradeSelection(InterviewQuestion key, InternalInterviewEvent question, InternalInterviewEvent answer)
    {
        Require(question.Kind == "question" && question.Source == "bank:" + key.Id && answer.Kind == "answer" &&
            answer.Actor == "candidate" && question.InterviewId == answer.InterviewId && answer.QuestionEventId == question.Id,
            "The answer must belong to this question and interview.");
        ValidateSelection(key, answer.Text);
        Require(key.Options.Length == 4 && key.CorrectOptionIndex is >= 0 and < 4, "Review the saved answer key.");
        var matched = key.Options[key.CorrectOptionIndex!.Value] == answer.Text;
        return new(question.Id, answer.Id, matched ? "mcqCorrect" : "mcqIncorrect",
            matched ? "Matches the approved answer." : "Differs from the approved answer.", answer.Text);
    }
}
