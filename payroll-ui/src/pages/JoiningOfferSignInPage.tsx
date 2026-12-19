import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { Alert, Button, Card, Form, Input, Space } from 'antd'
import { FileTextOutlined, LogoutOutlined } from '@ant-design/icons'
import { joiningDigest, requestJoiningCode, signOutJoining, verifyJoiningCode, type JoiningSignIn, type JoiningOfferChoice } from '../services/joiningOfferService'
import { connectJoiningAdmin, type JoiningAdmin } from '../services/adminJoining'
import type { CandidateDocumentRequest } from '../services/publicCandidateDocumentService'
import { publicRecruitmentEmployer } from '../utils/publicRecruitmentPresentation'
import PublicCandidateDocumentsPage from './PublicCandidateDocumentsPage'

export default function JoiningOfferSignInPage() {
  const { token } = useParams()
  const [params] = useSearchParams()
  if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) return <LegacyDocumentLink key={token} token={token} />
  if (token && !token.startsWith('offer-')) return <PublicCandidateDocumentsPage token={token} />
  const hash = token ? null : params.get('offer')
  return <JoiningAccess key={token ?? hash ?? ''} token={token} legacyLinkHash={hash} />
}

function LegacyDocumentLink({ token }: { token: string }) {
  const [linkHash, setLinkHash] = useState<string>()
  // Standalone uploads still open directly. A protected roster link stays on this page for verification.
  return linkHash ? <JoiningAccess legacyLinkHash={linkHash} />
    : <PublicCandidateDocumentsPage token={token} onJoiningRequired={setLinkHash} />
}

function JoiningAccess({ token, legacyLinkHash }: { token?: string; legacyLinkHash: string | null }) {
  const [admin, setAdmin] = useState<JoiningAdmin | null>()
  const [endedLink, setEndedLink] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const end = () => {
      if (signal.aborted) return
      if (!token) { setAdmin(null); return }
      // Ending staff access must never fall through to a still-valid candidate bearer.
      setAdmin(undefined)
      void joiningDigest(token).then(hash => { setEndedLink(hash); setAdmin(null) })
    }
    void connectJoiningAdmin(signal, end).then(current => { if (!signal.aborted) setAdmin(current) })
    return () => controller.abort()
  }, [token])

  useEffect(() => {
    if (!admin) return
    const check = async () => {
      if (!document.hidden && !(await admin.check()).ok) admin.close()
    }
    const timer = window.setInterval(check, 30000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pagehide', admin.close)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pagehide', admin.close)
    }
  }, [admin])

  if (admin === undefined) return null
  if (admin) return <AdminDocuments admin={admin} token={token} link={legacyLinkHash} />
  if (endedLink) return <SignIn legacyLinkHash={endedLink} />
  return token ? <PublicCandidateDocumentsPage token={token} /> : <SignIn legacyLinkHash={legacyLinkHash} />
}

function AdminDocuments({ admin, token, link }: { admin: JoiningAdmin; token?: string; link: string | null }) {
  const [target, setTarget] = useState<{ link?: string; recipient?: string; offerId?: number }>()
  const [request, setRequest] = useState<CandidateDocumentRequest>()
  const [saved, setSaved] = useState(false)
  const [choices, setChoices] = useState<JoiningOfferChoice[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const revision = useRef(0)

  useEffect(() => {
    if (token) void joiningDigest(token).then(digest => setTarget({ link: digest }))
    else if (link !== null) setTarget({ link })
  }, [token, link])
  useEffect(() => {
    if (!target) return
    let active = true
    let checking = false
    let hasForm = false
    setBusy(true)
    setError('')
    const loadRequest = async () => {
      if (!active || checking || saving.current) return
      checking = true
      const current = revision.current
      try {
        const result = await admin.open(target)
        if (!active || current !== revision.current) return
        if (!result.data) {
          if (!hasForm) setError(result.error || 'This offer is unavailable.')
          return
        }
        setChoices(result.data.offers)
        setRequest(result.data.request)
        hasForm = Boolean(result.data.request)
      } finally {
        checking = false
        if (active) setBusy(false)
      }
    }
    const refresh = () => { if (hasForm && !document.hidden) void loadRequest() }
    void loadRequest()
    const timer = window.setInterval(refresh, 10000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [admin, target])

  const offerId = request?.offerReview?.offer?.id
  if (request && offerId && target) {
    const selected = { ...target, offerId }
    return <PublicCandidateDocumentsPage key={offerId} admin={{ request, saved,
      readFile: (id, signal) => admin.readFile(selected, id, signal),
      readPdf: (signal, download) => admin.readPdf(selected, signal, download),
      submit: async form => {
        saving.current = true
        revision.current++
        try {
          const result = await admin.submit(selected, form)
          if (result.ok && result.data?.status === 'Completed') {
            setSaved(true)
            setRequest(undefined)
            setTarget(selected)
          }
          return result
        } finally {
          saving.current = false
        }
      } }} />
  }
  if (token || link !== null) return <main className="candidate-documents-page">
    {error ? <Alert showIcon type="error" message={error} /> : <p>Loading your offer…</p>}
  </main>
  return <SignIn legacyLinkHash={null} lookup={{
    error, busy, choices, close: admin.close,
    find: async email => setTarget({ recipient: await joiningDigest(email.trim().toLowerCase()) }),
    select: id => setTarget({ ...target, offerId: id }),
  }} />
}

type Lookup = { busy: boolean; error: string; choices: JoiningOfferChoice[]; close: () => void
  find: (email: string) => Promise<void>; select: (id: number) => void }

function SignIn({ legacyLinkHash, lookup }: { legacyLinkHash: string | null; lookup?: Lookup }) {
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [session, setSession] = useState<JoiningSignIn | null>(null)
  const offers = lookup?.choices.length ? lookup.choices : session?.offers
  const [offerId, setOfferId] = useState<number>()
  const headers = useMemo(() => session && offerId ? {
    Authorization: `Bearer ${session.sessionToken}`, 'X-Joining-Offer': String(offerId),
  } : undefined, [session, offerId])

  const reset = useCallback(() => {
    setSession(null)
    setOfferId(undefined)
    setChallenge('')
    setCode('')
    setError('')
  }, [])

  const signOut = () => {
    if (session) void signOutJoining(session.sessionToken)
    reset()
  }

  const sendCode = async () => {
    if (lookup) return lookup.find(email)
    setBusy(true)
    setError('')
    const response = await requestJoiningCode(email, legacyLinkHash)
    if (response.data) { setChallenge(response.data.challengeToken); setCode('') }
    else setError(response.error)
    setBusy(false)
  }

  const verify = async () => {
    setBusy(true)
    setError('')
    const response = await verifyJoiningCode(challenge, code)
    if (response.data) {
      setSession(response.data)
      if (response.data.offers.length === 1) setOfferId(response.data.offers[0].offerId)
      setCode('')
      setChallenge('')
    } else setError(response.error)
    setBusy(false)
  }

  return <>
    <meta name="referrer" content="no-referrer" />
    {headers ? <>
      <div className="candidate-documents-session-actions">
        {session && session.offers.length > 1 && <Button onClick={() => setOfferId(undefined)}>All offers</Button>}
        <Button icon={<LogoutOutlined />} onClick={signOut}>Sign out</Button>
      </div>
      <PublicCandidateDocumentsPage key={offerId} token="joining" joiningHeaders={headers} onJoiningSessionEnded={reset} />
    </> : <main className="candidate-documents-page">
      <div className="candidate-documents-shell candidate-documents-signin">
        <header className="candidate-documents-brand"><FileTextOutlined />{publicRecruitmentEmployer}</header>
        <Card>
          <div className="candidate-documents-heading"><h1>{offers ? 'Your offers' : 'Review your offer'}</h1>
            <p>{offers ? 'Choose the offer you want to review.' : challenge ? `Enter the code sent to ${email}.` : 'Enter the email address that received your offer letter.'}</p></div>
          {(lookup?.error || error) && <Alert showIcon type="error" message={lookup?.error || error} className="candidate-documents-signin-error" />}
          {offers ? <Space direction="vertical" size="middle">
            {offers.map(offer => <Button key={offer.offerId} onClick={() => lookup ? lookup.select(offer.offerId) : setOfferId(offer.offerId)}>{offer.positionTitle} · {offer.offerNumber}</Button>)}
            <Button icon={<LogoutOutlined />} onClick={lookup?.close ?? signOut}>Sign out</Button>
          </Space> : <Form layout="vertical" onFinish={() => void (challenge ? verify() : sendCode())}>
            {challenge ? <Form.Item label="Verification code"><Input aria-label="Verification code" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
              value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} /></Form.Item>
              : <Form.Item label="Email address"><Input aria-label="Email address" type="email" autoComplete="email" maxLength={190}
                value={email} onChange={event => setEmail(event.target.value)} /></Form.Item>}
            <Space wrap>
              <Button type="primary" htmlType="submit" loading={lookup?.busy ?? busy} disabled={challenge ? code.length !== 6 : !email.trim()}>{lookup ? 'Continue' : challenge ? 'Verify code' : 'Send code'}</Button>
              {challenge && <><Button type="link" disabled={busy} onClick={() => void sendCode()}>Resend code</Button>
                <Button type="link" disabled={busy} onClick={reset}>Change email</Button></>}
            </Space>
          </Form>}
        </Card>
      </div>
    </main>}
  </>
}
