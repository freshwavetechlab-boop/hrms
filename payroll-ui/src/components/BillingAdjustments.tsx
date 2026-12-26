import { useEffect, useState } from 'react'
import { Alert, Button, Card, Checkbox, Col, Drawer, Form, Input, InputNumber, Row, Select, Space, Spin, Tag } from 'antd'
import { PlusOutlined, DeleteOutlined } from '@ant-design/icons'
import { clientChoice, clientSelectProps } from './ClientOption'
import { getJsonResult, putJson } from '../services/apiClient'
import type { Client } from '../types/payroll'
import type { BillingReportScopes } from '../utils/billingInvoiceLayout'

type Line = { reason: string; direction: 'Addition' | 'Deduction'; amount: number | null; gst: boolean; serviceCharge: boolean }
type Rates = { gstRate: number | null; serviceRate: number | null }
type Sheet = { clientId: number; regionId: number | null; month: string; revision: number; lines: Line[]
  rates: Rates; previousRates?: Rates | null }
type Props = { clients: Client[]; initialClientId: number; disabled: boolean }
const emptyLine = (): Line => ({ reason: '', amount: null, direction: 'Addition', gst: false, serviceCharge: false })
const rate = (value: number | null) => value == null ? 'No common rate' : value + '%'

export default function BillingAdjustments({ clients, initialClientId, disabled }: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <Button disabled={disabled} onClick={() => setOpen(true)}>Billing adjustments</Button>
    {open && <Editor clients={clients} initialClientId={initialClientId} close={() => setOpen(false)} />}
  </>
}

function Editor({ clients, initialClientId, close }: Omit<Props, 'disabled'> & { close: () => void }) {
  const [client, setClient] = useState(initialClientId || (clients.length === 1 ? clients[0].id : 0))
  const [month, setMonth] = useState('')
  const [region, setRegion] = useState<number>()
  const [scopes, setScopes] = useState<BillingReportScopes>()
  const [sheet, setSheet] = useState<Sheet>()
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const path = client && scopes && (!scopes.regionMode || region) && /^\d{4}-\d{2}$/.test(month)
    ? '/api/client-billing/adjustments?clientId=' + client + '&month=' + month + (region ? '&regionId=' + region : '') : ''
  useEffect(() => {
    if (!client) return
    const controller = new AbortController()
    void getJsonResult<BillingReportScopes | null>('/api/client-billing/invoice-template/scopes?clientId=' + client,
      null, { signal: controller.signal, loader: false }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok && result.data) setScopes(result.data)
      else setError(result.error || 'Could not load the billing regions.')
    })
    return () => controller.abort()
  }, [client])
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    void getJsonResult<Sheet | null>(path, null, { signal: controller.signal, loader: false }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok && result.data) setSheet(result.data)
      else setError(result.error || 'Unable to load adjustments.')
    })
    return () => controller.abort()
  }, [path])
  function reset() {
    setSheet(undefined)
    setError('')
    setSaved(false)
  }
  function edit(lines: Line[]) {
    if (!sheet) return
    setSheet({ ...sheet, lines })
    setDirty(true)
    setSaved(false)
    setError('')
  }
  function change(index: number, values: Partial<Line>) {
    if (sheet) edit(sheet.lines.map((line, i) => i === index ? { ...line, ...values } : line))
  }
  async function save() {
    if (!sheet || !path || saving) return
    if (sheet.lines.some(line => !line.reason.trim() || !line.amount || line.amount <= 0)) {
      setError('Enter a reason and a positive amount for each adjustment.')
      return
    }
    setSaving(true)
    setError('')
    try {
      const result = await putJson<Sheet, Sheet | null>(path, sheet, null)
      if (!result.ok || !result.data) { setError(result.error || 'Reload the adjustment list before retrying.'); return }
      setSheet(result.data)
      setDirty(false)
      setSaved(true)
    } catch { setError('Unable to confirm the save. Reload the month before retrying.') }
    finally { setSaving(false) }
  }
  function cancel() {
    if (!saving && (!dirty || window.confirm('Discard unsaved billing adjustments?'))) close()
  }
  const locked = dirty || saving
  return <Drawer open title="Billing adjustments" width={610} onClose={cancel} maskClosable={!locked}
    footer={<Space wrap><Button disabled={saving} onClick={cancel}>Close</Button>
      <Button type="primary" loading={saving} disabled={!dirty} onClick={() => void save()}>Save adjustments</Button></Space>}>
    <Form layout="vertical" component={false} disabled={saving}>
      <Form.Item label="Client">
        <Select placeholder="Choose client" {...clientSelectProps(clients.map(clientChoice))} value={client || undefined}
          disabled={locked || clients.length === 1} onChange={value => {
            if (value !== client) { reset(); setScopes(undefined); setRegion(undefined); setClient(value) }
          }} />
      </Form.Item>
      <Row gutter={12}>
        <Col xs={24} sm={10}><Form.Item label="Payroll month">
          <Input type="month" aria-label="Payroll month" disabled={locked} value={month}
            onChange={event => { reset(); setMonth(event.target.value) }} />
        </Form.Item></Col>
        <Col xs={24} sm={14}><Form.Item label="Billing region">
          <Select disabled={locked || !scopes?.regionMode} showSearch optionFilterProp="label" value={region}
            placeholder={scopes && !scopes.regionMode ? 'Entire client' : 'Choose region'}
            options={scopes?.regions.map(r => ({ value: r.id, label: r.name }))}
            onChange={id => { if (region !== id) { reset(); setRegion(id) } }} />
        </Form.Item></Col>
      </Row>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {scopes?.regionMode && !scopes.regions.length && <Alert type="info" message="Set up billing regions in Invoice Templates first." />}
        {error && <Alert type="error" message={error} showIcon />}
        {saved && <Alert type="success" message="Saved for this month. Refresh the Final Billing Report to see the updated totals." showIcon />}
        {!error && (!!client && !scopes || !!path && !sheet) && <Spin />}
        {sheet && <>
          <Alert type="info" showIcon message="Applied once to the invoice for this month. Employee pay stays unchanged."
            description="GST applies to the adjustment plus any selected service charge. Rates are saved with the adjustments." />
          {sheet.previousRates && <Alert type="warning" showIcon message="The billing rates have changed."
            description={`Saved rates were GST ${rate(sheet.previousRates.gstRate)} and service charge ${rate(sheet.previousRates.serviceRate)}. Saving again applies the rates shown below to all selected lines.`} />}
          {!sheet.lines.length && <span>{dirty ? 'Save to remove all adjustments for this month.' : 'No adjustments for this month.'}</span>}
          {sheet.lines.map((line, i) => <Card key={i} size="small" title={<Tag color={line.direction === 'Addition' ? 'green' : 'orange'}>{line.direction} {i + 1}</Tag>}
            extra={<Button type="text" danger icon={<DeleteOutlined />} aria-label={'Remove adjustment ' + (i + 1)}
              onClick={() => edit(sheet.lines.filter((_, index) => index !== i))} />}>
            <Row gutter={10}>
              <Col xs={24} sm={10}><Form.Item label="Type">
                <Select value={line.direction} options={['Addition', 'Deduction'].map(value => ({ value, label: value }))}
                  onChange={direction => change(i, { direction })} />
              </Form.Item></Col>
              <Col xs={24} sm={14}><Form.Item label="Amount (₹)">
                <InputNumber style={{ width: '100%' }} min={0.01} max={999999999.99} precision={2} value={line.amount}
                  onChange={amount => change(i, { amount })} />
              </Form.Item></Col>
            </Row>
            <Form.Item label="Reason shown on invoice">
              <Input maxLength={100} value={line.reason} onChange={e => change(i, { reason: e.target.value })} />
            </Form.Item>
            <Space wrap>
              <Checkbox checked={line.serviceCharge} disabled={saving || !line.serviceCharge && sheet.rates.serviceRate == null}
                onChange={e => change(i, { serviceCharge: e.target.checked })}>Service charge · {rate(sheet.rates.serviceRate)}</Checkbox>
              <Checkbox checked={line.gst} disabled={saving || !line.gst && sheet.rates.gstRate == null}
                onChange={e => change(i, { gst: e.target.checked })}>GST · {rate(sheet.rates.gstRate)}</Checkbox>
            </Space>
          </Card>)}
          <Button block icon={<PlusOutlined />} disabled={saving || sheet.lines.length >= 50}
            onClick={() => edit([...sheet.lines, emptyLine()])}>Add adjustment</Button>
        </>}
      </Space>
    </Form>
  </Drawer>
}
