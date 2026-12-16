import { useCallback, useMemo, useState } from 'react'
import { Alert, Button, Card, Form, Input, Space } from 'antd'
import { FileTextOutlined, LogoutOutlined } from '@ant-design/icons'
import { requestJoiningCode, signOutJoining, verifyJoiningCode, type JoiningSignIn } from '../services/joiningOfferService'
import { publicRecruitmentEmployer } from '../utils/publicRecruitmentPresentation'
import PublicCandidateDocumentsPage from './PublicCandidateDocumentsPage'

export default function JoiningOfferSignInPage() {
  const legacyLinkHash = new URLSearchParams(window.location.search).get('offer')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [session, setSession] = useState<JoiningSignIn | null>(null)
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
          <div className="candidate-documents-heading"><h1>{session ? 'Your offers' : 'Review your offer'}</h1>
            <p>{session ? 'Choose the offer you want to review.' : challenge ? `Enter the code sent to ${email}.` : 'Enter the email address that received your offer letter.'}</p></div>
          {error && <Alert showIcon type="error" message={error} className="candidate-documents-signin-error" />}
          {session ? <Space direction="vertical" size="middle">
            {session.offers.map(offer => <Button key={offer.offerId} onClick={() => setOfferId(offer.offerId)}>{offer.positionTitle} · {offer.offerNumber}</Button>)}
            <Button icon={<LogoutOutlined />} onClick={signOut}>Sign out</Button>
          </Space> : <Form layout="vertical" onFinish={() => void (challenge ? verify() : sendCode())}>
            {challenge ? <Form.Item label="Verification code"><Input aria-label="Verification code" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
              value={code} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} /></Form.Item>
              : <Form.Item label="Email address"><Input aria-label="Email address" type="email" autoComplete="email" maxLength={190}
                value={email} onChange={event => setEmail(event.target.value)} /></Form.Item>}
            <Space wrap>
              <Button type="primary" htmlType="submit" loading={busy} disabled={challenge ? code.length !== 6 : !email.trim()}>{challenge ? 'Verify code' : 'Send code'}</Button>
              {challenge && <><Button type="link" disabled={busy} onClick={() => void sendCode()}>Resend code</Button>
                <Button type="link" disabled={busy} onClick={reset}>Change email</Button></>}
            </Space>
          </Form>}
        </Card>
      </div>
    </main>}
  </>
}
