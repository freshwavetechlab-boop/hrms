import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Descriptions, Input, Modal, Space, Spin } from 'antd'
import { FilePdfOutlined, SendOutlined } from '@ant-design/icons'
import { getJsonResult, postJson } from '../services/apiClient'
import { billingMonthLabel } from '../utils/clientBillingFinalWorkbook'
import type { BillingInvoiceDocument } from '../utils/billingInvoiceExport'

export type Delivery = { includeExcel?: boolean; includeIdentifiers?: boolean; queueId: number; status: string; recipientEmail: string; applySeal: boolean; cc?: string[] }
export type EmailSetup = {
  contactName: string; defaultCc: string[]; invoiceNumbers: string[]; contactRevision: number; scopeName: string
  fromEmail: string; fromName: string; recipientEmail: string; ready: boolean; reason: string; delivery: Delivery | null
  suggestedCc?: string[]
}

export default function ClientInvoiceEmail({ invoice, clientName, applySeal, onSealChange, onClose }: {
  invoice: BillingInvoiceDocument; clientName: string; applySeal: boolean
  onSealChange: (value: boolean) => void; onClose: () => void
}) {
  const endpoint = '/api/client-billing/invoice/email?clientId=' + invoice.clientId
  const [setup, setSetup] = useState<EmailSetup | null>(null)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const [includeExcel, setIncludeExcel] = useState(true)
  const [identifiers, setIdentifiers] = useState(false)
  const [copies, setCopies] = useState('')
  const activeSend = useRef(false)
  const cc = copies.trim().split(/[\s,;]+/).filter(Boolean)
  const ccError = cc.length > 100 ? 'Enter at most 100 CC addresses.'
    : cc.some(email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ? 'Enter valid CC email addresses.' : ''

  function refresh() {
    setLoading(true)
    setError('')
    setSetup(null)
    setRevision(value => value + 1)
  }
  useEffect(() => {
    const request = new AbortController()
    void getJsonResult<EmailSetup | null>(endpoint + '&month=' + encodeURIComponent(invoice.month) + (invoice.regionId ? '&regionId=' + invoice.regionId : ''), null,
      { signal: request.signal, loader: false, cache: 'no-store' }).then(result => {
      if (request.signal.aborted) return
      if (result.ok && result.data?.invoiceNumbers?.length === 1 && result.data.invoiceNumbers[0] === invoice.invoiceNumber) {
        setSetup(result.data)
        setCopies((result.data.defaultCc ?? []).join('\n'))
      }
      else setError(result.error || 'Reopen the latest issued invoice to review its recipient and attachments.')
      setLoading(false)
    })
    return () => request.abort()
  }, [endpoint, invoice.month, invoice.regionId, invoice.invoiceNumber, revision])

  async function send() {
    if (activeSend.current || loading || !setup?.ready || !setup.recipientEmail || setup.delivery || ccError) return
    activeSend.current = true
    setSending(true)
    setError('')
    try {
      const result = await postJson(endpoint, { month: invoice.month, regionId: invoice.regionId, applySeal, recipientEmail: setup.recipientEmail, fromEmail: setup.fromEmail, cc,
        includeExcel, includeIdentifiers: includeExcel && identifiers, contactRevision: setup.contactRevision, invoiceNumbers: setup.invoiceNumbers },
        null as Delivery | null, { toast: false, loader: false, timeoutMs: 120000 })
      if (result.ok && result.data) setSetup({ ...setup, ready: false, delivery: result.data })
      else {
        setSetup(null)
        setError(result.error || 'Could not confirm delivery. Refresh the email status before retrying.')
      }
    } finally { activeSend.current = false; setSending(false) }
  }

  const delivery = setup?.delivery
  const status = delivery?.status === 'Pending' ? 'Queued' : delivery?.status === 'Sent' ? 'SMTP accepted' : delivery?.status
  return <Modal open title={`Email invoice · ${clientName} · ${billingMonthLabel(invoice.month)}`}
    onCancel={onClose} closable={!sending} maskClosable={!sending} keyboard={!sending} footer={[
      <Button key="refresh" disabled={loading || sending} onClick={refresh}>Refresh status</Button>,
      <Button key="close" disabled={sending} onClick={onClose}>Close</Button>,
      !delivery && <Button key="send" type="primary" icon={<SendOutlined />} loading={sending}
        disabled={loading || !setup?.ready || !setup.recipientEmail || !!ccError} onClick={() => void send()}>{includeExcel ? 'Send PDF + Excel' : 'Send invoice PDF'}</Button>,
    ]}>
    <div className="client-invoice-review">
      {loading && <Spin aria-label="Loading invoice email" />}
      {error && <Alert type="error" showIcon message={error} />}
      {setup && <>
        <Descriptions size="small" column={1} bordered>
          <Descriptions.Item label="From">{[setup.fromName, setup.fromEmail].filter(Boolean).join(' · ') || 'Sender not configured'}</Descriptions.Item>
          <Descriptions.Item label="Billing scope">{setup.scopeName}{setup.contactName && ' · ' + setup.contactName}</Descriptions.Item>
          <Descriptions.Item label="To">{delivery?.recipientEmail || setup.recipientEmail || 'Add a SPOC under Settings → Clients → Billing contacts.'}</Descriptions.Item>
          <Descriptions.Item label="CC">{delivery ? delivery.cc?.join(', ') || '—' : <Space direction="vertical" className="invoice-cc-field">
            <Input.TextArea aria-label="CC email addresses" placeholder="Enter addresses separated by commas or new lines"
              autoSize={{ minRows: 2, maxRows: 5 }} maxLength={25000} disabled={sending} status={ccError ? 'error' : undefined}
              value={copies} onChange={event => setCopies(event.target.value)} />
            {ccError && <span role="alert">{ccError}</span>}
            {!!setup.suggestedCc?.length && <Space wrap>{setup.suggestedCc.map(email => <Button size="small" key={email}
              disabled={sending || cc.some(address => address.toLowerCase() === email.toLowerCase())}
              onClick={() => setCopies(current => [current.trim(), email].filter(Boolean).join('\n'))}>Add {email}</Button>)}</Space>}
          </Space>}</Descriptions.Item>
          <Descriptions.Item label="Attachments"><Space direction="vertical">
            <span><FilePdfOutlined /> {invoice.invoiceNumber} (PDF)</span>
            <Checkbox checked={delivery ? delivery.includeExcel : includeExcel} disabled={sending || !!delivery}
              onChange={e => setIncludeExcel(e.target.checked)}>Full billing Excel with invoice sheet</Checkbox>
            {(delivery ? delivery.includeExcel : includeExcel) && <Checkbox checked={delivery ? delivery.includeIdentifiers : identifiers}
              disabled={sending || !!delivery} onChange={e => setIdentifiers(e.target.checked)}>Include employee account, IFSC, UAN and ESIC</Checkbox>}
          </Space></Descriptions.Item>
          <Descriptions.Item label="Signature and seal"><Checkbox checked={delivery?.applySeal ?? applySeal} disabled={sending || !!delivery}
            onChange={event => onSealChange(event.target.checked)}>Apply seal</Checkbox></Descriptions.Item>
        </Descriptions>
        {delivery ? <Alert type={status === 'Failed' ? 'error' : status === 'SMTP accepted' || status === 'Delivered' ? 'success' : 'info'}
          showIcon message={`${status} · Email queue #${delivery.queueId}`} />
          : !setup.ready && <Alert type="warning" showIcon message={setup.reason || 'Review the client email and notification sender profile.'} />}
      </>}
    </div>
  </Modal>
}
