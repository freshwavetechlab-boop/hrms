import { useRef, useState } from 'react'
import { DownloadOutlined, FileExcelOutlined, UploadOutlined } from '@ant-design/icons'
import { Alert, Button, Space, Typography } from 'antd'
import { getJsonResult } from '../../services/apiClient'
import type { OfferDocumentFields } from '../../services/offerDocumentFields'
import { saveQuickOffer } from '../../services/recruitmentTalentService'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import { downloadQWorkbook, readQWorkbook } from './recruitmentQBulkWorkbook'
import { draftColumns, draftSheet, draftSheetName, reviewDraftRows, type DraftChange } from './offerDraftWorkbook'

type Props = { clientId: number; onChanged: () => void; onBusy: (value: boolean) => void }

export default function RecruitmentQOfferWorkbook({ clientId, onChanged, onBusy }: Props) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [review, setReview] = useState<DraftChange[]>([])
  const file = useRef<HTMLInputElement>(null)
  const lock = useRef(false)
  const changed = review.filter(row => row.request && !row.saved)
  const invalid = review.filter(row => row.errors.length)
  const relevant = review.filter(row => row.errors.length || row.changes.length)

  async function load() {
    const params = new URLSearchParams({ clientId: String(clientId) })
    const result = await getJsonResult<OfferDocumentFields[]>('/api/recruitment/quick/offers/document-workbook?' + params, [],
      { loader: false, toast: false, cache: 'no-store' })
    if (!result.ok) throw new Error(result.error || 'Could not load draft details.')
    if (!result.data.length) throw new Error('No editable pipeline drafts for this client. Create a draft first.')
    if (result.data.some(row => row.clientId !== clientId || row.offerId <= 0)) throw new Error('Refresh Offers and check the selected client.')
    return result.data
  }

  async function run(action: string, work: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(action); onBusy(true); setError(''); setNotice('')
    try { await work() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not process this workbook. Please try again.') }
    finally { setBusy(''); onBusy(false); lock.current = false }
  }

  const download = () => run('download', async () => {
    const drafts = await load()
    downloadQWorkbook('Offer-drafts-' + clientId + '.xlsx', draftSheet(drafts), [], true)
    const unavailable = drafts.filter(row => row.unavailableReason).length
    setNotice('Downloaded ' + drafts.length + ' draft(s) with existing data.' +
      (unavailable ? ' ' + unavailable + ' marked “Template unavailable” are read-only until a valid template is selected.' : ''))
  })

  const upload = (selected: File) => run('review', async () => {
    setReview([])
    const drafts = await load()
    const columns = draftColumns(drafts)
    const { issues, batch, sheets } = await readQWorkbook(selected, draftSheetName, columns)
    if (issues.length) throw new Error(issues[0].column + ' · ' + issues[0].message)
    const headers = sheets.find(s => s.name.toLowerCase() === draftSheetName.toLowerCase())?.rows.find(r => r.rowNumber === 1)?.values
    if (!batch.updateExisting || headers?.filter(v => v.trim()).length !== columns.length)
      throw new Error('Keep the downloaded columns and reference sheet. Download again if the template changed.')
    const rows = reviewDraftRows(batch.rows, drafts)
    setReview(rows)
    if (rows.every(r => !r.errors.length && !r.changes.length)) setNotice('No changes found. The saved drafts already match this file.')
  })

  const save = () => run('save', async () => {
    if (invalid.length) return
    let count = 0
    const next = [...review]
    for (const row of changed) {
      if (!row.request?.id) continue
      const index = next.indexOf(row)
      try {
        const response = await saveQuickOffer(row.request, { loader: false, toast: false })
        if (!response.ok || response.data?.id !== row.request.id) throw new Error(response.error || 'Refresh and check this draft before retrying.')
        next[index] = { ...row, saved: true, missing: response.data.documentIssues ?? row.missing }
        count++
      } catch (cause) {
        next[index] = { ...row, errors: [cause instanceof Error ? cause.message : 'Check the saved draft before retrying.'] }
      }
      setReview([...next])
    }
    if (count) onChanged()
    setNotice(count + ' of ' + changed.length + ' draft(s) updated. No offers sent.')
  })

  return <>
    <Button icon={<FileExcelOutlined />} onClick={() => { setError(''); setNotice(''); setReview([]); setOpen(true) }}>Offer Excel</Button>
    <RecruitmentQEditorDrawer open={open} eyebrow="Offers · Excel" title="Update draft offers"
      description="Edit saved pipeline offers, including manually added candidates."
      onClose={() => { if (!lock.current) setOpen(false) }} closable={!busy} maskClosable={!busy} keyboard={!busy}
      footer={<Space wrap>
        <Button disabled={!!busy} onClick={() => setOpen(false)}>Close</Button>
        <Button type="primary" loading={busy === 'save'} disabled={!!busy || !changed.length || !!invalid.length} onClick={save}>
          Update {changed.length || ''} {changed.length === 1 ? 'draft' : 'drafts'}
        </Button>
      </Space>}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <div>
          <Typography.Title level={5}>1. Download with existing data</Typography.Title>
          <p>Edit the annual CTC, dates, remarks and letter details. Columns marked * are needed for the PDF.
            Use YYYY-MM-DD for dates and include % for rates, for example 20%.</p>
          <Button icon={<DownloadOutlined />} loading={busy === 'download'} disabled={!!busy} onClick={download}>Download Excel</Button>
        </div>
        <div>
          <Typography.Title level={5}>2. Review your changes</Typography.Title>
          <p>Keep the offer number, candidate, job, template and currency unchanged. You can upload just the edited rows.
            Clearing a filled cell removes its value. Changes may regenerate the draft PDF.</p>
          <input hidden type="file" accept=".xlsx" ref={file} aria-label="Offer workbook" onChange={event => {
            const selected = event.target.files?.[0]
            event.target.value = ''
            if (selected) void upload(selected)
          }} />
          <Button icon={<UploadOutlined />} disabled={!!busy} loading={busy === 'review'} onClick={() => file.current?.click()}>Upload for review</Button>
        </div>
        {error && <Alert type="error" showIcon message={error} />}
        {notice && <Alert type="info" showIcon message={notice} />}
        {!!invalid.length && <Alert type="error" showIcon message="Correct the flagged rows and upload again. Download a fresh copy if any drafts were saved." />}
        {relevant.map(row => <Alert key={row.rowNumber} showIcon type={row.errors.length ? 'error' : row.missing.length ? 'warning' : row.saved ? 'success' : 'info'}
          message={'Row ' + row.rowNumber + ' · ' + row.name + (row.saved ? ' · Saved' : '')}
          description={<div style={{ overflowWrap: 'anywhere' }}>{row.errors.length ? row.errors.join(' · ') : row.changes.join(', ')}
            {!!row.missing.length && <div>Needed for PDF · {row.missing.join(', ')}</div>}</div>} />)}
      </Space>
    </RecruitmentQEditorDrawer>
  </>
}
