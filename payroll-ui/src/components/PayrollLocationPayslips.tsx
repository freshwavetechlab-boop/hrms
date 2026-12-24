import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Space, Spin } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import DataTable from './DataTable'
import SearchSelect from './SearchSelect'
import { useAuthSession } from './AuthGate'
import { notifyEmployeeMasterSaved } from '../services/employeeMasterChanges'
import PayslipReferenceEditor from './PayslipReferenceEditor'
import './PayrollReview.css'
import PdfCanvasPreview from './PdfCanvasPreview'
import { getLocationPayslipPdf, getLocationPayslips, getLocationPayslipsPdf, type LocationPayslip, type LocationPayslipIssue, type PayslipPdf } from '../services/payslipService'
import type { PayRun } from '../types/payroll'
import { money } from '../utils/salary'

type Preview = {
  slip: LocationPayslip
  pdf?: PayslipPdf
  error?: string
}

function savePdf({ blob, fileName }: PayslipPdf) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  link.href = url
  link.download = fileName
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function PayrollLocationPayslips({ run, onOpen }: { run: PayRun; onOpen?: () => void }) {
  const session = useAuthSession()
  const canEdit = run.status === 'Draft' && run.runType === 'Regular' && session?.user.isActive &&
    session.user.permissions.includes('employees.manage') && session.user.permissions.includes('payroll.run')
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState('')
  const masterChanged = useRef(false)
  const [open, setOpen] = useState(false), [loading, setLoading] = useState(false), [pdfBusy, setPdfBusy] = useState(false)
  const [slips, setSlips] = useState<LocationPayslip[]>([]), [error, setError] = useState(''), [locationId, setLocationId] = useState(0)
  const [issues, setIssues] = useState<LocationPayslipIssue[]>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const listRequest = useRef<AbortController | null>(null)
  const previewRequest = useRef<AbortController | null>(null)
  const downloadRequest = useRef<AbortController | null>(null)

  useEffect(() => () => {
    listRequest.current?.abort()
    previewRequest.current?.abort()
    downloadRequest.current?.abort()
  }, [])

  const show = async (notice = '') => {
    setEditing(false)
    setSaved(notice)
    listRequest.current?.abort()
    const request = new AbortController()
    listRequest.current = request
    onOpen?.()
    setOpen(true); setLoading(true); setIssues([]); setSlips([]); setError(''); setLocationId(0)
    const result = await getLocationPayslips(run.id, { signal: request.signal })
    if (request.signal.aborted) return
    setLoading(false)
    if (!result.ok) setError(result.error || 'Unable to load saved location payslips.')
    else if (Array.isArray(result.data)) setSlips(result.data)
    else {
      setSlips(result.data.slips)
      setIssues(result.data.issues)
    }
  }

  const showPreview = async (slip: LocationPayslip) => {
    previewRequest.current?.abort()
    const request = new AbortController()
    previewRequest.current = request
    setPreview({ slip })
    const result = await getLocationPayslipPdf(run.id, slip, { signal: request.signal })
    if (request.signal.aborted) return
    if (result.ok && result.data) setPreview({ slip, pdf: result.data })
    else setPreview({ slip, error: result.error || 'Unable to prepare the location payslip preview.' })
  }

  const closePreview = () => {
    previewRequest.current?.abort()
    setPreview(null)
  }

  const close = () => {
    if (saving) return
    // The payroll workspace remounts when it refreshes employee eligibility.
    // Defer that refresh until the user has finished reviewing the regenerated slips.
    if (masterChanged.current) {
      masterChanged.current = false
      notifyEmployeeMasterSaved(run.clientId, { payrollEligibilityChanged: true })
    }
    listRequest.current?.abort()
    downloadRequest.current?.abort()
    downloadRequest.current = null
    setPdfBusy(false)
    closePreview()
    setOpen(false)
  }

  const sites = [...slips, ...issues.flatMap(issue => issue.locations)]
  const locations = [...new Map(sites.map(site => [site.workLocationId, site.workLocationName])).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const blocked = issues.filter(issue => !locationId || issue.locations.some(site => site.workLocationId === locationId))
  const canResolve = canEdit && blocked.some(issue => issue.version && issue.locations.some(site => site.selectable))
  const rows = slips.filter(slip => !locationId || slip.workLocationId === locationId)
  const download = async () => {
    if (downloadRequest.current || !rows.length || blocked.length) return
    const request = new AbortController()
    downloadRequest.current = request
    setPdfBusy(true)
    setError('')
    try {
      const result = await getLocationPayslipsPdf(run.id, locationId, { signal: request.signal })
      if (request.signal.aborted) return
      if (!result.ok || !result.data) throw Error(result.error || 'Unable to prepare location PDF.')
      savePdf(result.data)
    } catch (reason) {
      if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : 'PDF download failed.')
    } finally {
      if (downloadRequest.current === request) downloadRequest.current = null
      if (!request.signal.aborted) setPdfBusy(false)
    }
  }
  const previewPdf = preview?.pdf

  return <>
    <Button aria-label="Location payslips" icon={<DownloadOutlined />} disabled={!['Draft', 'Pending Approval', 'Approved', 'Partially Paid', 'Paid'].includes(run.status)} onClick={() => void show()}>Location payslips</Button>
    <Drawer className="location-payslip-drawer" title={`${run.clientName} · ${run.payPeriod} · Location payslips`} width="min(1080px,98vw)" open={open} onClose={close}
      closable={!saving} keyboard={!saving} maskClosable={!saving}
      footer={!editing && <Space wrap><SearchSelect ariaLabel="Payslip location" value={locationId} disabled={loading || pdfBusy} options={[{ value: 0, label: 'All locations' }, ...locations.map(([value, label]) => ({ value, label }))]} onChange={value => setLocationId(Number(value))} />
        <span>{rows.length} {rows.length === 1 ? 'slip' : 'slips'} ready · {money(rows.reduce((sum, row) => sum + row.netPay, 0))}</span><Button aria-label={`Download PDF (${rows.length})`} type="primary" icon={<DownloadOutlined />} loading={pdfBusy} disabled={loading || !rows.length || blocked.length > 0} onClick={() => void download()}>Download PDF ({rows.length})</Button></Space>}>
      {run.status === 'Draft' || run.status === 'Pending Approval' ? <Alert type="info" showIcon message="Draft previews are marked DRAFT. Approval, payment and delivery are separate actions." /> : null}
      {saved && <Alert type="success" showIcon message={saved} />}
      {error && <Alert type="error" showIcon message={error} action={<Button onClick={() => void show()}>Reload list</Button>} />}
      {editing && canResolve && <PayslipReferenceEditor run={run} issues={blocked} onSaving={setSaving}
        onCancel={() => void show()}
        onSaved={(count, changed) => {
          if (changed > 0) {
            masterChanged.current = true
            notifyEmployeeMasterSaved(run.clientId)
          }
          void show(`${count} ${count === 1 ? 'reference' : 'references'} saved. ${changed} Employee Master ${changed === 1 ? 'location updated' : 'locations updated'}.`)
        }} />}
      {(!editing || !canResolve) && blocked.length > 0 && <Alert type="warning" showIcon
        action={canResolve ? <Button type="primary" disabled={pdfBusy} onClick={() => setEditing(true)}>Set locations ({blocked.length})</Button> : undefined}
        message={`${blocked.length} ${blocked.length === 1 ? 'employee needs' : 'employees need'} a monthly reference location`}
        description={<>
          <div>{canResolve ? 'Select locations for this draft and update Employee Master.' :
            run.status !== 'Draft' ? 'Only a regular draft can be updated.' : !canEdit ? 'Ask a payroll operator with Employee Master edit access to set these locations.' :
              'Check the saved assignments and active work locations for this client.'} The batch PDF is paused for affected locations.</div>
          <ul className="location-payslip-issues">
            {blocked.map(issue => <li key={issue.employeeId}>
              <strong>{issue.employeeCode} · {issue.employeeName}</strong> — {issue.locations.map(site => site.workLocationName).join(', ')}
            </li>)}
          </ul>
          {rows.length > 0 && <div>Preview ready slips individually or select an unaffected location to download a batch.</div>}
        </>} />}
      {(!editing || !canResolve) && (loading || rows.length > 0 || (!error && !blocked.length)) && <DataTable key={locationId} rows={rows} loading={loading}
        getRowId={row => `${row.employeeId}:${row.partKey}`} scrollY="clamp(180px, 44vh, 560px)" hideExport actionsWidth={110} rowLabel="slips"
        emptyText="No saved payslips for this selection." columns={[
        { key: 'employeeName', label: 'Employee', width: 186, wrap: true, value: row => `${row.employeeName} ${row.employeeCode}`, render: row => <>{row.employeeName}<small>{row.employeeCode}</small></> },
        { key: 'workLocationName', label: 'Location', width: 166, wrap: true }, { key: 'payableDays', label: 'Payable days', width: 144 },
        { key: 'grossPay', label: 'Gross', width: 125, value: row => money(row.grossPay) }, { key: 'totalDeductions', label: 'Deductions', width: 144, value: row => money(row.totalDeductions) },
        { key: 'netPay', label: 'Net pay', width: 130, value: row => money(row.netPay) },
      ]} actions={row => <Button size="small" onClick={() => void showPreview(row)}>Preview</Button>} />}
    </Drawer>
    <Drawer title={preview ? `${preview.slip.employeeCode} · ${preview.slip.workLocationName}` : 'Payslip'} open={!!preview} onClose={closePreview} width="min(900px,98vw)"
      extra={previewPdf && <Button aria-label="Download PDF" icon={<DownloadOutlined />} onClick={() => savePdf(previewPdf)}>Download PDF</Button>}>
      {previewPdf ? (
        <PdfCanvasPreview blob={previewPdf.blob} title="Saved location payslip preview" />
      ) : preview?.error ? (
        <Space direction="vertical">
          <Alert type="error" showIcon message={preview.error} />
          <Button onClick={() => void showPreview(preview.slip)}>Retry preview</Button>
        </Space>
      ) : preview && (
        <div className="local-pdf-loading" role="status"><Spin /><span>Loading payslip preview…</span></div>
      )}
    </Drawer>
  </>
}
