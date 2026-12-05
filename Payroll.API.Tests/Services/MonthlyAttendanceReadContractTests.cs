using System.Reflection;
using System.Reflection.Emit;
using System.Runtime.CompilerServices;
using Payroll.API.Repositories;
using Payroll.API.Services;
using Xunit;

namespace Payroll.API.Tests.Services;

public class MonthlyAttendanceReadContractTests
{
    [Theory]
    [InlineData("2026-02", 1, 31, "2026-02-01", "2026-02-28", 28)]
    [InlineData("2026-02", 26, 25, "2026-01-26", "2026-02-25", 31)]
    [InlineData("2026-02", 31, 30, "2026-01-31", "2026-02-27", 28)]
    [InlineData("2026-03", 31, 30, "2026-02-28", "2026-03-30", 31)]
    [InlineData("2028-02", 31, 30, "2028-01-31", "2028-02-28", 29)]
    [InlineData("2026-02", 31, 25, "2026-01-31", "2026-02-25", 26)]
    public void Payroll_days_follow_the_saved_cycle(string month, int start, int end, string expectedStart, string expectedEnd, int days)
    {
        var range = MonthlyPayrollCalendar.CycleRange(month, start, end);
        Assert.Equal(expectedStart, range.Start.ToString("yyyy-MM-dd"));
        Assert.Equal(expectedEnd, range.End.ToString("yyyy-MM-dd"));
        Assert.Equal(days, MonthlyPayrollCalendar.CycleDays(month, start, end));
        Assert.Equal(month, MonthlyPayrollCalendar.CycleForDate(range.Start, start, end).Month);
        Assert.Equal(month, MonthlyPayrollCalendar.CycleForDate(range.End, start, end).Month);
    }

    [Theory]
    [InlineData("")]
    [InlineData("2026-13")]
    [InlineData("2026-09-01")]
    [InlineData("bad-day")]
    public async Task Invalid_period_returns_without_database_access(string month)
    {
        var repository = new LeaveAttendanceRepository(null!);
        Assert.Empty(await repository.GetMonthlyAttendanceAsync(1, month));
    }

    [Fact]
    public void Monthly_read_does_not_invoke_schema_or_write_commands()
    {
        var method = typeof(LeaveAttendanceRepository).GetMethod(nameof(LeaveAttendanceRepository.GetMonthlyAttendanceAsync))!;
        var machine = method.GetCustomAttribute<AsyncStateMachineAttribute>()!.StateMachineType;
        var body = machine.GetMethod("MoveNext", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance)!;
        var calls = CalledMethods(body).ToList();
        Assert.Contains(calls, call => call.DeclaringType?.FullName == "Dapper.SqlMapper" && call.Name == "QueryAsync");
        Assert.DoesNotContain(calls, call => call.Name.StartsWith("Ensure", StringComparison.Ordinal)
            || call.Name.Contains("Initialize", StringComparison.Ordinal)
            || call.DeclaringType?.FullName == "Dapper.SqlMapper" && call.Name.StartsWith("Execute", StringComparison.Ordinal));
    }

    // Decode emitted call operands without opening a database. This guards the
    // read endpoint's schema/write boundary in the compiled async implementation.
    private static IEnumerable<MethodBase> CalledMethods(MethodInfo method)
    {
        var codes = typeof(OpCodes).GetFields(BindingFlags.Public | BindingFlags.Static)
            .Where(field => field.FieldType == typeof(OpCode))
            .Select(field => (OpCode)field.GetValue(null)!)
            .ToDictionary(code => unchecked((ushort)code.Value));
        var bytes = method.GetMethodBody()!.GetILAsByteArray()!;
        for (var index = 0; index < bytes.Length;)
        {
            ushort value = bytes[index++];
            if (value == 0xfe) value = (ushort)(0xfe00 | bytes[index++]);
            var code = codes[value];
            var size = code.OperandType switch
            {
                OperandType.InlineNone => 0,
                OperandType.ShortInlineBrTarget or OperandType.ShortInlineI or OperandType.ShortInlineVar => 1,
                OperandType.InlineVar => 2,
                OperandType.InlineI8 or OperandType.InlineR => 8,
                OperandType.InlineSwitch => 4 + 4 * BitConverter.ToInt32(bytes, index),
                _ => 4
            };
            if (code.OperandType == OperandType.InlineMethod)
            {
                var called = method.Module.ResolveMethod(BitConverter.ToInt32(bytes, index),
                    method.DeclaringType?.GetGenericArguments(), method.GetGenericArguments());
                if (called is not null) yield return called;
            }
            index += size;
        }
    }
}
