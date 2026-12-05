import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Col, Form, Input, InputNumber, Row, Select } from 'antd'
import { getPfWageCeilings, publishPfWageCeiling, type PfWageCeilingVersion } from '../services/pfPolicyService'
import { isSelectedClientUser } from '../utils/clientAccess'
import { useAuthSession } from './AuthGate'
import DataTable from './DataTable'

type AmountPeriod = 'Monthly' | 'Yearly'
const maximumMonthlyCeiling = 1_000_000_000
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 })

export default function PfWageCeilings({ onMessage }: { onMessage: (message: string) => void }) {
  const user = useAuthSession()?.user
  const canRead = !!user?.isActive && user.id > 0 && !user.mustChangePassword && user.permissions.includes('tax.statutory.manage')
  const canPublish = canRead && user.clientId == null && !isSelectedClientUser(user)
  const [history, setHistory] = useState<{ rows: PfWageCeilingVersion[]; error: string } | null>(null)
  const [reload, setReload] = useState(0)
  const [effectiveFrom, setEffectiveFrom] = useState('')
  const [amountPeriod, setAmountPeriod] = useState<AmountPeriod>('Monthly')
  const [amount, setAmount] = useState<number | null>(null)
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const publishPending = useRef(false)
  const amountInPaise = amount == null ? 0 : Math.round(amount * 100)
  const monthlyWageCeiling = amountPeriod === 'Yearly' ? Math.round(amountInPaise / 12) / 100 : amountInPaise / 100
  const validAmount = Number.isSafeInteger(amountInPaise) && monthlyWageCeiling > 0 && monthlyWageCeiling <= maximumMonthlyCeiling
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)

  useEffect(() => {
    if (!canRead) return
    let active = true
    void getPfWageCeilings().then(result => {
      if (active) setHistory(result.ok
        ? { rows: result.data, error: '' }
        : { rows: [], error: result.error || 'Could not load global PF wage ceilings.' })
    })
    return () => { active = false }
  }, [canRead, reload, user?.id])

  const publish = async () => {
    if (!canPublish || !validAmount || !validDate || publishPending.current || !history) return
    publishPending.current = true
    setSaving(true)
    setSaveError('')
    try {
      const result = await publishPfWageCeiling({ effectiveFrom, monthlyWageCeiling })
      const version = result.data
      if (!result.ok || !version) return setSaveError(result.error || 'Could not publish the global PF wage ceiling.')
      setHistory(current => ({ rows: [...(current?.rows ?? []).filter(row => row.id !== version.id), version], error: current?.error ?? '' }))
      setEffectiveFrom('')
      setAmount(null)
      setAmountPeriod('Monthly')
      onMessage('Global PF wage ceiling published.')
    } finally {
      publishPending.current = false
      setSaving(false)
    }
  }

  if (!canRead) return <Alert type="info" showIcon message="Statutory setup permission is required to view global PF wage ceilings." />

  return <section className="pf-policy-versions" aria-label="Global PF wage ceiling">
    {canPublish && <Form component="div" className="card pf-wage-ceiling-editor" layout="vertical" disabled={saving}>
      <Row gutter={[12, 12]} align="bottom">
        <Col xs={24} sm={12} lg={6}><Form.Item label="Effective from" htmlFor="pf-ceiling-effective-from" required>
          <Input id="pf-ceiling-effective-from" type="date" value={effectiveFrom} onChange={event => setEffectiveFrom(event.target.value)} />
        </Form.Item></Col>
        <Col xs={12} sm={6}><Form.Item label="Amount period" htmlFor="pf-ceiling-period">
          <Select<AmountPeriod> id="pf-ceiling-period" value={amountPeriod} onChange={setAmountPeriod} options={[{ value: 'Monthly', label: 'Monthly' }, { value: 'Yearly', label: 'Yearly' }]} />
        </Form.Item></Col>
        <Col xs={12} sm={6}><Form.Item label="Wage ceiling (₹)" htmlFor="pf-ceiling-amount" required>
          <InputNumber id="pf-ceiling-amount" min={0.01} max={maximumMonthlyCeiling * (amountPeriod === 'Yearly' ? 12 : 1)} precision={2} value={amount} onChange={setAmount} />
        </Form.Item></Col>
        <Col xs={24} lg={6}><Button type="primary" loading={saving} disabled={!history || !validDate || !validAmount} onClick={() => void publish()}>Publish wage ceiling</Button></Col>
      </Row>
      {amountPeriod === 'Yearly' && validAmount && <p role="status">Monthly equivalent {rupees.format(monthlyWageCeiling)}</p>}
    </Form>}
    {saveError && <Alert type="error" showIcon message={saveError} />}
    {history?.error && <Alert type="error" showIcon message={history.error}
      action={<Button size="small" disabled={saving} onClick={() => { setHistory(null); setReload(value => value + 1) }}>Retry</Button>} />}
    <DataTable rows={[...(history?.rows ?? [])].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.versionNumber - a.versionNumber)}
      loading={!history} fillHeight hideSearch hideExport title="Wage ceiling history" getRowId={row => row.id}
      emptyText={history?.error ? 'History could not be loaded.' : 'No global PF wage ceilings configured.'}
      columns={[
        { key: 'versionNumber', label: 'Version', width: 80, render: row => `v${row.versionNumber}` },
        { key: 'effectiveFrom', label: 'Effective from', width: 110, value: row => row.effectiveFrom.slice(0, 10) },
        { key: 'monthlyWageCeiling', label: 'Monthly wage ceiling', width: 140, render: row => rupees.format(row.monthlyWageCeiling) },
      ]} />
  </section>
}
