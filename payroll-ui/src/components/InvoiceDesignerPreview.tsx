import { useEffect, useState } from 'react'
import { Alert, Card, Checkbox, Spin } from 'antd'
import { Link } from 'react-router-dom'
import { getBlob } from '../services/apiClient'
import { isSelectedClientUser, isUnrestrictedClientAdmin } from '../utils/clientAccess'
import type { BillingInvoicePaperData, BillingInvoiceTemplate } from '../utils/billingInvoiceLayout'
import { useAuthSession } from './AuthGate'
import BillingInvoicePreview, { type InvoiceLabelEditors } from './BillingInvoicePreview'

type Props = InvoiceLabelEditors & {
  template: Partial<BillingInvoiceTemplate>
  issuer?: Partial<BillingInvoicePaperData['issuer']> | null
  serviceChargeLabels?: string[]
  gstRates?: number[]
}

const placeholder = (field: string) => `{${field}}`
const filled = (value: string | null | undefined, field: string) => value?.trim() || placeholder(field)

export default function InvoiceDesignerPreview({ template, issuer, serviceChargeLabels = [], gstRates = [],
  onWageLabelChange, onChargeLabelChange }: Props) {
  const session = useAuthSession()
  const user = session?.user
  const canViewSeal = !!user?.isActive && !user.mustChangePassword && isUnrestrictedClientAdmin(user)
    && !isSelectedClientUser(session?.originalUser) && user.permissions.includes('settings.manage')
  const [applySeal, setApplySeal] = useState(false)
  const [sealUrl, setSealUrl] = useState('')
  const [sealError, setSealError] = useState<{ message: string; missing: boolean }>()
  const showSeal = applySeal && canViewSeal
  useEffect(() => {
    if (!showSeal) return
    const controller = new AbortController()
    let url: string | undefined
    void getBlob('/api/organization/invoice-details/seal', { signal: controller.signal, cache: 'no-store', loader: false }).then(result => {
      if (controller.signal.aborted) return
      if (result.ok && result.data && ['image/png', 'image/jpeg'].includes(result.data.type)) {
        url = URL.createObjectURL(result.data)
        setSealUrl(url)
      } else {
        setApplySeal(false)
        setSealError({ missing: result.status === 404, message: result.status === 404
          ? 'Upload the organization signature and seal to preview it.' : result.error || 'Could not load the organization seal.' })
      }
    })
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [showSeal])
  const labels = template.chargeLabels || []
  const amount = placeholder('Amount')
  const charges = labels.map(({ componentCode, label }) => ({ componentCode, label, amount }))
  const services = (serviceChargeLabels.length ? serviceChargeLabels : ['Service charge']).map(label => ({ label, amount }))
  const layout = template.layout
  const groupedSources = new Set(layout?.lines.flatMap(line => line.sources))
  if (layout && !layout.showEmployeeBreakdown) layout.wageSources.forEach(source => groupedSources.add(source))
  const rates = [...new Set(gstRates)]
  const taxLabels = (rates.length ? rates : [null]).flatMap(rate => {
    const suffix = (value: number | null) => value == null ? '' : ` @ ${value}%`
    if (template.taxMode === 'CGST_SGST') {
      const half = rate == null ? null : rate / 2
      return [`CGST${suffix(half)}`, `SGST${suffix(half)}`]
    }
    return [`${template.taxMode || 'GST'}${suffix(rate)}`]
  })
  const bank = template.bankOverride ?? issuer
  const invoice: BillingInvoicePaperData = {
    clientId: template.clientId ?? 0, clientCode: '', month: placeholder('Payroll month'),
    invoiceNumber: placeholder('Invoice number'), invoiceDate: placeholder('Invoice date'),
    issuer: {
      name: filled(issuer?.name, 'Organization name'), address: filled(issuer?.address, 'Registered address'),
      pan: filled(issuer?.pan, 'PAN'), gstin: filled(issuer?.gstin, 'GSTIN'), state: filled(issuer?.state, 'State'),
      stateCode: filled(issuer?.stateCode, 'State code'), bankName: filled(bank?.bankName, 'Bank name'),
      accountNumber: filled(bank?.accountNumber, 'Account number'), ifsc: template.bankOverride ? bank?.ifsc ?? '' : filled(bank?.ifsc, 'IFSC'),
      bankAddress: template.bankOverride ? bank?.bankAddress ?? '' : filled(bank?.bankAddress, 'Bank address'),
      email1: issuer?.email1 || (issuer?.email2 ? '' : placeholder('Billing email')), email2: issuer?.email2 || '',
    },
    template: {
      ...template, clientId: template.clientId ?? 0, billToName: filled(template.billToName, 'Client billing name'),
      billToAddress: filled(template.billToAddress, 'Billing address'), gstin: filled(template.gstin, 'Client GSTIN'),
      placeOfSupply: filled(template.placeOfSupply, 'Place of supply'), loaNumber: filled(template.loaNumber, 'Work order number'),
      workOrderDate: filled(template.workOrderDate, 'Work order date'), serviceDescription: filled(template.serviceDescription, 'Service description'),
      sac: filled(template.sac, 'SAC code'), taxMode: template.taxMode || '', wageComponentCode: template.wageComponentCode || '',
    },
    groups: [{ designation: placeholder('Designation'), rate: placeholder('Rate'), manpower: placeholder('Count'), attendance: placeholder('Days'), amount }],
    manpower: placeholder('Count'), attendance: placeholder('Days'), wageTotal: amount,
    charges: [...charges, ...services],
    layoutAmounts: layout ? { wages: amount, baseTotal: amount, serviceCharges: services, amountInWords: placeholder('Amount in words'),
      charges: [...layout.lines.map(line => ({ label: line.label, amount })),
        ...charges.filter(charge => !groupedSources.has(`component:${charge.componentCode.toUpperCase()}`))] } : undefined,
    subtotal: amount, taxes: taxLabels.map(label => ({ label, amount })), grandTotal: amount, sealDataUrl: showSeal ? sealUrl : null,
  }
  return <aside className="billing-invoice-designer-preview" aria-label="Invoice template preview">
    <Card size="small" title="Invoice preview" extra={canViewSeal && <Checkbox checked={showSeal} onChange={e => {
      setSealUrl('')
      setSealError(undefined)
      setApplySeal(e.target.checked)
    }}>Apply seal</Checkbox>}>
      {showSeal && !sealUrl && <Spin size="small" aria-label="Loading organization seal" />}
      {canViewSeal && sealError && <Alert type="warning" showIcon message={sealError.message} action={sealError.missing
        ? <Link to="/settings/organization?section=invoice-details">Organization invoice details</Link> : undefined} />}
      <BillingInvoicePreview invoice={invoice} onWageLabelChange={onWageLabelChange} onChargeLabelChange={onChargeLabelChange} />
    </Card>
  </aside>
}
