import { Alert, Button, Space, Tag } from 'antd'
import { useCallback, useEffect, useRef, useState } from 'react'
import { apiRequest, readError } from '../../services/apiClient'

type Status = { status: string; phone?: string; qr?: string }

export default function WhatsAppConnection({id, changed, autoPair}: {id:number; changed:boolean; autoPair:boolean}) {
  const [state, setState] = useState<Status>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const check = useCallback(async (action: 'status'|'pair'|'stop') => {
    if (!id || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const response = await apiRequest('/api/communication-settings/providers/' + id + '/whatsapp/' + action, {
        method: 'POST', signal: controller.signal, loader: false, timeoutMs: 120000, cache:'no-store'
      })
      if (!response.ok) throw new Error(await readError(response))
      const next = await response.json() as Status
      if (!controller.signal.aborted) setState(next)
    } catch (err) {
      if (!controller.signal.aborted) {
        setState(undefined)
        setError(err instanceof Error ? err.message : 'Unable to reach WhatsApp.')
      }
    } finally {
      if (controller === pending.current) {
        pending.current = null
        setBusy(false)
      }
    }
  }, [id])
  useEffect(() => {
    // Defer until mounted so a development StrictMode remount cannot start two sessions.
    const timer = setTimeout(() => void check(autoPair ? 'pair' : 'status'), 10)
    return () => {clearTimeout(timer); pending.current?.abort(); pending.current = null}
  }, [check, autoPair])
  const waiting = ['qr_ready','initializing','authenticating','starting'].includes(state?.status ?? '')
  useEffect(() => {
    if (!waiting || changed) return
    const timer = setInterval(() => {if (document.visibilityState === 'visible') void check('status')}, 5000)
    return () => clearInterval(timer)
  }, [waiting, changed, check])
  if (!id || changed) return <Alert className="wide" type="info" showIcon message="Save this business number to link WhatsApp." />
  return <Space direction="vertical" className="wide">
    {error && <Alert type="error" showIcon message={error}/>}
    <Space wrap>
      <Tag color={state?.status === 'ready' ? 'green' : 'default'}>{state?.status === 'ready' ? 'Connected · +' + state.phone : state?.status?.replaceAll('_',' ') || (busy ? 'Checking…' : 'Unavailable')}</Tag>
      {!waiting && state?.status !== 'ready' && <Button type="primary" loading={busy} onClick={() => void check('pair')}>Link business WhatsApp</Button>}
      <Button disabled={busy} onClick={() => void check('status')}>Refresh status</Button>
      {(waiting || state?.status === 'ready' || error) && <Button disabled={busy} onClick={() => void check('stop')}>Stop session</Button>}
    </Space>
    {state?.qr && <><div>Open WhatsApp on the business phone. Go to Linked devices → Link a device and scan this code.</div>
      <img width={240} style={{maxWidth:'100%', background:'#fff', padding:8}} src={state.qr} alt="WhatsApp pairing QR code" /></>}
  </Space>
}
