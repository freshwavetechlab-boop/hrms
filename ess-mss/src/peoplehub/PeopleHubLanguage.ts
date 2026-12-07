import { createContext, useContext } from 'react'

export type Language = 'en' | 'hi'
export type PeopleHubPreferences = {
  enabled: boolean
  language: Language
  setLanguage: (language: Language) => void
  t: (english: string, hindi: string) => string
}

export const PeopleHubContext = createContext<PeopleHubPreferences>({
  enabled: false,
  language: 'en',
  setLanguage: () => undefined,
  t: english => english,
})

export function usePeopleHub() {
  return useContext(PeopleHubContext)
}
