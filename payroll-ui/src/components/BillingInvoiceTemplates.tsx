import { useEffect, useId, useState } from 'react'
import { Alert, Button, Card, Checkbox, Col, Form, Input, Modal, Row, Segmented, Select, Space, Spin } from 'antd'
import { getJsonResult, putJson } from '../services/apiClient'
import type { BillingSalaryComponent } from '../types/payroll'
import type { BillingInvoiceDocument, BillingInvoiceTemplate } from '../utils/billingInvoiceLayout'
import { PageHeaderPortal } from './layout/AppPageHeader'
import InvoiceDesignerPreview from './InvoiceDesignerPreview'
import DataTable from './DataTable'
import WorkflowClientScope from './WorkflowClientScope'
import { toast } from './ToastProvider'
import './BillingInvoiceTemplateEditor.css'

type DesignerComponent = BillingSalaryComponent & { ratePercent: number | null }
type Charge = NonNullable<BillingInvoiceTemplate['chargeLabels']>[number]
type DesignerData = {
  states: string[]; components: DesignerComponent[]; gstRates: number[]; serviceChargeLabels: string[]
  effectiveMonth: string; issuer: Partial<BillingInvoiceDocument['issuer']>
}
const sampleCharges = [
  { componentCode: 'STAT_BONUS', label: 'Bonus', showWhenZero: true },
  { componentCode: 'EPF_ER', label: 'EPF', showWhenZero: false },
  { componentCode: 'ESIC_ER', label: 'ESIC', showWhenZero: false },
]
function newCharge(component: DesignerComponent): Charge {
  const sample = sampleCharges.find(c => c.componentCode === component.code)
  const name = sample?.label || component.name
  return { componentCode: component.code, showWhenZero: sample?.showWhenZero || false,
    label: component.ratePercent == null ? name : `${name} @ ${component.ratePercent}%` }
}
function defaultTaxMode(place?: string, issuerState?: string): BillingInvoiceTemplate['taxMode'] {
  if (!place?.trim() || !issuerState?.trim()) return ''
  return place.trim().toLowerCase() === issuerState.trim().toLowerCase() ? 'CGST_SGST' : 'IGST'
}

function ChargeSelector({ value = [], onChange, components, wageCode, disabled }: {
  value?: Charge[]; onChange?: (rows: Charge[]) => void; components: DesignerComponent[]; wageCode?: string; disabled: boolean
}) {
  const id = useId()
  const choices = components.filter(c => c.code !== wageCode)
  const options = choices.map(c => ({ value: c.code,
    label: `${c.name} (${c.code})${c.ratePercent == null ? '' : ' · ' + c.ratePercent + '%'}` }))
  for (const saved of value) {
    if (!options.some(o => o.value === saved.componentCode))
      options.push({ value: saved.componentCode, label: `${saved.componentCode} (previously saved)` })
  }
  const update = (code: string, patch: Partial<Charge>) =>
    onChange?.(value.map(c => c.componentCode === code ? { ...c, ...patch } : c))
  return <>
    <label htmlFor={id}>Salary components</label>
    <Select id={id} mode="multiple" showSearch optionFilterProp="label" disabled={disabled}
      placeholder="Select charge lines" value={value.map(c => c.componentCode)} options={options}
      onChange={(codes: string[]) => onChange?.(codes.flatMap(code => {
        const existing = value.find(c => c.componentCode === code)
        const component = choices.find(c => c.code === code)
        return existing ? [existing] : component ? [newCharge(component)] : []
      }))} />
    {value.map(row => <div className="billing-charge-editor-row" key={row.componentCode}>
      <label htmlFor={id + row.componentCode}>Printed label · {row.componentCode}
        <Input id={id + row.componentCode} value={row.label} maxLength={140} disabled={disabled}
          onChange={e => update(row.componentCode, { label: e.target.value })} />
      </label>
      <Checkbox checked={row.showWhenZero} disabled={disabled}
        onChange={e => update(row.componentCode, { showWhenZero: e.target.checked })}>Show zero amount</Checkbox>
    </div>)}
  </>
}

export default function BillingInvoiceTemplates() {
  const prompt = 'Select a client to configure its invoice template.'
  return <WorkflowClientScope workspace="billing-template" preference="billing.templates" testId="invoice-template-client"
    emptyText={prompt} emptyContent={<div className="billing-invoice-designer"><Alert type="info" message={prompt} />
      <InvoiceDesignerPreview template={{ wageRateLabel: 'Rate', chargeLabels: sampleCharges }} /></div>}>
    {clientId => <TemplateEditor key={clientId} clientId={clientId} />}
  </WorkflowClientScope>
}

function TemplateEditor({ clientId }: { clientId: number }) {
  const [form] = Form.useForm<BillingInvoiceTemplate>()
  const values = Form.useWatch([], { form, preserve: true }) as Partial<BillingInvoiceTemplate> | undefined
  const [revision, setRevision] = useState(0)
  const [designer, setDesigner] = useState<DesignerData>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedTemplate, setSavedTemplate] = useState<BillingInvoiceTemplate>()
  const [view, setView] = useState<'designer' | 'saved'>('designer')
  const [showSavedPreview, setShowSavedPreview] = useState(false)
  const [automaticTax, setAutomaticTax] = useState(true)
  const url = '/api/client-billing/invoice-template'
  const query = '?clientId=' + clientId

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal, loader: false }
    setLoading(true)
    setError('')
    setDesigner(undefined)
    setSavedTemplate(undefined)
    void Promise.all([
      getJsonResult<BillingInvoiceTemplate | null>(url + query, null, options),
      getJsonResult<DesignerData | null>(url + '/designer' + query, null, options),
    ]).then(([template, catalog]) => {
      if (controller.signal.aborted) return
      setLoading(false)
      if (!template.ok || !template.data || !catalog.ok || !catalog.data) {
        setError(template.error || catalog.error || 'Could not load the invoice template.')
        return
      }
      const saved = template.data, data = catalog.data
      const isNew = !saved.revision
      const wageCode = isNew ? data.components.find(c => c.code === saved.wageComponentCode)?.code
        ?? data.components.find(c => c.category.toLowerCase() === 'earning')?.code ?? '' : saved.wageComponentCode
      const defaults = sampleCharges.flatMap(s => {
        const item = data.components.find(c => c.code === s.componentCode && c.code !== wageCode)
        return item ? [newCharge(item)] : []
      })
      setDesigner(data)
      setAutomaticTax(!saved.taxMode)
      const initial = { ...saved, wageComponentCode: wageCode, wageRateLabel: saved.wageRateLabel || 'Rate',
        chargeLabels: !saved.restrictChargeLines && !saved.chargeLabels?.length ? defaults : structuredClone(saved.chargeLabels ?? []),
        taxMode: saved.taxMode || defaultTaxMode(saved.placeOfSupply, data.issuer.state) }
      setSavedTemplate(isNew ? initial : saved)
      form.setFieldsValue(initial)
    })
    return () => controller.abort()
  }, [query, revision, form])

  async function save(values: BillingInvoiceTemplate) {
    if (!designer || loading || saving) return
    setSaving(true)
    setError('')
    const result = await putJson(url + query, { ...values, clientId, revision: savedTemplate?.revision ?? 0, restrictChargeLines: true,
      workOrderDate: values.workOrderDate || null }, null as BillingInvoiceTemplate | null, { toast: false })
    setSaving(false)
    if (result.ok && result.data) {
      setSavedTemplate(result.data)
      form.setFieldsValue(structuredClone(result.data))
      toast.success('Invoice template saved.')
    } else setError(result.error || 'Could not save the template.')
  }

  const components = designer?.components ?? []
  const wageOptions = components.map(c => ({ value: c.code, label: `${c.name} (${c.code})` }))
  if (values?.wageComponentCode && !wageOptions.some(o => o.value === values.wageComponentCode))
    wageOptions.push({ value: values.wageComponentCode, label: values.wageComponentCode + ' (previously saved)' })
  const states = [...(designer?.states ?? [])]
  if (values?.placeOfSupply && !states.includes(values.placeOfSupply)) states.push(values.placeOfSupply)
  const rates = designer?.gstRates ?? []
  const rateSuffix = rates.length ? ' · ' + rates.map(rate => rate + '%').join(', ') : ''
  const splitLabel = rates.length === 1 ? `CGST ${rates[0] / 2}% + SGST ${rates[0] / 2}%` : 'CGST + SGST' + rateSuffix
  const disabled = !designer || loading || saving
  return <>
    <PageHeaderPortal slot="billing-template-view-controls">
      <Segmented aria-label="Invoice template views" value={view} disabled={saving}
        options={[{ label: 'Designer', value: 'designer' }, { label: 'Templates', value: 'saved' }]}
        onChange={next => setView(next === 'saved' ? 'saved' : 'designer')} />
    </PageHeaderPortal>
    {view === 'designer' && <PageHeaderPortal slot="billing-template-page-controls">
      <Button type="primary" disabled={disabled} loading={saving} onClick={() => form.submit()}>Save template</Button>
    </PageHeaderPortal>}
    {error && <Alert type="error" showIcon message={error} action={<Button disabled={saving} onClick={() => setRevision(n => n + 1)}>Reload template</Button>} />}
    <div className="billing-invoice-designer" hidden={view !== 'designer'}>
      <div>{loading && <Spin aria-label="Loading invoice settings" />}
        <Form form={form} layout="vertical" hidden={!designer} onFinish={save} disabled={disabled} className="billing-template-form">
          <Card size="small" title="Bill to">
            <Row gutter={12}>
              <Col xs={24} md={12}><Form.Item name="billToName" label="Client billing name"><Input maxLength={200} /></Form.Item></Col>
              <Col xs={24} md={12}><Form.Item name="gstin" label="Client GSTIN"><Input maxLength={15} /></Form.Item></Col>
              <Col span={24}><Form.Item name="billToAddress" label="Billing address"><Input.TextArea rows={2} /></Form.Item></Col>
              <Col xs={24} md={12}><Form.Item name="placeOfSupply" label="Place of supply">
                <Select showSearch allowClear optionFilterProp="label" placeholder="Select state" options={states.map(s => ({ value: s, label: s }))}
                  onChange={(place?: string) => { if (automaticTax) form.setFieldValue('taxMode', defaultTaxMode(place, designer?.issuer.state)) }} />
              </Form.Item></Col>
              <Col xs={24} md={12}><Form.Item name="taxMode" label="GST on invoice"
                extra={designer?.effectiveMonth && rates.length > 0 ? 'Billing rule · ' + designer.effectiveMonth : undefined}>
                <Select placeholder="Select GST type" options={[{ value: 'IGST', label: 'IGST' + rateSuffix },
                  { value: 'CGST_SGST', label: splitLabel }]} onChange={() => setAutomaticTax(false)} />
              </Form.Item></Col>
            </Row>
          </Card>
          <Card size="small" title="Contract and service">
            <Row gutter={12}>
              <Col xs={24} md={12}><Form.Item name="loaNumber" label="LOA / work order number"><Input /></Form.Item></Col>
              <Col xs={24} md={12}><Form.Item name="workOrderDate" label="Work order date"><Input type="date" /></Form.Item></Col>
              <Col xs={24} md={12}><Form.Item name="serviceDescription" label="Service description"><Input /></Form.Item></Col>
              <Col xs={24} md={12}><Form.Item name="sac" label="SAC code"><Input inputMode="numeric" maxLength={6} /></Form.Item></Col>
              <Col xs={24} md={12}><Form.Item name="wageComponentCode" label="Wage component">
                <Select showSearch optionFilterProp="label" placeholder="Select salary component" options={wageOptions}
                  onChange={code => form.setFieldValue('chargeLabels', (form.getFieldValue('chargeLabels') ?? []).filter((row: Charge) => row.componentCode !== code))} />
              </Form.Item></Col>
              <Col xs={24} md={12}><Form.Item name="wageRateLabel" label="Printed heading for rate and wages">
                <Input maxLength={100} placeholder="Rate" /></Form.Item></Col>
            </Row>
          </Card>
          <Card size="small" title="Charge labels on the invoice">
            <Form.Item name="chargeLabels" rules={[{ validator: (_, rows: Charge[] = []) => rows.every(row => row.label.trim())
              ? Promise.resolve() : Promise.reject(new Error('Enter a printed label for each selected charge.')) }]}>
              <ChargeSelector disabled={disabled} components={components} wageCode={values?.wageComponentCode} />
            </Form.Item>
          </Card>
        </Form>
      </div>
      {view === 'designer' && <InvoiceDesignerPreview template={values ?? { wageRateLabel: 'Rate' }} issuer={designer?.issuer}
        serviceChargeLabels={designer?.serviceChargeLabels} gstRates={rates}
        onWageLabelChange={disabled ? undefined : text => form.setFieldValue('wageRateLabel', text)}
        onChargeLabelChange={disabled ? undefined : (code, label) => {
          const rows: Charge[] = form.getFieldValue('chargeLabels') || []
          form.setFieldValue('chargeLabels', rows.map(row => row.componentCode === code ? { ...row, label } : row))
        }} />}
    </div>
    {view === 'saved' && <Card size="small" title="Invoice templates">
      <DataTable<BillingInvoiceTemplate> rows={savedTemplate ? [savedTemplate] : []} loading={loading} hideSearch
        getRowId={row => row.clientId} rowLabel="templates" exportFileName={`${savedTemplate?.billToName || 'Client'} - invoice template`}
        emptyText="Invoice template unavailable."
        columns={[
          { key: 'billToName', label: 'Template', wrap: true, value: row => `${row.billToName} · Invoice` },
          { key: 'placeOfSupply', label: 'Place of supply' },
          { key: 'loaNumber', label: 'LOA / work order', wrap: true },
          { key: 'taxMode', label: 'GST on invoice', value: row => row.taxMode === 'CGST_SGST' ? 'CGST + SGST' : row.taxMode },
          { key: 'revision', label: 'Status', value: row => row.revision ? `Saved · revision ${row.revision}` : 'Default design' },
        ]} actions={() => <Space size={6}>
          <Button size="small" disabled={!designer} onClick={() => setView('designer')}>Edit</Button>
          <Button size="small" onClick={() => setShowSavedPreview(true)}>Preview</Button>
        </Space>} />
    </Card>}
    {showSavedPreview && savedTemplate && <Modal open width={850} title={savedTemplate.revision ? 'Saved invoice template' : 'Default invoice design'} onCancel={() => setShowSavedPreview(false)}
      footer={<Button onClick={() => setShowSavedPreview(false)}>Close</Button>}>
      <InvoiceDesignerPreview template={savedTemplate} issuer={designer?.issuer}
        serviceChargeLabels={designer?.serviceChargeLabels} gstRates={rates} />
    </Modal>}
  </>
}
