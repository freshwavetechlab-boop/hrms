import { useState } from 'react'
import type { User } from '../types'

export type ClassicRecordView = 'table' | 'cards'

export function useClassicRecordView(user: User, page: string) {
  const key = `ess.classic.records:${user.id}:${user.clientId ?? 'self'}:${page}`
  const [view, setView] = useState<ClassicRecordView>(() => {
    try { return sessionStorage.getItem(key) === 'cards' ? 'cards' : 'table' }
    catch { return 'table' }
  })
  const changeView = (next: ClassicRecordView) => {
    setView(next)
    try { sessionStorage.setItem(key, next) } catch { /* Keep the active view when storage is unavailable. */ }
  }
  return { view, changeView }
}
