import { useEffect, useMemo, useState } from 'react'
import { Alert, Button, Checkbox, DatePicker, Input, InputNumber, Select, Space, Table, Tag } from 'antd'
import { EyeOutlined, SendOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useRecruitmentApplicationsPage } from '../../hooks/useRecruitmentApplicationsPage'
import { useOfferDocumentRequests } from '../../hooks/useOfferDocumentRequests'
import { getJsonResult, postJson } from '../../services/apiClient'
import { getApplicationsPage, getOfferReleaseIntent, saveQuickOffer } from '../../services/recruitmentTalentService'
import type { RecruitmentApplicationListRow, RecruitmentOffer, Setup } from '../../types/payroll'
import { calculateSalaryDetails } from '../../utils/salary'
import { scopeSalaryTemplates } from '../../utils/salaryTemplateContext'
import OfferDocumentRequestFields from '../OfferDocumentRequestFields'
import { NativeOfferPreview } from '../OfferLetterPreview'
import RecruitmentMailConversation from '../RecruitmentMailConversation'
import RecruitmentQEditorDrawer from './RecruitmentQEditorDrawer'
import RecruitmentQOfferDeliveryPreview, { type OfferDeliveryPreviewSettings } from './RecruitmentQOfferDeliveryPreview'
import { draftNeedsOfferTemplate, type OfferTemplateMapping } from './RecruitmentQOfferTemplate'

const options = { toast: false as const, loader: false, timeoutMs: 120_000 }
type Terms = { ctc?: number; joining?: string }
type DeliveryResult = { applicationId: number; name: string; email?: string; state: string; offer?: RecruitmentOffer; offerId?: number }
const dateFormat = 'DD-MM-YYYY'

export default function RecruitmentQBulkOffers({ clientId, offers, canManage, canIssue, templateMapping, onClose, onChanged, onBusy }: {
  clientId: number; offers: readonly RecruitmentOffer[]; canManage: boolean; canIssue: boolean
  templateMapping?: OfferTemplateMapping
  onClose: () => void; onChanged: () => void; onBusy: (busy: boolean) => void
}) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<Record<number, RecruitmentApplicationListRow>>({})
  const [terms, setTerms] = useState<Record<number, Terms>>({})
  const [common, setCommon] = useState<Terms>({})
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [results, setResults] = useState<DeliveryResult[]>([])
  const [mailbox, setMailbox] = useState<DeliveryResult>()
  const [deliveryPreview, setDeliveryPreview] = useState<OfferDeliveryPreviewSettings>()
  const [error, setError] = useState('')
  const [includeSalary, setIncludeSalary] = useState(false)
  const [salaryEdited, setSalaryEdited] = useState(false)
  const [salaryTemplateId, setSalaryTemplateId] = useState<string>()
  const [salarySetup, setSalarySetup] = useState<Pick<Setup, 'salaryStructures' | 'salaryComponents'>>()
  const [salaryLoading, setSalaryLoading] = useState(false)
  const documents = useOfferDocumentRequests(clientId, canIssue)
  const query = useMemo(() => ({ clientId, quickFilter: 'offer-ready', search: search.trim() || undefined, page, pageSize: 25, includeFacets: false }), [clientId, page, search])
  const applications = useRecruitmentApplicationsPage(query)
  const active = useMemo(() => new Map(offers.filter(offer => !['Rejected', 'Withdrawn', 'Expired'].includes(offer.status))
    .map(offer => [offer.applicationId, offer])), [offers])
  const rows = applications.data?.rows || []
  const chosen = Object.values(selected)
  const salaryTemplates = scopeSalaryTemplates(salarySetup?.salaryStructures ?? [], clientId).filter(template => template.active && template.lines.length)

  useEffect(() => {
    if (!includeSalary || salarySetup) return
    const controller = new AbortController()
    setSalaryLoading(true)
    void getJsonResult<Pick<Setup, 'salaryStructures' | 'salaryComponents'> | null>('/api/setup?effectiveSalary=true', null, { ...options, signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return
        if (result.ok && result.data) setSalarySetup(result.data)
        else setError(result.error || 'Could not load salary templates.')
      }).finally(() => { if (!controller.signal.aborted) setSalaryLoading(false) })
    return () => controller.abort()
  }, [includeSalary, salarySetup])

  function effective(row: RecruitmentApplicationListRow) {
    const offer = active.get(row.id)
    return {
      ctc: terms[row.id]?.ctc ?? offer?.offeredCtc ?? common.ctc,
      joining: terms[row.id]?.joining ?? offer?.proposedJoiningDate?.slice(0, 10) ?? common.joining,
    }
  }
  function openDeliveryPreview() {
    const row = chosen[0]
    if (!row) return
    const values = effective(row)
    setDeliveryPreview({ applicationId: row.id, offerId: active.get(row.id)?.id, annualCtc: values.ctc,
      joiningDate: values.joining, documentRequests: documents.documentRequests })
  }
  function available(row: RecruitmentApplicationListRow) {
    const offer = active.get(row.id)
    return !offer ? canManage : offer.status === 'Draft' ? canManage || canIssue : canIssue && (offer.status === 'Approved'
      || offer.status === 'Pending Candidate' && ['','Not sent','Ready to send','Send failed','Failed'].includes(offer.offerMailState || ''))
  }
  async function selectAllMatching() {
    if (busy || !applications.data?.total) return
    const matched: Record<number, RecruitmentApplicationListRow> = {}
    const pageSize = 100
    const pageCount = Math.ceil(applications.data.total / pageSize)
    setBusy(true)
    onBusy(true)
    setError('')
    try {
      for (let nextPage = 1; nextPage <= pageCount; nextPage++) {
        const result = await getApplicationsPage({ ...query, page: nextPage, pageSize }, options)
        if (!result.ok || !result.data) throw new Error(result.error || 'Could not select all matching candidates.')
        if (result.data.page !== nextPage) break
        for (const row of result.data.rows) if (row.clientId === clientId && available(row)) matched[row.id] = row
      }
      setSelected(current => ({ ...current, ...matched }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not select all matching candidates.')
    } finally {
      setBusy(false)
      onBusy(false)
    }
  }
  async function releaseAndEmail() {
    if (!chosen.length || busy) return
    const next: DeliveryResult[] = []
    setError('')
    const template = salaryTemplates.find(item => String(item.id) === salaryTemplateId)
    if (includeSalary && (!template || !salarySetup)) { setError('Select an active salary template.'); return }
    if (chosen.some(row => { const values = effective(row); return !values.ctc || !values.joining })) {
      setError('Enter Approved Annual CTC and Joining Date for each selected candidate. Common values fill candidates without saved terms.')
      return
    }
    setBusy(true)
    setResults([])
    onBusy(true)
    try {
      for (const row of chosen) {
        let offer = active.get(row.id)
        const entry: DeliveryResult = { applicationId: row.id, name: row.candidateName, email: row.candidateEmail, state: '' }
        setProgress(`Processing ${next.length + 1} of ${chosen.length}`)
        try {
          if (offer && ['Send failed', 'Failed'].includes(offer.offerMailState || '')) {
            const retry = await postJson(`/api/recruitment/quick/offers/${offer.id}/retry-email?clientId=${clientId}`, {}, null as { status: string } | null, options)
            if (!retry.ok) throw new Error(retry.error || 'Could not retry the failed email.')
            next.push({ ...entry, state: 'Queued', offer, offerId: offer.id })
            if (next.length % 5 === 0) setResults([...next])
            continue
          }
          const values = effective(row)
          if (salaryEdited && offer && offer.status !== 'Draft') throw new Error('Salary breakdown can be changed while the offer is a draft.')
          const salaryRows = template && salarySetup ? calculateSalaryDetails(values.ctc!, salarySetup.salaryComponents, template) : []
          const calculationError = salaryRows.find(line => line.error)?.error
          if (calculationError) throw new Error(calculationError)
          if (template && !salaryRows.length) throw new Error('The selected salary template has no usable components.')
          const salaryAmounts = template ? Object.fromEntries(salaryRows.map(line => [String(line.component.id), Number(line.monthly.toFixed(2))])) : undefined
          if (!offer || offer.status === 'Draft' && (salaryEdited || offer.offeredCtc !== values.ctc
            || offer.proposedJoiningDate?.slice(0, 10) !== values.joining || draftNeedsOfferTemplate(offer, templateMapping))) {
            const saved = await saveQuickOffer({
              id: offer?.id ?? 0, applicationId: row.id, offeredCtc: values.ctc, proposedJoiningDate: values.joining,
              expectedOfferTemplateId: templateMapping?.templateId,
              currency: offer?.currency ?? 'INR', remarks: offer?.remarks, expiryDate: offer?.expiryDate,
              offerLetterAttachmentPublicId: salaryEdited ? undefined : offer?.offerLetterAttachmentPublicId,
              quickSalaryTemplateId: template ? Number(template.id) : salaryEdited ? 0 : undefined, quickSalaryAmounts: salaryAmounts,
            }, options)
            if (!saved.ok || !saved.data) throw new Error(saved.error || 'Offer draft could not be saved.')
            offer = saved.data
          }
          if (templateMapping && offer.offerTemplateId !== templateMapping.templateId)
            throw new Error('This offer uses a different template. Check the draft before sending.')
          const intent = await getOfferReleaseIntent(offer.id)
          if (!intent.ok || !intent.data) throw new Error(intent.error || 'Could not check the offer approval policy.')
          if (!intent.data.requiresApproval && !/^[^\s@<>;,]+@[^\s@<>;,]+\.[^\s@<>;,]+$/.test(intent.data.candidateEmail.trim()))
            throw new Error('Valid candidate email required.')
          if (!offer.offerLetterAttachmentPublicId) {
            const generated = await postJson(`/api/recruitment/offers/${offer.id}/generate-letter?renderOnDemand=true`, {}, null as RecruitmentOffer | null, options)
            if (!generated.ok || !generated.data?.offerLetterAttachmentPublicId)
              throw new Error(generated.error || 'Could not generate the offer letter.')
            offer = generated.data
          }
          const released = await postJson(`/api/recruitment/offers/${offer.id}/status`, {
            status: 'Pending Candidate', remarks: offer.remarks, documentRequests: documents.documentRequests,
            deliveryMode: 'Email', expectedApprovalRequired: intent.data.requiresApproval, includeDeliveryDetails: true,
            compose: { cc: [], bcc: [] },
          }, null as RecruitmentOffer | null, options)
          if (!released.ok || !released.data) throw new Error(released.error || 'Could not confirm offer release.')
          offer = released.data
          entry.state = offer.status === 'Pending Approval' ? 'Pending approval' : offer.offerMailState || 'Released · Check email status'
          entry.offer = offer
          entry.offerId = offer.status === 'Pending Candidate' ? offer.id : undefined
        } catch (cause) {
          entry.state = cause instanceof Error ? cause.message : 'Could not process this offer.'
        }
        next.push(entry)
        if (next.length % 5 === 0) setResults([...next])
      }
    } finally {
      setResults(next)
      setBusy(false)
      setProgress('')
      onBusy(false)
      onChanged()
      applications.reload()
    }
  }

  return <RecruitmentQEditorDrawer open width="min(950px, 100vw)" title="Bulk create offer" description="Select Offer-stage candidates and review their terms."
    closable={!busy} keyboard={!busy} maskClosable={false} onClose={onClose}
    footer={canIssue ? <Button type="primary" icon={<SendOutlined />} loading={busy} disabled={!chosen.length || !documents.ready} onClick={() => void releaseAndEmail()}>Release + Email</Button> : null}>
    <Space direction="vertical" style={{ width: '100%' }}>
      <Input aria-label="Search offer candidates" value={search} allowClear placeholder="Search candidate or job"
        onChange={event => { setSearch(event.target.value); setPage(1) }} disabled={busy} />
      <Space wrap>
        <InputNumber min={1} aria-label="Default approved annual CTC" placeholder="Default annual CTC (INR)" value={common.ctc}
          onChange={ctc => setCommon(current => ({ ...current, ctc: ctc ?? undefined }))} disabled={busy} />
        <DatePicker aria-label="Default joining date" placeholder="Default joining date" format={dateFormat}
          value={common.joining ? dayjs(common.joining) : null} onChange={date => setCommon(current => ({ ...current, joining: date?.format('YYYY-MM-DD') }))} disabled={busy} />
      </Space>
      {canManage && <Space wrap>
        <Checkbox checked={includeSalary} disabled={busy} onChange={event => { setIncludeSalary(event.target.checked); setSalaryEdited(true); setError('') }}>
          Include salary breakdown
        </Checkbox>
        {includeSalary && <Select aria-label="Salary template" placeholder="Choose salary template" value={salaryTemplateId} loading={salaryLoading}
          style={{ minWidth: 205 }} disabled={busy} onChange={setSalaryTemplateId}
          options={salaryTemplates.map(template => ({ label: template.name, value: String(template.id) }))} />}
      </Space>}
      {error && <Alert type="error" showIcon message={error} />}
      {applications.error && <Alert type="error" showIcon message={applications.error} />}
      <Table size="small" rowKey="id" loading={applications.loading} dataSource={rows} scroll={{ x: 700 }}
        pagination={{ current: applications.data?.page || page, pageSize: 25, total: applications.data?.total || 0, onChange: setPage, showSizeChanger: false }}
        rowSelection={{ selectedRowKeys: chosen.map(row => row.id), preserveSelectedRowKeys: true,
          getCheckboxProps: row => ({ disabled: busy || !available(row) }),
          onSelect: (row, checked) => setSelected(current => {
            const next = { ...current }
            if (checked) next[row.id] = row
            else delete next[row.id]
            return next
          }),
          onSelectAll: (checked, _rows, changed) => setSelected(current => {
            const next = { ...current }
            for (const row of changed) {
              if (checked) next[row.id] = row
              else delete next[row.id]
            }
            return next
          }) }}
        columns={[
          { title: 'Candidate', render: (_, row) => <><strong>{row.candidateName}</strong><div>{row.positionTitle}</div></> },
          { title: 'Template', render: (_, row) => {
            const offer = active.get(row.id)
            return (!offer || draftNeedsOfferTemplate(offer, templateMapping)) && templateMapping
              ? templateMapping.templateName : offer?.offerTemplateName || 'Pipeline template'
          } },
          { title: 'Approved annual CTC', render: (_, row) => <InputNumber min={1} value={effective(row).ctc}
            disabled={busy || !canManage || Boolean(active.get(row.id) && active.get(row.id)?.status !== 'Draft')}
            aria-label={`Approved annual CTC for ${row.candidateName}`}
            onChange={ctc => setTerms(current => ({ ...current, [row.id]: { ...current[row.id], ctc: ctc ?? undefined } }))} /> },
          { title: 'Joining date', render: (_, row) => <DatePicker format={dateFormat} value={effective(row).joining ? dayjs(effective(row).joining) : null}
            disabled={busy || !canManage || Boolean(active.get(row.id) && active.get(row.id)?.status !== 'Draft')}
            aria-label={`Joining date for ${row.candidateName}`}
            onChange={date => setTerms(current => ({ ...current, [row.id]: { ...current[row.id], joining: date?.format('YYYY-MM-DD') } }))} /> },
          { title: 'Status', render: (_, row) => <Tag>{active.get(row.id)?.offerMailState || active.get(row.id)?.status || 'Ready for offer'}</Tag> },
        ]} />
      <Space wrap>
        <Button size="small" disabled={busy || applications.loading || !applications.data?.total} onClick={() => void selectAllMatching()}>Select all matching</Button>
        {chosen.length > 0 && <><span>{chosen.length} selected</span><Button size="small" disabled={busy} onClick={() => setSelected({})}>Clear selection</Button></>}
      </Space>
      {canIssue && <OfferDocumentRequestFields fields={documents.fields} value={documents.documentRequests} onChange={documents.setDocumentRequests}
        loading={documents.loading} error={documents.error} onRetry={documents.refresh} onAdd={documents.add} disabled={busy}
        action={<Button size="small" icon={<EyeOutlined />} disabled={busy || !chosen.length || !documents.ready}
          onClick={openDeliveryPreview}>Preview email &amp; form</Button>} />}
      {progress && <Alert type="info" showIcon message={progress} />}
      {results.length > 0 && <Table size="small" rowKey="applicationId" dataSource={results} pagination={{ pageSize: 10, hideOnSinglePage: true }}
        columns={[{ title: 'Candidate', dataIndex: 'name' }, { title: 'Recipient', dataIndex: 'email' }, { title: 'Result', dataIndex: 'state' },
          { title: 'Actions', render: (_, entry) => <Space wrap>
            {entry.offer && <NativeOfferPreview row={entry.offer} />}
            {entry.offerId && <Button size="small" onClick={() => setMailbox(entry)}>Open mailbox</Button>}
          </Space> }]} />}
    </Space>
    {mailbox?.offerId && <RecruitmentMailConversation clientId={clientId} sourceId={mailbox.offerId} sourceType="Offer"
      candidateName={mailbox.name} presentation="quick" onClose={() => setMailbox(undefined)} />}
    {deliveryPreview && <RecruitmentQOfferDeliveryPreview clientId={clientId} settings={deliveryPreview} onClose={() => setDeliveryPreview(undefined)} />}
  </RecruitmentQEditorDrawer>
}
