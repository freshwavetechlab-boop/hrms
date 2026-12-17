import { useEffect, useRef, useState } from 'react'
import { DownloadOutlined, EyeOutlined, FilePdfOutlined } from '@ant-design/icons'
import { essApi } from '../services/essApi'
import type { ProfileOfferLetter } from '../types'

type Translate = (english: string, hindi: string) => string

export function ProfileOfferLetters({ translate: t }: { translate: Translate }) {
  const [letters, setLetters] = useState<ProfileOfferLetter[]>([])
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)
  const [opening, setOpening] = useState<ProfileOfferLetter>()
  const [error, setError] = useState('')
  const requests = useRef<AbortController | null>(null)

  // Issued letters are read-only and independent of the employee upload checklist.
  useEffect(() => {
    const controller = new AbortController()
    requests.current = controller
    void essApi.profileOfferLetters(controller.signal).then(items => {
      if (!controller.signal.aborted) setLetters(items)
    }).catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [attempt])

  async function open(letter: ProfileOfferLetter, view: boolean) {
    const signal = requests.current?.signal
    if (opening || !signal || signal.aborted) return
    const tab = view ? window.open('', '_blank') : null
    if (view && !tab) {
      setError(t('Allow pop-ups to view the PDF, or use Download.', 'PDF देखने के लिए पॉप-अप की अनुमति दें या डाउनलोड करें।'))
      return
    }
    if (tab) tab.opener = null
    setError('')
    setOpening(letter)
    try {
      const file = await essApi.profileOfferPdf(letter, signal)
      if (signal.aborted) { tab?.close(); return }
      const url = URL.createObjectURL(file)
      window.setTimeout(() => URL.revokeObjectURL(url), 60000)
      if (tab) tab.location.replace(url)
      else {
        const link = document.createElement('a')
        link.href = url
        link.download = (letter.offerNumber || 'Offer letter').replace(/[<>:"/\\|?*]/g, '-') + '.pdf'
        link.click()
      }
    } catch {
      tab?.close()
      if (!signal.aborted) setError(t('Could not open this offer letter. Try again or contact HR.', 'ऑफ़र लेटर नहीं खुला। फिर कोशिश करें या HR से संपर्क करें।'))
    } finally {
      if (!signal.aborted) setOpening(undefined)
    }
  }

  if (failed) return <div className="profile-document-error" role="alert">
    <span>{t('Could not load offer letters.', 'ऑफ़र लेटर लोड नहीं हुए।')}</span>
    <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1) }}>{t('Retry', 'फिर कोशिश करें')}</button>
  </div>
  if (!letters.length) return null
  return <section className="profile-issued-offers">
    <h5><FilePdfOutlined /> {t('Offer letters issued by HR', 'HR द्वारा जारी ऑफ़र लेटर')}</h5>
    {letters.map(letter => <div key={`${letter.sourceType}:${letter.sourceId}`} className="profile-document-file" aria-busy={opening === letter}>
      <div><b>{letter.positionTitle || t('Offer letter', 'ऑफ़र लेटर')}</b><span>{letter.offerNumber}</span></div>
      <div>
        <button type="button" disabled={!!opening} onClick={() => void open(letter, true)}><EyeOutlined /> {t('View', 'देखें')}</button>
        <button type="button" disabled={!!opening} onClick={() => void open(letter, false)}><DownloadOutlined /> {t('Download', 'डाउनलोड करें')}</button>
      </div>
    </div>)}
    {error && <div className="profile-document-error" role="alert">{error}</div>}
  </section>
}
