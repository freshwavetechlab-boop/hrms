export function hooksRuntime() {
  const slots = [], timers = new Map()
  let cursor = 0, dirty = false, effects = [], timerId = 0
  const changed = (a, b) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]))
  const hooks = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { const value = typeof next === 'function' ? next(slots[i]) : next; if (!Object.is(value, slots[i])) { slots[i] = value; dirty = true } }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useMemo(build, dependencies) { const i = cursor++; if (!slots[i] || changed(slots[i].dependencies, dependencies)) slots[i] = { dependencies, value: build() }; return slots[i].value },
    useCallback(fn, dependencies) { return hooks.useMemo(() => fn, dependencies) },
    useEffect(fn, dependencies) { const i = cursor++; if (!slots[i] || changed(slots[i].dependencies, dependencies)) { const previous = slots[i]; slots[i] = { dependencies }; effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn() }) } },
  }
  return { hooks, render(fn) { let result, count = 0; do { dirty = false; cursor = 0; result = fn(); effects.splice(0).forEach(effect => effect()); if (++count > 40) throw new Error('Hooks did not settle') } while (dirty); return result },
    clock: { setTimeout(fn) { const id = ++timerId; timers.set(id, fn); return id }, clearTimeout(id) { timers.delete(id) }, dispatchEvent() {} },
    tick() { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()) }, close() { slots.forEach(slot => slot?.cleanup?.()) } }
}
