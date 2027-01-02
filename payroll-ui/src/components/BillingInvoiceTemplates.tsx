import { useEffect, useId, useState } from 'react'
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons'
import { Alert, Button, Card, Checkbox, Col, Form, Input, Modal, Row, Segmented, Select, Space, Spin } from 'antd'
import BillingContactsDrawer from './BillingContactsDrawer'
import { billingStates, newStateRegions } from '../utils/billingStates'
import { getJsonResult, putJson } from '../services/apiClient'
import type { BillingSalaryComponent } from '../types/payroll'
import type { BillingInvoiceDocument, BillingInvoiceTemplate, BillingReportScopes, InvoiceBank, InvoiceCustomLayout } from '../utils/billingInvoiceLayout'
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
  canManageBank?: boolean
  deductionReasons?: string[]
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

function InvoiceLayoutEditor({ value, onChange, components, deductionReasons, wageCode }: {
  value?: InvoiceCustomLayout | null; onChange?: (layout: InvoiceCustomLayout | null) => void
  components: DesignerComponent[]; deductionReasons: string[]; wageCode?: string
}) {
  const id = useId()
  const update = (patch: Partial<InvoiceCustomLayout>) => { if (value) onChange?.({ ...value, ...patch }) }
  const wageKey = `component:${wageCode?.toUpperCase() ?? ''}`
  const options = [
    ...components.map(c => ({ value: `component:${c.code.toUpperCase()}`, label: `${c.name} (${c.code})` })),
    ...deductionReasons.map(code => ({ value: `deduction:${code}`, label: `Deduction · ${code.replaceAll('_', ' ')}` })),
  ]
  const used = new Set([...(value?.wageSources ?? []), ...(value?.lines.flatMap(line => line.sources) ?? [])])
  const sources = (selected: string[], label: string, change: (sources: string[]) => void) => <Select mode="multiple"
    showSearch optionFilterProp="label" aria-label={label} placeholder="Select billed sources" value={selected} onChange={change}
    options={[
      ...options.filter(item => (item.value !== wageKey && !used.has(item.value)) || selected.includes(item.value)),
      ...selected.filter(key => !options.some(item => item.value === key)).map(key => ({ value: key, label: key })),
    ]} />
  const editLine = (index: number, patch: Partial<InvoiceCustomLayout['lines'][number]>) =>
    update({ lines: value?.lines.map((line, i) => i === index ? { ...line, ...patch } : line) })
  const moveLine = (index: number, offset: number) => {
    if (!value) return
    const lines = [...value.lines]
    const [line] = lines.splice(index, 1)
    lines.splice(index + offset, 0, line)
    update({ lines })
  }
  return <div className="invoice-layout-editor">
    <label htmlFor={id}>Invoice layout</label>
    <Select id={id} value={value ? 'custom' : 'standard'} options={[
      { value: 'standard', label: 'Standard (default)' }, { value: 'custom', label: 'Custom template' },
    ]} onChange={mode => onChange?.(mode === 'standard' ? null : {
      name: '', showEmployeeBreakdown: true, wageLabel: '', wageSources: [], lines: [], baseTotalLabel: '',
      taxableTotalLabel: '', invoiceTotalLabel: '', showAmountInWords: true, showPaymentDetails: true, footerNote: '',
    })} />
    {value && <>
      <label>Template name <Input value={value.name} maxLength={100} onChange={e => update({ name: e.target.value })} /></label>
      <Checkbox checked={value.showEmployeeBreakdown} onChange={e => update({ showEmployeeBreakdown: e.target.checked })}>
        Show designation, rate, manpower and attendance
      </Checkbox>
      <label>Wages heading <Input value={value.wageLabel} maxLength={100} placeholder="Total wages"
        onChange={e => update({ wageLabel: e.target.value })} /></label>
      {!value.showEmployeeBreakdown && <div>
        <div className="invoice-field-label">Include in total wages</div>
        {sources(value.wageSources, 'Include in total wages', wageSources => update({ wageSources }))}
      </div>}
      <fieldset className="invoice-layout-lines">
        <legend>Grouped billing rows</legend>
        {value.lines.map((line, index) => <div className="invoice-layout-line" key={index}>
          <Input aria-label={`Printed row label ${index + 1}`} placeholder="Printed label" maxLength={140} value={line.label}
            onChange={e => editLine(index, { label: e.target.value })} />
          {sources(line.sources, `Billed sources for row ${index + 1}`, selected => editLine(index, { sources: selected }))}
          <div className="invoice-layout-line-actions">
            <Checkbox checked={line.showWhenZero} onChange={e => editLine(index, { showWhenZero: e.target.checked })}>Show zero amount</Checkbox>
            <Space size={4}>
              <Button size="small" aria-label={`Move row ${index + 1} up`} icon={<ArrowUpOutlined />} disabled={index === 0} onClick={() => moveLine(index, -1)} />
              <Button size="small" aria-label={`Move row ${index + 1} down`} icon={<ArrowDownOutlined />} disabled={index === value.lines.length - 1} onClick={() => moveLine(index, 1)} />
              <Button size="small" danger aria-label={`Remove row ${index + 1}`} icon={<DeleteOutlined />}
                onClick={() => update({ lines: value.lines.filter((_, i) => i !== index) })} />
            </Space>
          </div>
        </div>)}
        <Button icon={<PlusOutlined />} disabled={value.lines.length >= 100}
          onClick={() => update({ lines: [...value.lines, { label: '', sources: [], showWhenZero: false }] })}>Add billing row</Button>
      </fieldset>
      <label>Total before service charge <Input value={value.baseTotalLabel} maxLength={100} onChange={e => update({ baseTotalLabel: e.target.value })} /></label>
      <label>Taxable value heading <Input value={value.taxableTotalLabel} maxLength={100} onChange={e => update({ taxableTotalLabel: e.target.value })} /></label>
      <label>Invoice amount heading <Input value={value.invoiceTotalLabel} maxLength={100} onChange={e => update({ invoiceTotalLabel: e.target.value })} /></label>
      <Checkbox checked={value.showAmountInWords} onChange={e => update({ showAmountInWords: e.target.checked })}>Show amount in words</Checkbox>
      <Checkbox checked={value.showPaymentDetails} onChange={e => update({ showPaymentDetails: e.target.checked })}>Show bank details and billing emails</Checkbox>
      <label>Footer note <Input.TextArea rows={2} maxLength={1000} value={value.footerNote} onChange={e => update({ footerNote: e.target.value })} /></label>
    </>}
  </div>
}

function InvoiceBankEditor({ value, onChange, saved, layout }: {
  value?: InvoiceBank | null
  onChange?: (bank: InvoiceBank | null) => void
  saved?: InvoiceBank | null
  layout?: InvoiceCustomLayout | null
}) {
  return <div className="invoice-layout-editor">
    <Checkbox checked={!!value} onChange={e => onChange?.(e.target.checked
      ? saved ?? { bankName: '', accountNumber: '', ifsc: '', bankAddress: '' } : null)}>
      Use a different bank for this template
    </Checkbox>
    {layout?.showPaymentDetails === false
      ? <Alert type="info" showIcon message="Bank details are hidden. Turn on Show bank details and billing emails in Invoice design to print them." />
      : !value && <span>Uses the organization bank.</span>}
    {value && <>
      {layout?.footerNote && /\b(?:IFSC|account no\.?|account number|bank)\b/i.test(layout.footerNote) &&
        <Alert type="warning" showIcon message="Check the footer for old bank instructions before saving." />}
      <label>Bank name<Input autoComplete="off" value={value.bankName} maxLength={200}
        onChange={e => onChange?.({ ...value, bankName: e.target.value })} /></label>
      <Row gutter={[12, 8]}>
        <Col xs={24} md={12}><label>Account number<Input autoComplete="off" value={value.accountNumber} maxLength={100}
          onChange={e => onChange?.({ ...value, accountNumber: e.target.value })} /></label></Col>
        <Col xs={24} md={12}><label>IFSC code<Input autoComplete="off" value={value.ifsc} maxLength={11}
          onChange={e => onChange?.({ ...value, ifsc: e.target.value.toUpperCase() })} /></label></Col>
      </Row>
      <label>Branch address<Input.TextArea rows={2} value={value.bankAddress} maxLength={1000}
        onChange={e => onChange?.({ ...value, bankAddress: e.target.value })} /></label>
    </>}
  </div>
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
  const [contacts, setContacts] = useState(false)
  const [regionId, setRegionId] = useState(0)
  const [preset, setPreset] = useState<ReturnType<typeof newStateRegions>[number]>()
  const [scopes, setScopes] = useState<BillingReportScopes>()
  const url = '/api/client-billing/invoice-template'
  const clientQuery = '?clientId=' + clientId
  const query = clientQuery + (regionId ? '&regionId=' + regionId : '')

  useEffect(() => {
    const request = new AbortController()
    void getJsonResult<BillingReportScopes | null>(url + '/scopes' + clientQuery, null, { signal: request.signal, loader: false })
      .then(result => { if (result.ok && result.data && !request.signal.aborted) setScopes(result.data) })
    return () => request.abort()
  }, [clientQuery, revision])

  function resetEditor() {
    setLoading(true)
    setError('')
    setDesigner(undefined)
    setSavedTemplate(undefined)
  }

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal, loader: false }
    void Promise.all([
      getJsonResult<BillingInvoiceTemplate | null>(url + query, null, options),
      getJsonResult<DesignerData | null>(url + '/designer' + clientQuery, null, options),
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
      const initial = { ...saved, layout: saved.layout ?? null, bankOverride: saved.bankOverride ?? null,
        wageComponentCode: wageCode, wageRateLabel: saved.wageRateLabel || 'Rate',
        chargeLabels: !saved.restrictChargeLines && !saved.chargeLabels?.length ? defaults : structuredClone(saved.chargeLabels ?? []),
        taxMode: saved.taxMode || defaultTaxMode(saved.placeOfSupply, data.issuer.state) }
      setSavedTemplate(isNew ? initial : saved)
      form.setFieldsValue({ ...initial, regionEmail: saved.regionEmail ?? '',
        ...(isNew && preset?.id === regionId ? { regionName: preset.name, regionLocationIds: preset.ids } : {}) })
    })
    return () => controller.abort()
  }, [query, clientQuery, revision, form, preset, regionId])

  async function save(values: BillingInvoiceTemplate) {
    if (!designer || loading || saving) return
    setSaving(true)
    setError('')
    const resetBank = designer.canManageBank && savedTemplate?.bankOverride && values.bankOverride === null
    const result = await putJson(url + query + (resetBank ? '&resetBankOverride=true' : ''), { ...values, clientId, revision: savedTemplate?.revision ?? 0, restrictChargeLines: true,
      workOrderDate: values.workOrderDate || null }, null as BillingInvoiceTemplate | null, { toast: false })
    setSaving(false)
    if (result.ok && result.data) {
      setSavedTemplate(result.data)
      form.setFieldsValue({ ...structuredClone(result.data), layout: result.data.layout ?? null, bankOverride: result.data.bankOverride ?? null })
      void getJsonResult<BillingReportScopes | null>(url + '/scopes' + clientQuery, null, { loader: false })
        .then(reply => { if (reply.ok && reply.data) setScopes(reply.data) })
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
  const newStates = newStateRegions(scopes)
  const assigned = new Set(scopes?.regions.flatMap(r => r.locationIds))
  const mainState = billingStates(scopes).find(s => s.ids.includes(regionId))
  const freeIds = mainState?.ids.filter(id => !assigned.has(id) || scopes?.regions.some(r => r.id === regionId && r.locationIds.includes(id)))
  return <>
    {contacts && <BillingContactsDrawer clientId={clientId} onClose={() => setContacts(false)} />}
    <PageHeaderPortal slot="billing-template-view-controls">
      <Button onClick={() => setContacts(true)}>Billing contacts</Button>
      {!!scopes?.locations.length && <Select aria-label="Invoice template scope"
        value={preset && !savedTemplate?.revision ? 'state:' + preset.id : String(regionId)} disabled={saving}
        showSearch optionFilterProp="label" popupMatchSelectWidth={false} style={{ minWidth: 160, maxWidth: '100%' }}
        options={[{ value: '0', label: 'Client default' },
          { label: 'Billing regions', options: scopes.regions.map(r => ({ value: String(r.id), label: r.name })) },
          { label: 'New region by state', options: newStates.map(s => ({ value: 'state:' + s.id, label: s.name + ' · ' + s.ids.length + ' site(s)' })) },
          { label: 'New region by work location', options: scopes.locations.filter(location => location.active && !assigned.has(location.id))
            .map(location => ({ value: String(location.id), label: [location.name, location.state].filter(Boolean).join(' · ') })) }]}
        onChange={value => {
          const state = newStates.find(s => 'state:' + s.id === value)
          resetEditor()
          setView('designer')
          setPreset(state)
          setRegionId(state?.id ?? Number(value))
        }} />}
      <Segmented aria-label="Invoice template views" value={view} disabled={saving}
        options={[{ label: 'Designer', value: 'designer' }, { label: 'Templates', value: 'saved' }]}
        onChange={next => setView(next === 'saved' ? 'saved' : 'designer')} />
    </PageHeaderPortal>
    {view === 'designer' && <PageHeaderPortal slot="billing-template-page-controls">
      <Button type="primary" disabled={disabled} loading={saving} onClick={() => form.submit()}>Save template</Button>
    </PageHeaderPortal>}
    {error && <Alert type="error" showIcon message={error} action={<Button disabled={saving} onClick={() => { resetEditor(); setRevision(n => n + 1) }}>Reload template</Button>} />}
    <div className="billing-invoice-designer" hidden={view !== 'designer'}>
      <div>{loading && <Spin aria-label="Loading invoice settings" />}
        <Form form={form} layout="vertical" hidden={!designer} onFinish={save} disabled={disabled} className="billing-template-form">
          {!!regionId && <Card size="small" title="Billing region">
            {!scopes?.regionMode && <Alert showIcon type="info" style={{ marginBottom: 12 }}
              message="Saving the first region enables separate invoices. Assign all billed work locations to regions before invoicing." />}
            {mainState && freeIds && freeIds.length > 1 && <Button size="small" style={{ marginBottom: 12, whiteSpace: 'normal', height: 'auto' }}
              onClick={() => form.setFieldsValue({ regionName: mainState.name, regionLocationIds: freeIds })}>
              Use all available sites in {mainState.name} ({freeIds.length})
            </Button>}
            <Form.Item name="regionName" label="Billing region name" rules={[{ required: true, whitespace: true }]}><Input maxLength={120} /></Form.Item>
            <Form.Item name="regionLocationIds" label="Work locations in this region">
              <Select mode="multiple" showSearch optionFilterProp="label" options={(scopes?.locations ?? [])
                .filter(site => site.active || values?.regionLocationIds?.includes(site.id))
                .map(site => ({ value: site.id, label: site.name, disabled: site.id === regionId || !!scopes?.regions.some(region => region.id !== regionId && region.locationIds.includes(site.id)) }))} />
            </Form.Item>
            <Form.Item name="regionEmail" label="Regional billing email" rules={[{ type: 'email' }]}><Input type="email" maxLength={220} /></Form.Item>
          </Card>}
          <Card size="small" title="Invoice design">
            <Form.Item name="layout" rules={[{ validator: (_, layout?: InvoiceCustomLayout | null) => {
              if (!layout) return Promise.resolve()
              if (!layout.name.trim()) return Promise.reject(new Error('Enter a template name.'))
              return layout.lines.every(line => line.label.trim() && line.sources.length > 0)
                ? Promise.resolve() : Promise.reject(new Error('Enter a label and billed sources for each grouped row.'))
            } }]}>
              <InvoiceLayoutEditor components={components} deductionReasons={designer?.deductionReasons ?? []} wageCode={values?.wageComponentCode} />
            </Form.Item>
          </Card>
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
              <Col xs={24} md={12}><Form.Item hidden={values?.layout?.showEmployeeBreakdown === false} name="wageRateLabel" label="Printed rate heading">
                <Input maxLength={100} placeholder="Rate" /></Form.Item></Col>
            </Row>
          </Card>
          {designer?.canManageBank && <Card size="small" title="Invoice bank">
            <Form.Item name="bankOverride" rules={[{ validator: async (_, bank?: InvoiceBank | null) => {
              if (!bank) return
              if (!bank.bankName.trim() || !bank.accountNumber.trim()) throw new Error('Enter the bank name and account number.')
              if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bank.ifsc.trim())) throw new Error('Enter a valid 11-character IFSC code.')
            } }]}>
              <InvoiceBankEditor saved={savedTemplate?.bankOverride} layout={values?.layout} />
            </Form.Item>
          </Card>}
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
          { key: 'billToName', label: 'Template', wrap: true, value: row => row.layout?.name || `${row.billToName} · Invoice` },
          { key: 'layout', label: 'Layout', value: row => row.layout ? (row.layout.showEmployeeBreakdown ? 'Custom · Detailed' : 'Custom · Summary') : 'Standard (default)' },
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
