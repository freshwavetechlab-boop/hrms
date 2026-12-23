// A rule lives in the template formula. Only rewrite a simple IF guard, never
// guess the meaning of a condition embedded in arithmetic or a compound test.
export function employeeRuleTokens(expression: string) {
  return [...new Set(expression.toUpperCase().match(/\b(?:SKILL|DESIGNATION|EMPLOYEE_TYPE)_IS_[A-Z0-9_]+\b/g) ?? [])]
}

export function employeeRuleBranch(expression: string, token: string) {
  let start = 0
  let end = expression.trimEnd().length
  while (start < end) {
    const head = /^\s*=?\s*IF\s*\(\s*((?:SKILL|DESIGNATION|EMPLOYEE_TYPE)_IS_[A-Z0-9_]+)\s*,\s*/i.exec(expression.slice(start, end))
    if (!head || expression[end - 1] !== ')') return
    const valueStart = start + head[0].length
    let depth = 0, separator = -1
    for (let pos = valueStart; pos < end - 1; pos++) {
      const char = expression[pos]
      if (char === '(') depth++
      else if (char === ')') depth--
      else if (char === ',' && depth === 0) separator = pos
      if (depth < 0) return
    }
    if (separator < 0 || depth) return
    const fallback = expression.slice(separator + 1, end - 1).trim()
    if (head[1].toUpperCase() === token) {
      return {
        value: expression.slice(valueStart, separator).trim(),
        update: (value: string) => expression.slice(0, valueStart) + value + expression.slice(separator),
        remove: () => expression.slice(0, start) + fallback + expression.slice(end),
      }
    }
    start = expression.indexOf(fallback, separator + 1)
    end = start + fallback.length
  }
}

export function withEmployeeRule(expression: string, token: string, amount: string) {
  const value = amount.trim().replace(/^=\s*/, '')
  const branch = employeeRuleBranch(expression, token)
  if (branch) return branch.update(value)
  if (employeeRuleTokens(expression).includes(token)) return value // edit the complete expression
  return 'IF(' + token + ', ' + value + ', ' + (expression.trim().replace(/^=\s*/, '') || '0') + ')'
}
