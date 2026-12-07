import { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'
import { EssMessagingError, getEssPeople } from '../services/essMessagingService'
import type { EssChatRecipient, EssPerson } from '../services/essMessagingService'
import type { User } from '../types'
import { usePeopleHub } from './PeopleHubLanguage'
import './PeopleHubPeople.css'

const pageSize = 24
type DirectoryResult = { key: string; people: EssPerson[]; hasMore: boolean; error?: string }

export function PeopleHubPeople({ user, onChat }: { user: User; onChat: (recipient: EssChatRecipient) => void }) {
  const { enabled, t } = usePeopleHub()
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<DirectoryResult | null>(null)
  const [manager, setManager] = useState<EssPerson | null>(null)
  const query = search.trim()
  const key = JSON.stringify([user.id, user.clientId, query, page, retry])
  const current = result?.key === key ? result : null

  useEffect(() => {
    const request = new AbortController()
    const timer = window.setTimeout(() => {
      void getEssPeople(query, page * pageSize, pageSize, request.signal)
        .then(data => {
          if (request.signal.aborted) return
          setResult({ key, ...data })
          if (!query && page === 0) setManager(data.people.find(person => person.isManager) ?? null)
        }).catch((error: unknown) => {
          if (request.signal.aborted) return
          setResult({ key, people: [], hasMore: false, error: error instanceof EssMessagingError ? error.message : '' })
        })
    }, query ? 220 : 0)
    return () => { window.clearTimeout(timer); request.abort() }
  }, [key, page, query])

  const heading = t('People', 'सहकर्मी')
  const searchLabel = t('Search name, team or location', 'नाम, टीम या कार्यस्थल खोजें')
  const changeSearch = (next: string) => { setSearch(next); setPage(0) }
  const people = current?.people.filter(person => person.id !== manager?.id) ?? []
  const error = current?.error !== undefined
  const startChat = (person: EssPerson) => {
    if (!person.canChat) return
    if (person.managerUserId) onChat({ managerUserId: person.managerUserId })
    else if (person.employeeId) onChat({ employeeId: person.employeeId })
  }
  return <section className={`ph-people${enabled ? ' ph-people-animated' : ' ph-people-classic'}`} aria-label={heading}>
    <header className="ph-people-heading">
      {enabled && <div className="ph-people-title"><span aria-hidden="true">👥</span><h2>{heading}</h2></div>}
      <label className="ph-people-search">
        <span aria-hidden="true">⌕</span>
        <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={search} onChange={event => changeSearch(event.target.value)} />
      </label>
    </header>
    {manager && <div className="peoplehub-card ph-manager-card">
      <span className="ph-person-avatar" aria-hidden="true">{initials(manager.name)}</span>
      <div><span className="ph-manager-label">{t('Reporting manager', 'रिपोर्टिंग मैनेजर')}</span><h3>{manager.name}</h3>
        {manager.designation && <p>{manager.designation}</p>}
      </div>
      <button type="button" className="peoplehub-button" disabled={!manager.canChat} onClick={() => startChat(manager)}>
        {manager.canChat ? t('Chat with manager', 'मैनेजर से चैट करें') : t('Chat unavailable', 'चैट उपलब्ध नहीं')}
      </button>
    </div>}
    {error ? <div className="peoplehub-card ph-people-empty" role="alert">
      <h3>{current.error || t('Directory could not be loaded.', 'डायरेक्टरी लोड नहीं हो पाई।')}</h3>
      <button type="button" className="peoplehub-button" onClick={() => setRetry(count => count + 1)}>{t('Retry', 'फिर कोशिश करें')}</button>
    </div> : !current ? <div className="peoplehub-card ph-people-empty" role="status">{t('Loading directory…', 'डायरेक्टरी लोड हो रही है…')}</div>
      : people.length === 0 ? (query || !manager) && <div className="peoplehub-card ph-people-empty" role="status">
        <span className="ph-people-empty-icon" aria-hidden="true">{query ? '🔎' : '👋'}</span>
        <h3>{query ? t('No matching colleagues', 'खोज से कोई सहकर्मी नहीं मिला') : t('No colleagues to show', 'दिखाने के लिए कोई सहकर्मी नहीं हैं')}</h3>
        {query && <button type="button" className="peoplehub-button" onClick={() => changeSearch('')}>{t('Clear search', 'खोज हटाएँ')}</button>}
      </div> : <ul className="ph-people-grid" aria-label={t('Employee directory', 'कर्मचारी डायरेक्टरी')}>
        {people.map((person, index) => <li className="peoplehub-card ph-person-card" key={person.id} style={{ '--ph-person-delay': `${Math.min(index, 6) * 28}ms` } as CSSProperties}>
          <span className="ph-person-avatar" aria-hidden="true">{initials(person.name)}</span>
          <h3>{person.name}</h3>
          {person.designation && <p>{person.designation}</p>}
          {(person.department || person.workLocation) && <p>{[person.department, person.workLocation].filter(Boolean).join(' · ')}</p>}
          <button type="button" className="peoplehub-button" disabled={!person.canChat}
            aria-label={person.canChat ? t(`Chat with ${person.name}`, `${person.name} से चैट करें`) : t(`Chat unavailable for ${person.name}`, `${person.name} के लिए चैट उपलब्ध नहीं`)}
            onClick={() => startChat(person)}>{person.canChat ? t('Chat', 'चैट करें') : t('Chat unavailable', 'चैट उपलब्ध नहीं')}</button>
        </li>)}
      </ul>}
    {(page > 0 || current?.hasMore) && <nav className="ph-people-pagination" aria-label={t('Directory pages', 'डायरेक्टरी के पेज')}>
      <button type="button" className="peoplehub-button" disabled={!current || page === 0} onClick={() => setPage(value => value - 1)}>{t('Previous', 'पिछला')}</button>
      <span>{t(`Page ${page + 1}`, `पेज ${page + 1}`)}</span>
      <button type="button" className="peoplehub-button" disabled={!current?.hasMore} onClick={() => setPage(value => value + 1)}>{t('Next', 'अगला')}</button>
    </nav>}
  </section>
}

function initials(name: string) {
  return name.trim().split(/\s+/u).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase() || '👤'
}
