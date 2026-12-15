import { useState } from 'react'
import { Alert, Button, Checkbox, Space, Upload, message } from 'antd'
import { DownloadOutlined, RocketOutlined, UploadOutlined } from '@ant-design/icons'
import { getJsonResult, postJson } from '../../services/apiClient'
import type { Client, Drop } from '../../types/payroll'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import RecruitmentQWorkbookErrors from './RecruitmentQWorkbookErrors'
import { downloadQWorkbook, qWorkbookDataRows, qWorkbookSheet, readQWorkbook, type QWorkbookBatch, type QWorkbookColumn, type QWorkbookIssue, type QWorkbookResult, type QWorkbookRow } from './recruitmentQBulkWorkbook'

const sheetName = 'Hiring Needs'
const columns: QWorkbookColumn[] = [
  { key: 'title', label: 'Role needed', required: true }, { key: 'client', label: 'Client' },
  { key: 'department', label: 'Team / Department', required: true }, { key: 'openings', label: 'How many people?' },
  { key: 'city', label: 'City', required: true }, { key: 'street', label: 'Street', allowMissing: true },
  { key: 'state', label: 'State', allowMissing: true },
  { key: 'minYears', label: 'Min Experience Years' }, { key: 'maxYears', label: 'Max Experience Years' },
  { key: 'salary', label: 'Salary Budget (INR/year)', required: true }, { key: 'priority', label: 'How urgent?' },
  { key: 'requester', label: 'Requested by (Email)', required: true }, { key: 'notes', label: 'Notes' },
  { key: 'description', label: 'About the Job', required: true }, { key: 'ats', label: 'ATS Threshold (%)' },
  { key: 'start', label: 'Start Date (DD-MM-YYYY)' }, { key: 'end', label: 'End Date (DD-MM-YYYY)' },
]
const referenceColumns: QWorkbookColumn[] = [
  { key: 'requestCode', label: 'Hiring Request No.', allowMissing: true },
  { key: 'jobCode', label: 'Job Code', allowMissing: true },
]
const importColumns: QWorkbookColumn[] = [...columns, ...referenceColumns,
  { key: 'minMonths', label: 'Min Experience Months', allowMissing: true },
  { key: 'maxMonths', label: 'Max Experience Months', allowMissing: true },
]
const columnIndex = (key: string) => columns.findIndex(column => column.key === key)
const bulkPath = (clientId: number, confirm: boolean) => `/api/recruitment/quick/roles/bulk?clientId=${clientId}&confirm=${confirm}`
const apiOptions = { toast: false as const, loader: false, timeoutMs: 120_000 }

export default function RecruitmentQBulkHiring({ clientId, clientName, clients, onClose, onImported, onBusy }: {
  clientId: number
  clientName: string
  clients: readonly Client[]
  onClose: () => void
  onImported: () => void
  onBusy: (busy: boolean) => void
}) {
  const [includeExisting, setIncludeExisting] = useState(false)
  const [batch, setBatch] = useState<QWorkbookBatch & { byClient: Map<number, QWorkbookRow[]> }>()
  const [filename, setFilename] = useState('')
  const [issues, setIssues] = useState<QWorkbookIssue[]>([])
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const [busy, setBusy] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const activeClients = clients.filter(client => client.isActive !== false)
  const normalize = (value: string) => value.trim().toLowerCase()
  const clientOptions = activeClients.map(client => ({ ...client,
    label: activeClients.some(other => other.id !== client.id && normalize(other.name) === normalize(client.name))
      ? `${client.name} (${client.id})` : client.name,
  })).sort((left, right) => left.label.localeCompare(right.label))

  async function download() {
    setError('')
    setDownloading(true)
    try {
      const result = await getJsonResult<Drop[]>(`/api/dropdowns?clientId=${clientId}`, [], {
        ...apiOptions, headers: { 'X-Client-Id': String(clientId) },
      })
      const states = [...new Set(result.data.filter(item => item.type === 'State' && item.isActive && item.clientId === 0)
        .map(item => item.value.trim()).filter(Boolean))].sort((left, right) => left.localeCompare(right))
      if (!result.ok || !states.length) throw new Error('Could not load the list of states. Try downloading again.')
      const defaults: Record<string, string | number> = { client: clientOptions.find(client => client.id === clientId)?.label ?? clientName,
        openings: 1, minYears: 0, maxYears: 0, priority: 'Normal', ats: 60 }
      const exportColumns = includeExisting ? [...columns, ...referenceColumns] : columns
      const sheet = qWorkbookSheet(sheetName, exportColumns, includeExisting ? undefined : columns.map(column => defaults[column.key] ?? ''))
      if (includeExisting) {
        const saved = await getJsonResult(`/api/recruitment/quick/roles/bulk/export?clientId=${clientId}`, [] as Record<string, string>[], {
          ...apiOptions, headers: { 'X-Client-Id': String(clientId) },
        })
        if (!saved.ok) throw new Error('Could not load saved hiring needs. Try downloading again.')
        if (!saved.data.length) throw new Error('There are no hiring needs you can edit for this client. Uncheck Include existing data for a blank template.')
        sheet.rows.push(...qWorkbookDataRows(exportColumns, saved.data.map(row => ({ ...row, client: String(defaults.client || row.client) }))))
      }
      sheet.columnOptions = [{ column: columnIndex('priority'), options: ['Urgent', 'Normal', 'Can wait'] }]
      sheet.definedNames = [{ name: 'HiringClients', formula: `Options!$A$2:$A$${clientOptions.length + 1}` },
        { name: 'HiringStates', formula: `Options!$B$2:$B$${states.length + 1}` }]
      sheet.listValidations = [{ column: columnIndex('client'), formula: 'HiringClients' },
        { column: columnIndex('state'), formula: 'HiringStates' }]
      downloadQWorkbook('bulk-hiring-needs.xlsx', sheet, [{ name: 'Options', hidden: true, rows: [['Client', 'State'],
        ...Array.from({ length: Math.max(clientOptions.length, states.length) }, (_, index) => [clientOptions[index]?.label ?? '', states[index] ?? ''])] }], includeExisting)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not download the template.')
    } finally {
      setDownloading(false)
    }
  }

  function submitWorkbook(targetClientId: number, workbook: QWorkbookBatch, confirm: boolean) {
    return postJson(bulkPath(targetClientId, confirm), workbook, null as QWorkbookResult | null, {
      ...apiOptions, headers: { 'X-Client-Id': String(targetClientId) },
    })
  }

  async function preview(file: File) {
    setBatch(undefined)
    setIssues([])
    setError('')
    setProgress('')
    setFilename(file.name)
    setBusy(true)
    try {
      const { batch: workbook, issues: sheetIssues } = await readQWorkbook(file, sheetName, importColumns, cells =>
        Object.entries(cells).some(([key, value]) => value && !['client','openings','minYears','minMonths','maxYears','maxMonths','priority','ats'].includes(key)))
      if (sheetIssues.length) { setIssues(sheetIssues); return }
      workbook.updateExisting ||= workbook.rows.some(row => Boolean(row.cells.requestCode || row.cells.jobCode))
      const byClient = new Map<number, QWorkbookRow[]>()
      const rowIssues: QWorkbookIssue[] = []
      for (const row of workbook.rows) {
        const value = normalize(row.cells.client)
        const client = value ? clientOptions.find(option => normalize(option.label) === value) : clientOptions.find(option => option.id === clientId)
        if (!client || (workbook.updateExisting && client.id !== clientId)) {
          rowIssues.push({ rowNumber: row.rowNumber, column: 'Client', message: workbook.updateExisting ? 'Keep the original client on saved rows.' : 'Choose a client from the dropdown.' })
          continue
        }
        const groupedRows = byClient.get(client.id) ?? []
        groupedRows.push({ ...row, cells: { ...row.cells, client: client.name } })
        byClient.set(client.id, groupedRows)
      }
      for (const [targetClientId, rows] of byClient) {
        const result = await submitWorkbook(targetClientId, { ...workbook, rows }, false)
        if (!result.ok || !result.data) throw new Error('Could not check the Excel file. Check the selected client and upload it again.')
        rowIssues.push(...result.data.issues)
      }
      setIssues(rowIssues.sort((left, right) => left.rowNumber - right.rowNumber))
      if (!rowIssues.length) setBatch({ ...workbook, byClient })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read the workbook.')
    } finally {
      setBusy(false)
    }
  }

  async function publish() {
    if (!batch || busy) return
    setBusy(true)
    onBusy(true)
    setError('')
    const failures: QWorkbookIssue[] = []
    let published = 0
    let processed = 0
    try {
      for (const [targetClientId, clientRows] of batch.byClient) {
        for (let start = 0; start < clientRows.length; start += 10) {
          const rows = clientRows.slice(start, start + 10)
          setProgress(`Processing ${processed + 1}–${processed + rows.length} of ${batch.rows.length} rows…`)
          const result = await submitWorkbook(targetClientId, { batchKey: batch.batchKey, updateExisting: batch.updateExisting, rows }, true)
          if (!result.ok || !result.data) throw new Error('The import stopped. Upload the same Excel file to continue.')
          published += batch.updateExisting ? result.data.updated : result.data.published
          processed += rows.length
          failures.push(...result.data.issues)
        }
      }
      const resultText = batch.updateExisting ? 'hiring needs updated' : 'jobs published'
      setProgress(`${published} of ${batch.rows.length} ${resultText}.`)
      void (failures.length ? message.warning : message.success)(`${published} ${resultText}.`)
    } catch (cause) {
      setProgress(`${published} rows saved before the import stopped.`)
      setError(cause instanceof Error ? cause.message : 'Could not finish saving.')
    } finally {
      setIssues(failures)
      setBatch(undefined)
      setBusy(false)
      onBusy(false)
      onImported()
    }
  }

  return <RecruitmentQEditorDrawer open title="Bulk hiring needs" description={clientName} onClose={onClose} closable={!busy}
    maskClosable={!busy} keyboard={!busy}
    footer={<Space wrap><Button onClick={onClose} disabled={busy}>Close</Button><Button type="primary" icon={<RocketOutlined />}
      disabled={!batch || busy} loading={busy && Boolean(batch)} onClick={() => void publish()}>{batch?.updateExisting ? 'Update hiring needs' : 'Import & publish'}</Button></Space>}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <RecruitmentQWorkbookErrors error={error} issues={issues} />
      <Space wrap>
        <Button icon={<DownloadOutlined />} onClick={() => void download()} disabled={busy || !clientOptions.length} loading={downloading}>Download template</Button>
        <Checkbox checked={includeExisting} disabled={busy || downloading} onChange={event => setIncludeExisting(event.target.checked)}>Include existing data</Checkbox>
        <Upload accept=".xlsx" showUploadList={false} disabled={busy} beforeUpload={file => { void preview(file); return false }}>
          <Button icon={<UploadOutlined />} loading={busy && !batch}>Upload completed Excel</Button>
        </Upload>
      </Space>
      <Alert type="info" showIcon message="One row per hiring need"
        description="Keep the Hiring Request No. and Job Code when editing saved rows. Use at least 30 words in About the Job. Enter dates as DD-MM-YYYY." />
      {filename && <span>{filename}</span>}
      {progress && <Alert type={busy ? 'info' : issues.length || error ? 'warning' : 'success'} showIcon message={progress} />}
    </Space>
  </RecruitmentQEditorDrawer>
}
