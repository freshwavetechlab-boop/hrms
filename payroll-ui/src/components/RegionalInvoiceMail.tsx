import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Input, Modal, Segmented, Space, Table, Tag } from 'antd'
import { SendOutlined } from '@ant-design/icons'
import type { BillingReportScopes } from '../utils/billingInvoiceLayout'
import type { Delivery, EmailSetup } from './ClientInvoiceEmail'
import { getJsonResult, postJson } from '../services/apiClient'

type Row = { id: number; name: string; info?: EmailSetup; error?: string; cc: string; status?: string }
type Props = { clientId: number; clientName: string; month: string; regions: BillingReportScopes['regions']; allowOffice: boolean; onClose: () => void }

export default function RegionalInvoiceMail({ clientId, clientName, month, regions, allowOffice, onClose }: Props) {
  const [office, setOffice] = useState(false)
  const [rows, setRows] = useState<Row[]>([])
  const [selected, setSelected] = useState<number[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const active = useRef(false)
  const [identifiers, setIdentifiers] = useState(false)
  const [seal, setSeal] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const endpoint = '/api/client-billing/invoice/email?clientId=' + clientId
  const targets = JSON.stringify((office ? [{ id: 0, name: 'Head office' }] : regions).map(({ id, name }) => ({ id, name })))
  function reload(nextOffice: boolean) {
    setOffice(nextOffice)
    setRows([])
    setSelected([])
    setLoading(true)
    setIdentifiers(false)
    setSeal(false)
    setRefresh(n => n + 1)
  }
  useEffect(() => {
    const controller = new AbortController()
    const list: { id: number; name: string }[] = JSON.parse(targets)
    async function load() {
      const result: Row[] = []
      for (const target of list) {
        const query = target.id ? '&regionId=' + target.id : '&consolidated=true'
        const response = await getJsonResult<EmailSetup | null>(endpoint + '&month=' + month + query, null,
          { signal: controller.signal, loader: false, cache: 'no-store' })
        if (controller.signal.aborted) return
        const info = response.ok && response.data?.invoiceNumbers?.length ? response.data : undefined
        result.push({ ...target, info, cc: info?.defaultCc?.join(', ') || '',
          error: info ? info.delivery ? '' : info.reason : response.error || 'Cannot load invoice.' })
        setRows([...result])
      }
      setLoading(false)
    }
    void load().catch(() => {
      if (!controller.signal.aborted) {
        setRows(list.map(t => ({ ...t, cc: '', error: 'Could not load delivery details. Refresh the list.' })))
        setLoading(false)
      }
    })
    return () => controller.abort()
  }, [endpoint, month, targets, refresh])

  function patch(id: number, update: Partial<Row>) {
    setRows(current => current.map(r => r.id === id ? { ...r, ...update } : r))
  }
  const ready = (row: Row) => !!row.info?.ready && !row.info.delivery && !row.status && !row.error
  const chosen = rows.filter(row => ready(row) && selected.includes(row.id))
  const copies = (row: Row) => row.cc.split(/[\s,;]+/).filter(Boolean)
  const invalid = (row: Row) => copies(row).length > 100 || copies(row).some(addr => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr))
  async function send() {
    if (active.current || !chosen.length || loading || chosen.some(invalid)) return
    active.current = true
    setBusy(true)
    try {
      for (const row of chosen) {
        const info = row.info!
        patch(row.id, { status: 'Queueing…' })
        try {
          const result = await postJson(endpoint, { month, regionId: row.id || null, consolidated: !row.id,
            applySeal: seal, includeExcel: true, includeIdentifiers: identifiers, recipientEmail: info.recipientEmail,
            cc: copies(row), fromEmail: info.fromEmail, contactRevision: info.contactRevision, invoiceNumbers: info.invoiceNumbers },
            null as Delivery | null, { toast: false, loader: false, timeoutMs: 120000 })
          if (result.ok && result.data) patch(row.id, { status: result.data.status === 'Pending' ? 'Queued' : result.data.status })
          else patch(row.id, { error: result.error || 'Refresh to check delivery.', status: '' })
        } catch { patch(row.id, { error: 'Refresh to check delivery before retrying.', status: '' }) }
      }
    } finally {
      active.current = false
      setBusy(false)
      setSelected([])
    }
  }
  return <Modal open width={1040} title={'Invoice delivery · ' + clientName + ' · ' + month}
    onCancel={onClose} maskClosable={false} closable={!busy} keyboard={!busy} footer={[
      <Button key="refresh" disabled={busy || loading} onClick={() => reload(office)}>Refresh status</Button>,
      <Button key="close" disabled={busy} onClick={onClose}>Close</Button>,
      <Button key="send" type="primary" icon={<SendOutlined />} loading={busy} onClick={() => void send()}
        disabled={!chosen.length || loading || chosen.some(invalid)}>Send {chosen.length} email{chosen.length === 1 ? '' : 's'}</Button>,
    ]}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      {allowOffice && <Segmented disabled={busy} value={office ? 'Head office' : 'Separate regions'}
        options={['Separate regions', 'Head office']} onChange={value => reload(value === 'Head office')} />}
      <Alert type="info" showIcon message={office
        ? 'One consolidated Excel and all issued regional PDFs. Every billed region must have an issued invoice.'
        : 'One email per selected region. Each contains only that region’s invoice PDF and employee billing Excel.'} />
      {rows.find(r => r.info)?.info?.fromEmail && <span>From · {rows.find(r => r.info)?.info?.fromEmail}</span>}
      <Table<Row> size="small" pagination={false} dataSource={rows} rowKey="id" loading={loading} scroll={{ x: 880, y: '42vh' }}
        rowSelection={{ selectedRowKeys: selected, onChange: keys => setSelected(keys.map(Number)),
          getCheckboxProps: row => ({ disabled: busy || loading || !ready(row) }) }}
        columns={[
          { title: 'Scope', width: 145, render: (_, row) => <><strong>{row.name}</strong><div>{row.info?.contactName}</div></> },
          { title: 'To / CC', width: 255, render: (_, row) => <Space direction="vertical" style={{ width: '100%', overflowWrap: 'anywhere' }}>
            {row.info?.delivery?.recipientEmail || row.info?.recipientEmail || '—'}
            {!!row.info?.delivery?.cc?.length && <small>CC {row.info.delivery.cc.join(', ')}</small>}
            {ready(row) && <Input aria-label={'CC for ' + row.name} placeholder="CC addresses" disabled={busy} value={row.cc}
              status={invalid(row) ? 'error' : undefined} onChange={event => patch(row.id, { cc: event.target.value })} />}
          </Space> },
          { title: 'Attachments', width: 215, render: (_, row) => row.info && <>{row.info.invoiceNumbers.map(n => <div key={n}>{n}.pdf</div>)}
            {(!row.info.delivery || row.info.delivery.includeExcel) && <Tag color="green">Billing Excel</Tag>}</> },
          { title: 'Status', render: (_, row) => row.error || row.status || row.info?.delivery?.status || (ready(row) ? 'Ready' : 'Unavailable') },
        ]} />
      <Space wrap>
        <Checkbox disabled={busy} checked={seal} onChange={e => setSeal(e.target.checked)}>Apply seal to PDFs</Checkbox>
        <Checkbox disabled={busy} checked={identifiers} onChange={e => setIdentifiers(e.target.checked)}>Include employee account, IFSC, UAN and ESIC</Checkbox>
      </Space>
    </Space>
  </Modal>
}
