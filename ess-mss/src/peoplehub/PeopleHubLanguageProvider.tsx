import { useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { PeopleHubContext } from './PeopleHubLanguage'
import type { Language, PeopleHubPreferences } from './PeopleHubLanguage'

export function PeopleHubLanguageProvider({ enabled, storageKey, children }: {
  enabled: boolean
  storageKey: string
  children: ReactNode
}) {
  const [preference, setPreference] = useState<Language>(() => {
    try { return localStorage.getItem(storageKey) === 'hi' ? 'hi' : 'en' }
    catch { return 'en' }
  })
  const language = enabled ? preference : 'en'
  const value = useMemo<PeopleHubPreferences>(() => ({
    enabled,
    language,
    setLanguage: next => {
      setPreference(next)
      try { localStorage.setItem(storageKey, next) } catch { /* The language still applies to this session. */ }
    },
    t: (english, hindi) => language === 'hi' ? hindi : english,
  }), [enabled, language, storageKey])

  return <PeopleHubContext.Provider value={value}>{children}</PeopleHubContext.Provider>
}
