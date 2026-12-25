export const soundPreferenceChanged = 'hrms:support-sound'
const key = (user: number) => `hrms:support-muted:${user}`
const fallback = new Map<number, boolean>()

export function supportMuted(user: number) {
  if (fallback.has(user)) return fallback.get(user)!
  try { return localStorage.getItem(key(user)) === '1' } catch { return false }
}

export function setSupportMuted(user: number, muted: boolean) {
  try {
    localStorage.setItem(key(user), muted ? '1' : '0')
    fallback.delete(user)
  } catch { fallback.set(user, muted) }
  window.dispatchEvent(new Event(soundPreferenceChanged))
}
