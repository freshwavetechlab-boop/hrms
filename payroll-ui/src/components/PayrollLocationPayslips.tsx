import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Space, Spin } from 'antd'
import { DownloadOutlined } from '@ant-design/icons'
import DataTable from './DataTable'
import SearchSelect from './SearchSelect'
import PdfCanvasPreview from './PdfCanvasPreview'
import { getLocationPayslipPdf, getLocationPayslips, getLocationPayslipsPdf, type LocationPayslip, type PayslipPdf } from '../services/payslipService'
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

export default function PayrollLocationPayslips({ run }: { run: PayRun }) {
  const [open, setOpen] = useState(false), [loading, setLoading] = useState(false), [pdfBusy, setPdfBusy] = useState(false)
  const [slips, setSlips] = useState<LocationPayslip[]>([]), [error, setError] = useState(''), [locationId, setLocationId] = useState(0)
  const [preview, setPreview] = useState<Preview | null>(null)
  const listRequest = useRef<AbortController | null>(null)
  const previewRequest = useRef<AbortController | null>(null)
  const downloadRequest = useRef<AbortController | null>(null)

  useEffect(() => () => {
    listRequest.current?.abort()
    previewRequest.current?.abort()
    downloadRequest.current?.abort()
  }, [])

  const show = async () => {
    listRequest.current?.abort()
    const request = new AbortController()
    listRequest.current = request
    setOpen(true); setLoading(true); setSlips([]); setError(''); setLocationId(0)
    const result = await getLocationPayslips(run.id, { signal: request.signal })
    if (request.signal.aborted) return
    setLoading(false)
    if (result.ok) setSlips(result.data)
    else setError(result.error || 'Unable to load saved location payslips.')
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
    listRequest.current?.abort()
    downloadRequest.current?.abort()
    downloadRequest.current = null
    setPdfBusy(false)
    closePreview()
    setOpen(false)
  }

  const locations = [...new Map(slips.map(slip => [slip.workLocationId, slip.workLocationName])).entries()].sort((a, b) => a[1].localeCompare(b[1]))
  const rows = slips.filter(slip => !locationId || slip.workLocationId === locationId)
  const download = async () => {
    if (downloadRequest.current || !rows.length) return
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
    <Drawer title={`${run.clientName} · ${run.payPeriod} · Location payslips`} width="min(1080px,98vw)" open={open} onClose={close}
      footer={<Space wrap><SearchSelect value={locationId} disabled={loading || pdfBusy} options={[{ value: 0, label: 'All locations' }, ...locations.map(([value, label]) => ({ value, label }))]} onChange={value => setLocationId(Number(value))} />
        <span>{rows.length} slips · {money(rows.reduce((sum, row) => sum + row.netPay, 0))}</span><Button aria-label={`Download PDF (${rows.length})`} type="primary" icon={<DownloadOutlined />} loading={pdfBusy} disabled={loading || !rows.length} onClick={() => void download()}>Download PDF ({rows.length})</Button></Space>}>
      {run.status === 'Draft' || run.status === 'Pending Approval' ? <Alert type="info" showIcon message="Draft previews are marked DRAFT. Approval, payment and delivery are separate actions." /> : null}
      {error && <Alert type="error" showIcon message={error} />}
      <DataTable rows={rows} loading={loading} getRowId={row => `${row.employeeId}:${row.partKey}`} scrollY={560} exportDisabled columns={[
        { key: 'employeeName', label: 'Employee', value: row => `${row.employeeName} ${row.employeeCode}`, render: row => <>{row.employeeName}<small>{row.employeeCode}</small></> },
        { key: 'workLocationName', label: 'Location' }, { key: 'payableDays', label: 'Payable days' },
        { key: 'grossPay', label: 'Gross', value: row => money(row.grossPay) }, { key: 'totalDeductions', label: 'Deductions', value: row => money(row.totalDeductions) },
        { key: 'netPay', label: 'Net pay', value: row => money(row.netPay) },
      ]} actions={row => <Button size="small" onClick={() => void showPreview(row)}>Preview</Button>} />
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
