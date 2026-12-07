import { useEffect, useState } from 'react'
import { Alert, Button, Checkbox, Form, InputNumber, Select, Space } from 'antd'
import { getRosterSalaryComponents, type RosterSalaryComponent } from '../services/recruitmentDocumentService'
import RecruitmentSalaryComponentCreate from './RecruitmentSalaryComponentCreate'

type Amounts = Record<string, number | null>

export function offerSalaryAmounts(raw?: string): Amounts {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter(([id, amount]) => /^\d+$/.test(id) && (amount === null || typeof amount === 'number')))
  } catch { return {} }
}

export default function RecruitmentOfferSalaryBreakdown({ clientId, checked, amounts, disabled, readOnly, onChecked, onAmounts }: {
  clientId: number; checked: boolean; amounts: Amounts; disabled: boolean; readOnly: boolean
  onChecked: (enabled: boolean) => void; onAmounts: (amounts: Amounts) => void
}) {
  const [components, setComponents] = useState<RosterSalaryComponent[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const ids = Object.keys(amounts)

  useEffect(() => {
    if (!checked) return
    const controller = new AbortController()
    setLoading(true); setError('')
    void getRosterSalaryComponents(clientId, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (result.ok) setComponents(result.data)
      else setError(result.error || 'Unable to load salary components.')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [checked, clientId, retry])

  const options = components.map(({ id, name, code, category }) => ({
    value: String(id), label: `${name} (${code}) · ${category}`, disabled: ids.length >= 30 && !Object.hasOwn(amounts, id),
  }))
  return <section className="document-roster-offer-salary" aria-label="Offer salary breakdown">
    <Checkbox checked={checked} disabled={disabled} onChange={event => onChecked(event.target.checked)}>Include salary breakdown in offer letter</Checkbox>
    {checked && <>
      {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => setRetry(value => value + 1)}>Retry</Button>} />}
      <Space wrap align="end" className="document-roster-salary-picker">
        <Form.Item label="Salary components">
          <Select aria-label="Offer salary components" mode="multiple" value={ids} options={options} allowClear
            optionFilterProp="label" loading={loading} disabled={disabled} placeholder="Select salary components"
            onChange={next => onAmounts(Object.fromEntries(next.map(id => [id, amounts[id] ?? null])))} />
        </Form.Item>
        {!readOnly && <RecruitmentSalaryComponentCreate clientId={clientId} disabled={disabled || ids.length >= 30} onCreated={component => {
          if (!component.active) return
          setComponents(current => [...current.filter(item => String(item.id) !== String(component.id)), component])
          onAmounts({ ...amounts, [component.id]: null })
        }} />}
      </Space>
      <div className="document-roster-fields document-roster-salary-amounts">{ids.map(id => {
        const component = components.find(item => String(item.id) === id)
        const label = `${component?.name || `Component ${id}`} (INR/month)`
        return <Form.Item key={id} label={label} required>
          <InputNumber aria-label={label} value={amounts[id]} min={0} max={999999999999.99} precision={2}
            disabled={disabled} onChange={amount => onAmounts({ ...amounts, [id]: amount })} />
        </Form.Item>
      })}</div>
    </>}
  </section>
}
