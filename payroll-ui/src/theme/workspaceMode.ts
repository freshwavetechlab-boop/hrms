import { createContext, useContext, useState } from 'react'

export const WindowsMode = createContext(false)
export function useWindowsMode() { return useContext(WindowsMode) }

export function useWorkspaceMode(userId?: number) {
  const key = userId ? 'frevo.workspace.mode:' + userId : null
  const [windows, setWindows] = useState(() => {
    try { return !!key && sessionStorage.getItem(key) === 'windows' } catch { return false }
  })
  const selectMode = (enabled: boolean) => {
    setWindows(enabled)
    if (!key) return
    try {
      if (enabled) sessionStorage.setItem(key, 'windows')
      else sessionStorage.removeItem(key)
    } catch { /* In private storage mode the selection lives in React state. */ }
  }
  return { windows, selectMode }
}
