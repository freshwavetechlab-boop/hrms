import { clientChoice } from '../components/ClientOption'
import { PageHeaderPortal } from '../components/layout/AppPageHeader'
import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Modal } from 'antd'
import { Link } from 'react-router-dom'
import { setup0 } from '../data/payrollDefaults'
import DataTable from '../components/DataTable'
import SearchSelect, { selectOptions } from '../components/SearchSelect'
import { getClients } from '../services/payrollService'
import { getSetup, getTravelAdvances, payTravelAdvance, recoverTravelAdvance, settleTravelAdvance } from '../services/settingsService'
import type { Client, Component, TravelAdvance } from '../types/payroll'
import { useAuthSession } from '../components/AuthGate'

const statuses = ['Approved', 'Partially Paid', 'Paid', 'Partially Settled', 'Settled', 'Recoverable', 'Cancelled']
const money = (value: number) => `Rs ${Number(value || 0).toLocaleString('en-IN')}`
const dateText = (value?: string | null) => value ? new Date(value).toLocaleDateString('en-GB') : '-'
const openBalance = (row: TravelAdvance) => Math.max((row.paidAmount || 0) - (row.settledAmount || 0) - (row.recoverableAmount || 0), 0)

export default function TravelAdvancesPage() {
  const session = useAuthSession()
  const scopedClientId = Number(session?.user.clientId || 0)
  const clientScoped = scopedClientId > 0 && !session?.user.permissions.includes('security.manage')
  const [clients, setClients] = useState<Client[]>([])
  const [rows, setRows] = useState<TravelAdvance[]>([])
  const [clientId, setClientId] = useState(scopedClientId)
  const [status, setStatus] = useState('')
  const [selected, setSelected] = useState<TravelAdvance | null>(null)
  const [action, setAction] = useState<'pay' | 'settle' | 'recover' | ''>('')
  const [deductions, setDeductions] = useState<Component[]>([])
  const [recoveryMonth, setRecoveryMonth] = useState('')
  const [recoveryComponent, setRecoveryComponent] = useState<number>(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [recoveryLink, setRecoveryLink] = useState<{ url: string; month: string } | null>(null)
  const canPay = session?.user.permissions.includes("payroll.payments")
  const canReviewAdjustments = session?.user.permissions.includes("payroll.run")
  const [form, setForm] = useState({ amount: 0, mode: 'Bank Transfer', reference: '', date: new Date().toISOString().slice(0, 10), remarks: '' })

  const load = async () => setRows(await getTravelAdvances(clientId, status))
  useEffect(() => { void getClients(true).then(setClients) }, [])
  useEffect(() => { void load() }, [clientId, status])

  const summary = useMemo(() => ({
    approved: rows.reduce((sum, row) => sum + Number(row.approvedAmount || 0), 0),
    paid: rows.reduce((sum, row) => sum + Number(row.paidAmount || 0), 0),
    open: rows.reduce((sum, row) => sum + openBalance(row), 0)
  }), [rows])

  const openAction = (row: TravelAdvance, nextAction: typeof action) => {
    const defaultAmount = nextAction === 'pay'
      ? Math.max(row.approvedAmount - row.paidAmount, 0)
      : nextAction === 'settle' || nextAction === 'recover'
        ? openBalance(row)
        : 0
    setSelected(row)
    setAction(nextAction)
    setError('')
    if (nextAction === 'recover') {
      setRecoveryMonth('')
      setRecoveryComponent(0)
      void getSetup(setup0).then(setup => {
        const eligible = setup.salaryComponents.filter(item => item.active && item.category === 'Deduction' && (!item.statutoryType || item.statutoryType === 'None'))
        setDeductions(eligible)
        setRecoveryComponent(eligible.find(item => item.code === 'RECOVERY')?.id ?? 0)
      })
    }
    setForm({ amount: defaultAmount, mode: row.paymentMode || 'Bank Transfer', reference: row.paymentReference || '', date: new Date().toISOString().slice(0, 10), remarks: '' })
  }

  const saveAction = async () => {
    if (!selected || !action || saving) return
    setSaving(true)
    setError('')
    try {
      const response = action === 'pay'
        ? await payTravelAdvance(selected.id, { paidAmount: form.amount, paymentMode: form.mode, paymentReference: form.reference, paidDate: form.date, remarks: form.remarks })
        : action === 'settle'
          ? await settleTravelAdvance(selected.id, { settledAmount: form.amount, remarks: form.remarks })
          : await recoverTravelAdvance(selected.id, { recoverableAmount: form.amount, remarks: form.remarks, payPeriod: recoveryMonth, componentId: recoveryComponent })
      if (!response.ok) { setError(response.error || 'Unable to save travel advance.'); return }
      if (action === 'recover') {
        const params = new URLSearchParams({ source: 'travel-advances', clientId: String(selected.clientId), employeeId: String(selected.employeeId), month: recoveryMonth })
        setRecoveryLink({ url: '/payroll/adjustments?' + params.toString(), month: recoveryMonth })
      }
      setSelected(null)
      setAction('')
      await load()
    } finally { setSaving(false) }
  }

  return <section className="travel-advances-page">
    <div className="card report-workspace travel-advance-workspace">
      <div className="travel-advance-filters">
        {!clientScoped && <PageHeaderPortal slot="workspace-client-controls"><SearchSelect ariaLabel="Travel advances client" value={clientId} onChange={value => setClientId(Number(value))} options={selectOptions(clients.map(clientChoice), 'All clients', 0)} /></PageHeaderPortal>}
        <label><span>Status</span><SearchSelect value={status} onChange={setStatus} options={selectOptions(statuses, 'All statuses')} /></label>
        <Button onClick={() => void load()}>Refresh</Button>
      </div>
      {recoveryLink && <Alert type="success" showIcon closable onClose={() => setRecoveryLink(null)} message={"Payroll recovery queued for " + recoveryLink.month}
        action={canReviewAdjustments && <Link to={recoveryLink.url}>View adjustment</Link>} />}
      <div className="travel-advance-summary">
        <article><span>Approved</span><b>{money(summary.approved)}</b></article>
        <article><span>Paid</span><b>{money(summary.paid)}</b></article>
        <article><span>Open advance</span><b>{money(summary.open)}</b></article>
      </div>
    </div>
    <div className="card report-result">
      <DataTable
        rows={rows}
        getRowId={row => row.id}
        exportFileName="travel-advances"
        emptyText="No travel advances found."
        columns={[
          { key: 'requestNumber', label: 'Travel request', render: row => <><b>{row.requestNumber}</b><small>{row.clientName}</small></>, value: row => row.requestNumber },
          { key: 'employeeName', label: 'Employee', render: row => <><b>{row.employeeName}</b><small>{row.employeeCode}</small></>, value: row => `${row.employeeCode} ${row.employeeName}` },
          { key: 'approvedAmount', label: 'Approved', render: row => money(row.approvedAmount), value: row => row.approvedAmount },
          { key: 'paidAmount', label: 'Paid', render: row => money(row.paidAmount), value: row => row.paidAmount },
          { key: 'settledAmount', label: 'Settled', render: row => money(row.settledAmount), value: row => row.settledAmount },
          { key: 'recoverableAmount', label: 'Recoverable', value: row => row.recoverableAmount, render: row => money(row.recoverableAmount) },
          { key: 'open', label: 'Open', render: row => money(openBalance(row)), value: row => openBalance(row) },
          { key: 'dueDate', label: 'Due date', render: row => dateText(row.dueDate), value: row => row.dueDate || '' },
          { key: 'status', label: 'Status', render: row => <span className={`task-status ${row.status.toLowerCase().replace(/\s+/g, '-')}`}>{row.status}</span>, value: row => row.status }
        ]}
        actions={row => <div className="travel-advance-actions">
          {canPay && row.approvedAmount > row.paidAmount && !['Cancelled', 'Settled'].includes(row.status) && <Button size="small" type="primary" onClick={() => openAction(row, 'pay')}>Pay</Button>}
          {canPay && openBalance(row) > 0 && <Button size="small" onClick={() => openAction(row, 'settle')}>Settle</Button>}
          {canPay && openBalance(row) > 0 && <Button size="small" danger onClick={() => openAction(row, 'recover')}>Recover</Button>}
        </div>}
      />
    </div>
    <Modal title={action === "pay" ? "Pay travel advance" : action === "settle" ? "Settle travel advance" : "Recover through payroll"}
      open={!!selected && !!action} onCancel={() => { if (!saving) { setSelected(null); setAction("") } }} onOk={() => void saveAction()}
      confirmLoading={saving} okButtonProps={{ disabled: form.amount <= 0 || (action === "recover" && (!recoveryMonth || !recoveryComponent)) }}
      okText={action === "pay" ? "Record payment" : action === "settle" ? "Settle" : "Queue payroll recovery"} width={620}>
      {selected && <div className="travel-advance-modal">
        <div className="travel-advance-context"><b>{selected.requestNumber}</b><span>{selected.employeeName} / {selected.employeeCode}</span><span>Open amount: {money(openBalance(selected))}</span></div>
        <label><span>Amount</span><input type="number" min={0} value={form.amount} onChange={event => setForm({ ...form, amount: Number(event.target.value || 0) })} /></label>
        {action === 'pay' && <><label><span>Payment mode</span><select value={form.mode} onChange={event => setForm({ ...form, mode: event.target.value })}><option>Bank Transfer</option><option>Cash</option><option>Company Card</option><option>Cheque</option></select></label><label><span>Payment reference</span><input value={form.reference} onChange={event => setForm({ ...form, reference: event.target.value })} /></label><label><span>Paid date</span><input type="date" value={form.date} onChange={event => setForm({ ...form, date: event.target.value })} /></label></>}
        {action === "recover" && <>
          <label><span>Payroll month</span><input required type="month" value={recoveryMonth} onChange={event => setRecoveryMonth(event.target.value)} /></label>
          <label><span>Salary Component</span><SearchSelect value={recoveryComponent} onChange={value => setRecoveryComponent(Number(value))}
            options={[{ value: 0, label: "Select a deduction component" }, ...deductions.map(item => ({ value: item.id, label: item.name + " / " + item.code }))]} /></label>
        </>}
        {error && <Alert type="error" showIcon message={error} />}
        <label><span>Remarks</span><textarea value={form.remarks} onChange={event => setForm({ ...form, remarks: event.target.value })} /></label>
      </div>}
    </Modal>
  </section>
}
