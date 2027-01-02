import { useEffect, useState } from 'react'
import { Alert, Button, Checkbox, Select, Space, Tag, Upload, message } from 'antd'
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons'
import { getJsonResult, postForm, postJson } from '../../services/apiClient'
import { xlsxColumnName, type XlsxSheet } from '../../utils/xlsx'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import RecruitmentQCandidateHiring, { saveCandidateReplacement, type CandidateHiring } from './RecruitmentQCandidateHiring'
import RecruitmentQWorkbookErrors from './RecruitmentQWorkbookErrors'
import { downloadQWorkbook, qWorkbookDataRows, qWorkbookSheet, readQWorkbook, type QWorkbookBatch, type QWorkbookColumn, type QWorkbookIssue } from './recruitmentQBulkWorkbook'

const sheetName = 'Candidates'
const columns: QWorkbookColumn[] = [
  { key: 'job', label: 'Job Code', required: true }, { key: 'firstName', label: 'First Name', required: true },
  { key: 'lastName', label: 'Last Name' }, { key: 'email', label: 'Email', required: true },
  { key: 'phone', label: 'Mobile', required: true }, { key: 'years', label: 'Experience Years' }, { key: 'months', label: 'Experience Months' },
  { key: 'title', label: 'Current Job Title' }, { key: 'company', label: 'Current Company' }, { key: 'location', label: 'Current Location' },
  { key: 'currentCtc', label: 'Current CTC (LPA)' }, { key: 'expectedCtc', label: 'Expected CTC (LPA)' }, { key: 'notice', label: 'Notice Period (Days)' },
  { key: 'resume', label: 'Resume File Name' }, { key: 'ats', label: 'ATS Score (0–100)' }, { key: 'status', label: 'Status' },
  { key: 'annualCtc', label: 'Approved Annual CTC (INR/year)' }, { key: 'joining', label: 'Joining Date (DD-MM-YYYY)' },
  { key: 'grade', label: 'Grade' }, { key: 'employmentType', label: 'Employee Type' },
  { key: 'skillCategory', label: 'Employee Category' }, { key: 'reportingManagerEmail', label: 'Reporting Manager Email' },
  { key: 'gender', label: 'Gender' }, { key: 'address', label: 'Address' },
  { key: 'district', label: 'District' }, { key: 'state', label: 'State' },
]
const applicationCode: QWorkbookColumn = { key: 'applicationCode', label: 'Application Code', allowMissing: true }
const irctcOfferFields: QWorkbookColumn[] = [
  { key: 'offerDesignation', label: 'Offer Designation', allowMissing: true },
  { key: 'offerWorkState', label: 'Offer Work State', allowMissing: true },
  { key: 'offerRegionalOffice', label: 'IRCTC Regional Office', allowMissing: true },
]
const root = '/api/recruitment/quick/bulk-candidates'
const options = { toast: false as const, loader: false, timeoutMs: 120_000 }
type CandidateResult = { imported: number; offerDrafts: number; issues: QWorkbookIssue[]; positionIds: number[] }
type WorkbookJob = { id: number; code: string; title: string; location: string; stages: string[] }
type JobChoice = Omit<WorkbookJob, 'stages'> & { positionId: number; candidateCount: number }
type CandidateTemplate = { jobs: WorkbookJob[]; records: Record<string, string>[]; irctcContract?: boolean }

const loadJobChoices = (clientId: number) => getJsonResult(`${root}/choices?clientId=${clientId}`, [] as JobChoice[], options)

function downloadTemplate(jobs: WorkbookJob[], records: Record<string, string>[] | undefined, irctcContract: boolean) {
  const exportColumns = [...columns, ...(irctcContract ? irctcOfferFields : []), ...(records ? [applicationCode] : [])]
  const sheet = qWorkbookSheet(sheetName, exportColumns, !records && jobs.length === 1 ? [jobs[0].code] : undefined)
  if (records) sheet.rows.push(...qWorkbookDataRows(exportColumns, records))
  sheet.textColumns = [0, 4]
  const combinedStages = [...new Set(jobs.flatMap(job => job.stages))]
  const stageColumns = [combinedStages, ...jobs.map(job => job.stages)]
  const stageLists: XlsxSheet = { name: 'Stages', hidden: true, rows: [['All selected jobs', ...jobs.map(job => job.code)],
    ...Array.from({ length: combinedStages.length }, (_, row) => stageColumns.map(stages => stages[row] ?? ''))] }
  sheet.definedNames = [{ name: 'Q_JobCodes', formula: `Jobs!$A$2:$A$${jobs.length + 1}` }, ...stageColumns.map((stages, index) => {
    const letter = xlsxColumnName(index + 1)
    return { name: `Q_Stages_${index}`, formula: `Stages!$${letter}$2:$${letter}$${Math.max(stages.length, 1) + 1}` }
  })]
  // Excel list validation needs a cell range. Apply the fallback to the lookup before resolving the named range.
  const statusList = jobs.length === 1 ? 'Q_Stages_1' : 'INDIRECT("Q_Stages_"&IFERROR(MATCH($A2,Q_JobCodes,0),0))'
  sheet.listValidations = [{ column: 0, formula: 'Q_JobCodes' },
    { column: columns.findIndex(column => column.key === 'status'), formula: statusList }]
  downloadQWorkbook('bulk-candidates.xlsx', sheet, [{
    name: 'Jobs', rows: [['Job Code', 'Job Title', 'Work Location'], ...jobs.map(job => [job.code, job.title, job.location])],
    columnWidths: [24, 55, 35], styleHeaderRow: true, freezeRows: 1,
  }, stageLists], Boolean(records))
}

export default function RecruitmentQBulkCandidates({ clientId, clientName, positionId, postingId, onClose, onImported, onBusy }: {
  clientId: number; clientName?: string; positionId: number; postingId?: number; onClose: () => void; onImported: () => void; onBusy: (busy: boolean) => void
}) {
  const [jobs, setJobs] = useState<JobChoice[]>([])
  const [selected, setSelected] = useState<number[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [workbook, setWorkbook] = useState<File>()
  const [resumes, setResumes] = useState<File[]>([])
  const [batch, setBatch] = useState<QWorkbookBatch>()
  const [includeExisting, setIncludeExisting] = useState(false)
  const [issues, setIssues] = useState<QWorkbookIssue[]>([])
  const [error, setError] = useState('')
  const [progress, setProgress] = useState('')
  const [hiring, setHiring] = useState<CandidateHiring>({ replacement: false, employeeIds: [] })
  const path = `${root}?clientId=${clientId}`

  useEffect(() => {
    let active = true
    void loadJobChoices(clientId).then(result => {
      if (!active) return
      if (!result.ok) { setError('Could not load jobs. Reopen Bulk candidates and try again.'); return }
      setJobs(result.data)
      setSelected(result.data.filter(job => postingId ? job.id === postingId : job.positionId === positionId).slice(0, 1).map(job => job.id))
    }).catch(() => { if (active) setError('Could not load jobs.') }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [clientId, positionId, postingId])

  async function download() {
    setError('')
    setBusy(true)
    try {
      const result = await postJson(`${root}/template?clientId=${clientId}&includeExisting=${includeExisting}`, selected, null as CandidateTemplate | null, options)
      if (!result.ok || !result.data || (selected.length > 0 && result.data.jobs.length !== selected.length))
        throw new Error('Could not download the template. Check the selected jobs and try again.')
      const { jobs, records } = result.data
      if (includeExisting && !records.length)
        throw new Error(selected.length ? 'No saved applications for the selected jobs. Clear the job filter to include all available applications.'
          : 'No saved applications are available for this client. Uncheck Include existing data to start a new workbook.')
      if (!jobs.length) throw new Error('No jobs were returned. Reopen Bulk candidates and try again.')
      downloadTemplate(jobs, includeExisting ? records : undefined, Boolean(result.data.irctcContract))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not download the workbook.')
    } finally { setBusy(false) }
  }

  async function preview(file: File, currentResumes = resumes) {
    setWorkbook(file)
    setBatch(undefined)
    setIssues([])
    setError('')
    setProgress('')
    setBusy(true)
    try {
      const { batch, issues: workbookIssues } = await readQWorkbook(file, sheetName, [...columns, ...irctcOfferFields, applicationCode],
        cells => Object.entries(cells).some(([key, value]) => key !== 'job' && value))
      if (workbookIssues.length) { setIssues(workbookIssues); return }
      batch.updateExisting ||= batch.rows.some(row => Boolean(row.cells.applicationCode))
      if (includeExisting && !batch.updateExisting)
        throw new Error('This is a new-candidate workbook. Download existing data to update applications, or uncheck Include existing data for a new import.')
      const result = await postJson(`${path}&confirm=false`, {
        postingIds: selected, rows: batch.rows, updateExisting: batch.updateExisting, resumeNames: currentResumes.map(resume => resume.name),
        intake: selected.length || batch.updateExisting ? undefined : { requestKey: batch.batchKey, replacement: hiring.replacement },
      }, null as CandidateResult | null, options)
      if (!result.ok || !result.data) throw new Error('Could not check the Excel file. Check the jobs you selected and upload it again.')
      setIssues(result.data.issues)
      if (!result.data.issues.length) setBatch(batch)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not read the workbook.')
    } finally { setBusy(false) }
  }

  async function commit() {
    if (!batch || busy) return
    const { rows, updateExisting } = batch
    setBusy(true)
    onBusy(true)
    const failures: QWorkbookIssue[] = []
    const positions = new Set<number>()
    const autoJob = !selected.length && !updateExisting
    const intake = autoJob ? {
      requestKey: batch.batchKey, openings: rows.length, replacement: hiring.replacement,
      annualCtc: rows.reduce((max, row) => Math.max(max, Number(row.cells.annualCtc.replace(/,/g, '')) || 0), 0),
    } : undefined
    let imported = 0
    let drafts = 0
    try {
      for (let start = 0; start < rows.length;) {
        const block = rows[start].cells.resume ? [rows[start]] : rows.slice(start, start + (autoJob ? 50 : 8))
        const count = block.findIndex((row, index) => index > 0 && row.cells.resume)
        const chunk = count < 0 ? block : block.slice(0, count)
        const matched = resumes.filter(file => chunk.some(row => row.cells.resume.toLowerCase() === file.name.toLowerCase()))
        const codes = new Set(chunk.map(row => row.cells.job.toLowerCase()))
        const postingIds = jobs.filter(job => selected.includes(job.id) && codes.has(job.code.toLowerCase())).map(job => job.id)
        if (selected.length && !postingIds.length) throw new Error('The job selection changed. Check the job codes and upload the file again.')
        const body = { postingIds, rows: chunk, updateExisting, intake, resumeNames: matched.map(file => file.name) }
        const url = `${path}&confirm=true`
        setProgress(`Processing ${start + 1}–${start + chunk.length} of ${rows.length} rows…`)
        const data = new FormData()
        data.append('batch', JSON.stringify(body))
        matched.forEach(file => data.append('resumes', file, file.name))
        const result = matched.length ? await postForm(url, data, null as CandidateResult | null, options)
          : await postJson(url, body, null as CandidateResult | null, options)
        if (!result.ok || !result.data) throw new Error('The import stopped. Upload the same Excel file to continue.')
        failures.push(...result.data.issues)
        result.data.positionIds.forEach(id => positions.add(id))
        imported += result.data.imported
        drafts += result.data.offerDrafts
        start += chunk.length
      }
      if (!updateExisting && hiring.replacement && positions.size) {
        const replacement = await saveCandidateReplacement(clientId, [...positions], hiring.employeeIds)
        if (!replacement.ok) throw new Error(replacement.error || 'Candidates were saved. Could not finish the replacement.')
      }
      setProgress(`${imported} applications saved · ${drafts} offer drafts ready`)
      void (failures.length ? message.warning : message.success)(`${imported} applications saved.`)
    } catch (cause) {
      setProgress(`${imported} applications confirmed before the interruption.`)
      setError(cause instanceof Error ? cause.message : 'Could not finish importing candidates.')
    } finally {
      setIssues(failures)
      setBatch(undefined)
      setBusy(false)
      onBusy(false)
      onImported()
      if (imported > 0) void loadJobChoices(clientId).then(result => { if (result.ok) setJobs(result.data) }).catch(() => undefined)
    }
  }

  return <RecruitmentQEditorDrawer open title="Bulk candidates" description={clientName} onClose={onClose}
    closable={!busy} maskClosable={!busy} keyboard={!busy}
    footer={<Space wrap><Button onClick={onClose} disabled={busy}>Close</Button><Button type="primary" disabled={busy || !batch}
      loading={busy && Boolean(batch)} onClick={() => void commit()}>{batch?.updateExisting ? 'Update candidates' : 'Import candidates'}</Button></Space>}>
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <RecruitmentQWorkbookErrors error={error} issues={issues} />
      {!includeExisting && !batch?.updateExisting && <RecruitmentQCandidateHiring clientId={clientId} value={hiring} onChange={setHiring} disabled={busy} />}
      <Select mode="multiple" aria-label="Jobs in the candidate workbook" placeholder="Choose jobs (optional)" style={{ width: '100%' }} loading={loading}
        value={selected} disabled={busy} optionFilterProp="jobLabel" optionLabelProp="jobLabel"
        onChange={ids => { setSelected(ids); setBatch(undefined); setIssues([]); setError(''); setProgress(''); setWorkbook(undefined) }}
        options={jobs.map(job => {
          const jobLabel = [job.title, job.code, job.location].filter(Boolean).join(' · ')
          return { value: job.id, jobLabel, label: <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <span title={jobLabel} style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{jobLabel}</span>
            <Tag color={job.candidateCount > 0 ? 'green' : 'default'} style={{ marginInlineEnd: 0, flexShrink: 0 }}>
              {job.candidateCount ? `${job.candidateCount} saved candidate${job.candidateCount === 1 ? '' : 's'}` : 'No saved candidates'}
            </Tag>
          </div> }
        })} />
      <Space wrap>
        <Button icon={<DownloadOutlined />} disabled={busy || loading} onClick={() => void download()}>
          Download candidate template{selected.length ? ` (${selected.length})` : ''}
        </Button>
        <Checkbox checked={includeExisting} disabled={busy} onChange={event => {
          setIncludeExisting(event.target.checked); setBatch(undefined); setIssues([]); setError(''); setProgress(''); setWorkbook(undefined)
        }}>Include existing data</Checkbox>
        <Upload accept=".xlsx" showUploadList={false} disabled={busy || loading} beforeUpload={file => { void preview(file); return false }}>
          <Button icon={<UploadOutlined />} disabled={busy || loading}>Upload completed Excel</Button>
        </Upload>
      </Space>
      {includeExisting || batch?.updateExisting ? <Alert type="info" showIcon
        message={selected.length ? 'Only applications for the selected jobs are included.' : 'All accessible applications for this client are included, including manually added candidates.'}
        description="Keep the Application Code and Job Code. You can upload only the rows you edit. For draft letter fields, use Offers → Offer Excel." />
        : <span>{selected.length ? 'Choose the Job Code in Excel to see its statuses.'
          : 'The template uses the client’s Bulk Job when you leave jobs unselected.'}</span>}
      <label>Resume files (optional) <input type="file" multiple accept=".pdf,.doc,.docx,.odt,.rtf,.txt" disabled={busy}
        onChange={event => {
          const files = Array.from(event.target.files ?? [])
          setResumes(files)
          if (workbook) void preview(workbook, files)
        }} /></label>
      {workbook && <span>{workbook.name}</span>}
      {progress && <Alert type={busy ? 'info' : issues.length || error ? 'warning' : 'success'} showIcon message={progress} />}
    </Space>
  </RecruitmentQEditorDrawer>
}
