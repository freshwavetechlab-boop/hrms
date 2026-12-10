import { useEffect, useId, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Col, Drawer, Form, Input, InputNumber, Row, Select, Space } from 'antd'
import { clientChoice, clientSelectProps } from './ClientOption'
import { saveClientBillingRule } from '../services/settingsService'
import { billingComponentOptions, billingInvoiceFormulaLabel, billingInvoiceOptions, changedBillingInvoiceItems } from '../utils/billingComponentOptions'
import type { BillingSalaryComponent, BillingServiceCharge, Client, ClientBillingCostRuleHeader, ClientBillingCostRuleLine, WorkLocation } from '../types/payroll'

type Props = {
  rule: ClientBillingCostRuleHeader
  lines: ClientBillingCostRuleLine[]
  components: BillingSalaryComponent[]
  clients: Client[]
  locations: WorkLocation[]
  fixedClientId: number
  onClose: () => void
  onSaved: () => void
}
type RuleFields = Pick<ClientBillingCostRuleHeader, 'clientId' | 'ruleName' | 'workLocationId' | 'effectiveFrom' | 'effectiveTo' | 'gstRatePercent' | 'isActive'> & {
  chargeBase: string
  ratePercent?: number | null
  taxApplicable: boolean
  invoiceFormula: 'standard' | 'custom'
  invoiceItems?: string[]
}

export default function ClientBillingRuleEditor({ rule, lines, components, clients, locations, fixedClientId, onClose, onSaved }: Props) {
  const [form] = Form.useForm<RuleFields>()
  const formId = useId()
  const pending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const savedInvoiceItems = rule.invoiceItems ?? []
  const initialFormula = savedInvoiceItems.length ? 'custom' : 'standard'
  const invoiceFormula = Form.useWatch('invoiceFormula', form) ?? initialFormula
  const selectedInvoiceItems = Form.useWatch('invoiceItems', form) ?? savedInvoiceItems
  const invoiceOptions = billingInvoiceOptions(components, savedInvoiceItems, selectedInvoiceItems)
  const clientId = Form.useWatch('clientId', form) ?? rule.clientId
  const siteOptions = locations.filter(site => site.clientId === clientId).map(site => ({ value: site.id, label: site.name }))
  if (rule.workLocationId && !siteOptions.some(site => site.value === rule.workLocationId)) {
    siteOptions.push({ value: rule.workLocationId, label: rule.workLocationName || String(rule.workLocationId) })
  }
  const commissions = lines.filter(line => line.headerId === rule.id && line.lineType.toLowerCase() === 'commission' && line.isActive)
  const existing = commissions.length === 1 ? commissions[0] : undefined
  const editable = !commissions.length || (existing?.rateType === 'Percent' && existing.rateValue >= 0 && existing.rateValue <= 100 && ['Basic Pay', 'Billable Salary', 'Salary Component', 'Monthly CTC'].includes(existing.baseType))
  const savedCode = existing?.baseType === 'Salary Component' ? existing.matchValue : ''
  const componentOptions = billingComponentOptions(components, savedCode)
  const basicOption = componentOptions.find(option => option.value.toUpperCase() === 'BASIC' && !option.disabled)
  const chargeBases = componentOptions.map(option => ({
    ...option, value: existing?.baseType === 'Basic Pay' && option === basicOption ? 'Basic Pay' : `component:${option.value}`,
  }))
  if (!basicOption && existing?.baseType === 'Basic Pay') chargeBases.push({ value: 'Basic Pay', label: 'Basic Pay (saved rule)', disabled: true })
  chargeBases.push(
    { value: 'Monthly CTC', label: 'Monthly CTC', disabled: false },
    { value: 'Billable Salary', label: 'Billable Salary', disabled: false },
  )
  const initial = {
    ...rule, clientId: rule.clientId || undefined, workLocationId: rule.workLocationId || undefined,
    effectiveFrom: rule.effectiveFrom.slice(0, 10), effectiveTo: rule.effectiveTo?.slice(0, 10),
    chargeBase: savedCode ? `component:${savedCode}` : existing?.baseType ?? (basicOption ? `component:${basicOption.value}` : undefined),
    ratePercent: existing?.rateValue, taxApplicable: existing?.taxApplicable ?? true,
    invoiceFormula: initialFormula, invoiceItems: savedInvoiceItems,
  }
  async function save(values: RuleFields) {
    if (pending.current) return
    let serviceCharge: BillingServiceCharge | undefined
    const baseType = values.chargeBase === 'Billable Salary' || values.chargeBase === 'Basic Pay' || values.chargeBase === 'Monthly CTC'
      ? values.chargeBase : 'Salary Component'
    const componentCode = baseType === 'Salary Component' ? values.chargeBase?.slice('component:'.length) : undefined
    if (editable && values.ratePercent != null && (!existing || existing.rateValue !== values.ratePercent
      || existing.baseType !== baseType || (componentCode && existing.matchValue !== componentCode) || existing.taxApplicable !== values.taxApplicable)) {
      serviceCharge = { lineId: existing?.id ?? 0, baseType, componentCode, ratePercent: values.ratePercent, taxApplicable: values.taxApplicable }
    }
    pending.current = true
    setSaving(true)
    setError('')
    try {
      const response = await saveClientBillingRule({
        ...rule, clientId: values.clientId, workLocationId: values.workLocationId || null,
        ruleName: values.ruleName.trim(), effectiveFrom: values.effectiveFrom, effectiveTo: values.effectiveTo || null,
        gstRatePercent: values.gstRatePercent, isActive: values.isActive,
        invoiceItems: changedBillingInvoiceItems(savedInvoiceItems, values.invoiceFormula === 'custom' ? values.invoiceItems ?? [] : []),
        serviceCharge,
      })
      if (!mounted.current) return
      if (!response.ok) { setError(response.error || 'Unable to save the billing rule.'); return }
      onSaved()
    } finally { pending.current = false; if (mounted.current) setSaving(false) }
  }
  return <Drawer open title={rule.id ? 'Edit billing rule' : 'Add billing rule'} width="min(530px, 100vw)"
    maskClosable={!saving} keyboard={!saving} closable={!saving} onClose={() => { if (!pending.current) onClose() }}
    footer={<Space><Button disabled={saving} onClick={onClose}>Cancel</Button><Button type="primary" form={formId} htmlType="submit" loading={saving}>Save rule</Button></Space>}>
    <Form form={form} id={formId} name="clientBillingRule" layout="vertical" initialValues={initial} onFinish={save} disabled={saving}>
      {error && <Form.Item><Alert type="error" message={error} showIcon /></Form.Item>}
      <Form.Item label="Rule name" name="ruleName" rules={[{ required: true, whitespace: true, message: 'Enter a rule name.' }]}>
        <Input maxLength={180} />
      </Form.Item>
      <Form.Item label="Client" name="clientId" rules={[{ required: true, message: 'Select a client.' }]}>
        <Select disabled={Boolean(rule.id || fixedClientId) || saving} placeholder="Select client" {...clientSelectProps(clients.map(clientChoice))}
          onChange={() => form.setFieldValue('workLocationId', undefined)} />
      </Form.Item>
      <Form.Item label="Work location" name="workLocationId">
        <Select allowClear showSearch disabled={!clientId || saving} optionFilterProp="label" options={siteOptions} placeholder="All locations" />
      </Form.Item>
      <Row gutter={12}>
        <Col span={12}><Form.Item label="Effective from" name="effectiveFrom" rules={[{ required: true, message: 'Select a start date.' }]}>
          <Input type="date" />
        </Form.Item></Col>
        <Col span={12}><Form.Item label="Effective to" name="effectiveTo" dependencies={['effectiveFrom']} rules={[({ getFieldValue }) => ({
          validator: (_, value) => !value || value >= getFieldValue('effectiveFrom') ? Promise.resolve() : Promise.reject(new Error('End date must be on or after the start date.')),
        })]}><Input type="date" /></Form.Item></Col>
      </Row>
      <p className="ant-form-item-extra">These dates apply to the entire rule. Monthly reports use the rule effective on the first of the month.</p>
      <Form.Item label="GST rate (%)" name="gstRatePercent" extra="Applied to lines marked GST applicable." rules={[{ required: true, type: 'number', min: 0, max: 100, message: 'Enter a GST rate from 0 to 100.' }]}>
        <InputNumber min={0} max={100} step={0.01} style={{ width: '100%' }} />
      </Form.Item>
      {editable ? <>
        <Row gutter={12}>
          <Col span={15}><Form.Item label="Service charge base" name="chargeBase" tooltip="Monthly CTC uses the full monthly CTC for the payroll period. You can also choose a processed salary component or Billable Salary."
            dependencies={['ratePercent']} rules={[({ getFieldValue }) => ({ required: !rule.id || getFieldValue('ratePercent') != null, message: 'Select a service charge base.' })]}>
            <Select showSearch optionFilterProp="label" options={chargeBases} placeholder="Select a salary component or base" />
          </Form.Item></Col>
          <Col span={9}><Form.Item label="Service charge (%)" name="ratePercent" rules={[{ required: !rule.id || !!existing, type: 'number', min: 0, max: 100, message: 'Enter a rate from 0 to 100.' }]}>
            <InputNumber min={0} max={100} step={0.01} style={{ width: '100%' }} />
          </Form.Item></Col>
        </Row>
        <Form.Item name="taxApplicable" valuePropName="checked"><Checkbox>GST on service charge</Checkbox></Form.Item>
      </> : <Form.Item><Alert type="info" showIcon message="Open Calculation details for this rule to edit its service charge lines." /></Form.Item>}
      <Form.Item label="Invoice formula" name="invoiceFormula" tooltip="Choose what the Invoice column in Client Billing Final Report adds up. Selecting GST uses the amount in the report’s GST column.">
        <Select options={[{ value: 'standard', label: 'Standard billable total' }, { value: 'custom', label: 'Custom sum' }]} />
      </Form.Item>
      {invoiceFormula === 'custom' && <Form.Item label="Invoice items" name="invoiceItems"
        rules={[{ required: true, type: 'array', min: 1, message: 'Select at least one invoice item.' }]}
        extra={selectedInvoiceItems.length > 0 && <span aria-live="polite">{billingInvoiceFormulaLabel(selectedInvoiceItems, invoiceOptions)}</span>}>
        <Select mode="multiple" showSearch optionFilterProp="label" options={invoiceOptions} placeholder="Select amounts to add" />
      </Form.Item>}
      <Form.Item name="isActive" valuePropName="checked"><Checkbox>Active</Checkbox></Form.Item>
    </Form>
  </Drawer>
}
