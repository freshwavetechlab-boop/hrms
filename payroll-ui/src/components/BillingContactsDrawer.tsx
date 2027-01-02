import { useEffect, useState } from 'react'
import { Alert, Button, Card, Col, Drawer, Form, Input, Popconfirm, Row, Select, Space, Spin } from 'antd'
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { getJsonResult, putJson } from '../services/apiClient'
import type { BillingReportScopes } from '../utils/billingInvoiceLayout'
import { billingStates } from '../utils/billingStates'

type Contact = { scope: string; name: string; mobile: string; email: string; cc: string[] }
type Settings = { revision: number; contacts: Contact[] }

export default function BillingContactsDrawer({ clientId, clientName, onClose }: {
  clientId: number; clientName?: string; onClose: () => void
}) {
  const [form] = Form.useForm<Settings>()
  const [data, setData] = useState<{ scopes: BillingReportScopes; revision: number }>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const root = '/api/client-billing/invoice-template/'
  const query = '?clientId=' + clientId
  const entries: Contact[] = Form.useWatch('contacts', form) ?? []
  useEffect(() => {
    const request = new AbortController()
    const options = { loader: false, cache: 'no-store' as const, signal: request.signal }
    void Promise.all([
      getJsonResult<Settings | null>(root + 'contacts' + query, null, options),
      getJsonResult<BillingReportScopes | null>(root + 'scopes' + query, null, options),
    ]).then(([book, scope]) => {
      if (request.signal.aborted) return
      if (!book.ok || !book.data || !scope.ok || !scope.data) return setError(book.error || scope.error || 'Cannot load billing contacts.')
      setData({ scopes: scope.data, revision: book.data.revision })
      form.setFieldsValue(book.data)
    })
    return () => request.abort()
  }, [form, query])
  const scopes = data?.scopes
  const groups = [
    { label: 'Client', options: [{ label: 'Head office', value: 'office' }] },
    { label: 'Billing regions', options: (scopes?.regions ?? []).map(r => ({ label: r.name, value: 'region:' + r.id })) },
    { label: 'States', options: billingStates(scopes).map(s => ({ label: s.name, value: 'state:' + s.name })) },
    { label: 'Work locations', options: (scopes?.locations ?? []).map(s => ({ label: [s.name, s.state].filter(Boolean).join(' · '), value: 'location:' + s.id })) },
  ]
  async function save(values: Settings) {
    if (!data || saving) return
    setSaving(true)
    setError('')
    const result = await putJson(root + 'contacts' + query, { revision: data.revision,
      contacts: (values.contacts ?? []).map(c => ({ ...c, mobile: c.mobile || '', cc: c.cc ?? [] })) }, null as Settings | null, { toast: false })
    setSaving(false)
    if (result.ok && result.data) onClose()
    else setError(result.error || 'Unable to save contacts.')
  }
  return <Drawer open width={620} title={clientName ? 'Billing contacts · ' + clientName : 'Billing contacts'}
    onClose={saving ? undefined : onClose} closable={!saving} extra={<Button type="primary" disabled={!data} loading={saving} onClick={() => form.submit()}>Save contacts</Button>}>
    <Space direction="vertical" style={{ width: '100%' }} size="middle">
      <Alert type="info" showIcon message="For regional invoices we check the region contact first, then the work location and then the state. Head office receives the consolidated report only when selected." />
      {error && <Alert type="error" message={error} showIcon />}
      {!error && !data && <Spin />}
      <Form form={form} layout="vertical" disabled={!data || saving} onFinish={save}>
        <Form.List name="contacts">{(fields, { add, remove }) => <>
          {fields.map(({ key, name }) => <Card key={key} size="small" style={{ marginBottom: 12 }}
            title={'SPOC ' + (name + 1)} extra={<Popconfirm title="Remove this mapping when you save?" onConfirm={() => remove(name)}>
              <Button type="text" danger icon={<DeleteOutlined />} aria-label={'Remove contact ' + (name + 1)} /></Popconfirm>}>
            <Form.Item label="Send invoices for" name={[name, 'scope']} rules={[{ required: true }]}>
              <Select showSearch optionFilterProp="label" placeholder="Choose head office, region, state or location"
                options={groups.map(g => ({ ...g, options: g.options.map(o => ({ ...o, disabled: entries.some((e, i) => i !== name && e?.scope === o.value) })) }))} />
            </Form.Item>
            <Row gutter={12}>
              <Col xs={24} sm={13}><Form.Item name={[name, 'name']} label="SPOC name" rules={[{ required: true, whitespace: true }]}><Input maxLength={120} /></Form.Item></Col>
              <Col xs={24} sm={11}><Form.Item name={[name, 'mobile']} label="Mobile"><Input type="tel" maxLength={30} /></Form.Item></Col>
            </Row>
            <Form.Item name={[name, 'email']} label="To" rules={[{ type: 'email', required: true }]}><Input maxLength={254} /></Form.Item>
            <Form.Item name={[name, 'cc']} label="CC" rules={[{ type: 'array', defaultField: { type: 'email' } }]}>
              <Select mode="tags" tokenSeparators={[';', ',', ' ']} placeholder="Add email addresses" open={false} />
            </Form.Item>
          </Card>)}
          <Button block icon={<PlusOutlined />} onClick={() => add({ cc: [] })}>Add billing contact</Button>
        </>}</Form.List>
      </Form>
    </Space>
  </Drawer>
}
