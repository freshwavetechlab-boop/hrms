import { useEffect, useState } from 'react'
import { Alert, Button, Checkbox, Drawer, Input, Space, Spin, Tag } from 'antd'
import { FileExcelOutlined, MailOutlined } from '@ant-design/icons'
import { Link } from 'react-router-dom'
import { getJsonResult, postJson } from '../services/apiClient'
import { billingSettingsPages } from '../utils/navigationVisibility'
import { billingMonthLabel } from '../utils/clientBillingFinalWorkbook'
import { exportBillingInvoice, type BillingInvoiceDocument } from '../utils/billingInvoiceExport'
import BillingInvoicePreview from './BillingInvoicePreview'
import ClientInvoiceEmail from './ClientInvoiceEmail'
import ExportFormatButton from './ExportFormatButton'
import { useAuthSession } from './AuthGate'

type InvoiceResult = { issued: boolean; invoice: BillingInvoiceDocument | null; missing: string[]; previewKey: string }
type InvoiceInput = { invoiceNumber: string; invoiceDate: string; applySeal: boolean }

function initialInvoiceDate(month: string) {
  const date = new Date()
  const today = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
  return today.startsWith(month + '-') ? today : ''
}

export default function ClientInvoiceDrawer({ clientId, month, clientName, regionId, regionName, noPayrollMessage, requestedAction, onWorkbookExport, onClose }: {
  clientId: number; month: string; clientName: string; noPayrollMessage: string; requestedAction: 'preview' | 'workbook' | 'email'
  regionId?: number; regionName?: string
  onWorkbookExport?: (invoice: BillingInvoiceDocument, issued: boolean) => Promise<void>; onClose: () => void
}) {
  const user = useAuthSession()?.user
  const canManage = user?.permissions.includes('settings.manage') || (user?.permissions.includes('billing.manage')
    && (!user.clientId || user.clientAccessMode === 'Selected'))
  const [input, setInput] = useState<InvoiceInput>(() => ({ invoiceNumber: '', invoiceDate: initialInvoiceDate(month), applySeal: false }))
  const [data, setData] = useState<InvoiceResult>()
  const [reviewed, setReviewed] = useState(false)
  const [emailOpen, setEmailOpen] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState<'loading' | 'preview' | 'issue' | 'export' | ''>('loading')
  const url = '/api/client-billing/invoice'
  const query = '?clientId=' + clientId
  const monthLabel = billingMonthLabel(month, 'long')
  const periodStart = month + '-01'
  const dateBeforePeriod = !!input.invoiceDate && input.invoiceDate < periodStart
  const canPrepare = !!input.invoiceDate && !dateBeforePeriod && !noPayrollMessage

  useEffect(() => {
    const controller = new AbortController()
    setBusy('loading')
    setError('')
    setReviewed(false)
    void getJsonResult<InvoiceResult | null>(url + query + '&month=' + encodeURIComponent(month) + (regionId ? '&regionId=' + regionId : ''), null,
      { signal: controller.signal, loader: false }).then(result => {
      if (controller.signal.aborted) return
      setBusy('')
      if (result.ok && result.data) {
        setData(result.data)
        if (requestedAction === 'email' && canManage && result.data.issued) setEmailOpen(true)
      }
      else { setData(undefined); setError(result.error || 'Could not load the saved invoice.') }
    })
    return () => controller.abort()
  }, [query, month, revision, requestedAction, canManage, regionId])

  function edit(values: Partial<InvoiceInput>) {
    setInput(current => ({ ...current, ...values }))
    setReviewed(false)
    setError('')
  }

  function selectIssuedSeal(applySeal: boolean) {
    setInput(current => ({ ...current, applySeal }))
    setError('')
    if (!applySeal) setData(current => current?.invoice ? { ...current, invoice: { ...current.invoice, sealDataUrl: null } } : current)
  }

  async function submit(action: 'preview' | 'issue') {
    if (busy || !data || data.issued || !canPrepare) return
    setBusy(action)
    setError('')
    const result = await postJson(url + '/' + action + query,
      { ...input, month, regionId, previewKey: action === 'issue' ? data.previewKey : '' }, null as InvoiceResult | null,
      { toast: false, loader: false, timeoutMs: 120000 })
    setBusy('')
    if (result.ok && result.data) {
      setData(result.data)
      setReviewed(true)
    } else {
      setReviewed(false)
      setError(result.error || 'Could not load the invoice.')
    }
  }

  async function download(format: 'excel' | 'word' | 'pdf') {
    if (!data?.issued || !data.invoice || busy) return
    setBusy('export')
    setError('')
    try {
      const copy = await postJson(url + '/export-copy' + query, { month, applySeal: input.applySeal, regionId },
        null as InvoiceResult | null, { toast: false, loader: false, timeoutMs: 120000 })
      if (!copy.ok || !copy.data?.issued || !copy.data.invoice)
        throw new Error(copy.error || 'Could not load the issued invoice for export.')
      await exportBillingInvoice(format, copy.data.invoice)
      setData(copy.data)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not export the invoice.')
    } finally { setBusy('') }
  }

  async function downloadWorkbook() {
    if (!data?.invoice || !onWorkbookExport || busy || (!data.issued && (!reviewed || !data.invoice.invoiceNumber))) return
    setBusy('export'); setError('')
    try {
      let invoice = data.invoice
      if (data.issued && input.applySeal && !invoice.sealDataUrl) {
        const copy = await postJson(url + '/export-copy' + query, { month, applySeal: true, regionId }, null as InvoiceResult | null,
          { toast: false, loader: false, timeoutMs: 120000 })
        if (!copy.ok || !copy.data?.issued || !copy.data.invoice) throw new Error(copy.error || 'Could not load the sealed invoice.')
        invoice = copy.data.invoice
        setData(copy.data)
      }
      await onWorkbookExport(invoice, data.issued)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not export the report and invoice workbook.')
    } finally { setBusy('') }
  }

  return <Drawer open title={['Client invoice', clientName, regionName, monthLabel].filter(Boolean).join(' · ')}
    width="min(960px, 100vw)" onClose={onClose} closable={busy !== 'issue' && !emailOpen} maskClosable={busy !== 'issue' && !emailOpen}
    keyboard={busy !== 'issue' && !emailOpen} footer={<Space wrap>
      {data?.issued && data.invoice
        ? <><Checkbox checked={input.applySeal} disabled={!!busy} onChange={event => selectIssuedSeal(event.target.checked)}>Apply seal</Checkbox>
          <ExportFormatButton formats={['excel', 'word', 'pdf'] as const} wordExtension="docx" disabled={!!busy} onExport={download} />
          {canManage && <Button icon={<MailOutlined />} disabled={!!busy} onClick={() => setEmailOpen(true)}>Email invoice</Button>}</>
        : <><Button onClick={() => void submit('preview')} disabled={!!busy || !data || !canPrepare} loading={busy === 'preview'}>Preview invoice</Button>
          {canManage && <Button type="primary" disabled={!!busy || !canPrepare || !reviewed || !data?.invoice || !data.previewKey || !!data.missing.length}
            loading={busy === 'issue'} onClick={() => void submit('issue')}>Issue invoice</Button>}</>}
      {onWorkbookExport && <Button icon={<FileExcelOutlined />} type={requestedAction === 'workbook' ? 'primary' : 'default'}
        disabled={!!busy || !data?.invoice || (!data.issued && (!reviewed || !data.invoice.invoiceNumber))}
        onClick={() => void downloadWorkbook()}>Download {data?.issued ? '' : 'draft '}workbook</Button>}
      </Space>}>
    <div className="client-invoice-review">
      {busy === 'loading' && <Spin aria-label="Loading invoice" />}
      {error && <Alert type="error" showIcon message={error}
        action={<Button size="small" disabled={!!busy} onClick={() => setRevision(n => n + 1)}>Reload saved invoice</Button>} />}
      {data && !data.issued && noPayrollMessage && <Alert type="warning" showIcon message={noPayrollMessage} />}
      {data && !data.issued && !noPayrollMessage && <>
        {requestedAction === 'workbook' && <p>Preview the invoice to download the report and draft invoice in one Excel workbook.</p>}
        {requestedAction === 'email' && <Alert type="info" showIcon message="Issue this invoice to enable email delivery." />}
        <p>Payroll period <strong>{monthLabel}</strong>. The invoice date can be in a later month.</p>
        <div className="client-invoice-inputs">
          <label>Invoice number<Input value={input.invoiceNumber} maxLength={80} disabled={!!busy}
            onChange={event => edit({ invoiceNumber: event.target.value })} /></label>
          <label>Invoice date<Input type="date" value={input.invoiceDate} disabled={!!busy} required
            min={periodStart} status={dateBeforePeriod ? 'error' : undefined}
            aria-invalid={dateBeforePeriod} aria-describedby={dateBeforePeriod ? 'invoice-date-error' : undefined}
            onChange={event => edit({ invoiceDate: event.target.value })} /></label>
          <Checkbox checked={input.applySeal} disabled={!!busy || !canManage}
            onChange={event => edit({ applySeal: event.target.checked })}>Apply seal</Checkbox>
        </div>
        {dateBeforePeriod && <div id="invoice-date-error"><Alert showIcon type="warning"
          message="Enter an invoice date on or after the start of the selected payroll month." /></div>}
        {reviewed && data.missing.length > 0 && <Alert type="warning" showIcon message="Complete these details before issuing"
          description={<><ul>{data.missing.map(item => <li key={item}>{item}</li>)}</ul>
            {canManage && <Space wrap>
              <Link to={billingSettingsPages[1].path + query}>Invoice template</Link>
              <Link to={billingSettingsPages[0].path}>Billing calculation</Link>
              {user?.permissions.includes('settings.manage') && !user.clientId && <Link to="/settings/organization?section=invoice-details">Organization invoice details</Link>}
            </Space>}</>} />}
      </>}
      {data?.invoice && (data.issued || (reviewed && canPrepare)) && <>
        <div><Tag color={data.issued ? 'green' : 'blue'}>{data.issued ? 'Issued' : 'Preview'}</Tag></div>
        <BillingInvoicePreview invoice={data.invoice} sealPending={input.applySeal && !data.invoice.sealDataUrl} />
      </>}
      {emailOpen && canManage && data?.issued && data.invoice && <ClientInvoiceEmail invoice={data.invoice} clientName={clientName}
        applySeal={input.applySeal} onSealChange={selectIssuedSeal} onClose={() => setEmailOpen(false)} />}
    </div>
  </Drawer>
}
