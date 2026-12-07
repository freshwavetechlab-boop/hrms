import { useEffect, useRef, useState, type Key } from 'react'
import { Alert, Button, Checkbox, Input, Modal, Space, Table, Tag } from 'antd'
import { essFetch } from '../services/essApi'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'
import { PeopleHubRequestStatus } from '../peoplehub/PeopleHubRequest'
import { PeopleHubBubble } from '../peoplehub/PeopleHubBubble'
import { usePeopleHubRewards } from '../peoplehub/PeopleHubRewards'
import './AttendanceApprovalPanel.css'

type Row = { employeeId: number; employeeCode: string; employeeName: string; workLocation: string; designation: string; piName: string; status: string; detail: string; projectReference: string; taskId?: number; canSubmit: boolean; canApprove: boolean; requiresRollVerification: boolean; presentDays: number | null; payableDays: number | null }
type Context = { enabled: boolean; month: string; message: string; rows: Row[] }
async function read<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error || 'Attendance approval is unavailable. Payroll remains subject to its approval policy.')
  return body as T
}
export default function AttendanceApprovalPanel({ clientId, month, dirty = false }: { clientId: number; month: string; dirty?: boolean }) {
  const { enabled, t } = usePeopleHub()
  const reward = usePeopleHubRewards()
  const [context, setContext] = useState<Context | null>(null), [selected, setSelected] = useState<Key[]>([]), [project, setProject] = useState('')
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [review, setReview] = useState<Row | null>(null), [verified, setVerified] = useState(false), [remarks, setRemarks] = useState('')
  const scope = `${clientId}:${month}`
  const activeScope = useRef(scope); activeScope.current = scope
  const fetchContext = async () => { const r = await essFetch(`/api/ess/mss/attendance/approval?month=${encodeURIComponent(month)}`); return r.status === 404 ? null : read<Context>(r) }
  const load = async () => { const captured = scope; const data = await fetchContext(); if (activeScope.current === captured) { setContext(data); setSelected([]); setError('') } }
  useEffect(() => {
    let active = true
    setContext(null); setSelected([]); setReview(null); setProject(''); setError('')
    if (clientId && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) void fetchContext().then(data => { if (active) setContext(data) }).catch(e => { if (active) setError(String(e.message || e)) })
    return () => { active = false }
  }, [clientId, month, dirty]) // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (source: HTMLElement) => {
    setBusy(true); setError('')
    try {
      await read(await essFetch('/api/ess/mss/attendance/approval/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, month, employeeIds: selected, projectReference: project.trim() }) }))
      reward('submission', source)
      await load()
    }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const decide = async (action: 'Approved' | 'Rejected' | 'Sent Back', source?: HTMLElement) => {
    if (!review?.taskId) return
    setBusy(true); setError('')
    try {
      await read(await essFetch(`/api/workflows/tasks/${review.taskId}/${encodeURIComponent(action)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ comment: remarks.trim(), projectRollVerified: verified }) }))
      if (action === 'Approved') reward('approval', source)
      setReview(null)
      await load()
    }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  if (!context?.enabled || context.month !== month) return error ? <Alert type="error" message={error} /> : null
  const approved = context.rows.filter(row => row.status === 'Approved').length
  const notSupplied = t('Not supplied', 'दर्ज नहीं है')
  const reviewTitle = review?.requiresRollVerification
    ? t('Project Cell · final attendance review', 'प्रोजेक्ट सेल · उपस्थिति की अंतिम समीक्षा')
    : t('PI · attendance review', 'PI · उपस्थिति की समीक्षा')
  const closeReview = () => { if (!busy) setReview(null) }
  const reviewActions = review && <>
    <Button type="primary" loading={busy} disabled={dirty || review.requiresRollVerification && !verified} onClick={event => void decide('Approved', event.currentTarget)}>{review.requiresRollVerification ? t('Approve final attendance', 'उपस्थिति को अंतिम स्वीकृति दें') : t('Approve & send to Project Cell', 'स्वीकृत करें और प्रोजेक्ट सेल को भेजें')}</Button>
    <Button disabled={busy} onClick={() => void decide('Sent Back')}>{t('Send back', 'वापस भेजें')}</Button>
    <Button danger disabled={busy} onClick={() => void decide('Rejected')}>{t('Reject', 'अस्वीकृत करें')}</Button>
  </>
  const verification = review?.requiresRollVerification && <Checkbox checked={verified} onChange={e => setVerified(e.target.checked)}>{t("I verified the employee's project/role and valid employment/contract period for this attendance.", 'मैंने इस उपस्थिति के लिए कर्मचारी की परियोजना/भूमिका और वैध नौकरी/अनुबंध अवधि की पुष्टि की है।')}</Checkbox>
  const remarksInput = <Input.TextArea aria-label={t('Attendance approval remarks', 'उपस्थिति स्वीकृति की टिप्पणी')} rows={3} value={remarks} placeholder={t('Review remarks', 'समीक्षा की टिप्पणी')} onChange={e => setRemarks(e.target.value)} style={enabled ? undefined : { marginBlock: 14 }} />
  return <section className="attendance-two-stage" aria-label={t('Two-stage attendance approval', 'दो चरणों में उपस्थिति की स्वीकृति')}>
    <div className="attendance-two-stage-heading"><div><h3>{t('Attendance approval', 'उपस्थिति की स्वीकृति')}</h3><p>{t('PI → Project Cell → Final for payroll', 'PI → प्रोजेक्ट सेल → पेरोल के लिए अंतिम')}</p></div><Button disabled={busy} onClick={() => void load().catch(e => setError(String(e.message || e)))}>{t('Refresh approvals', 'स्वीकृतियाँ रीफ़्रेश करें')}</Button></div>
    <Alert type="info" showIcon message={context.message} description={dirty ? t('Save attendance edits before submitting or approving. Unsaved edits are not part of an approval.', 'भेजने या स्वीकृत करने से पहले उपस्थिति के बदलाव सेव करें। बिना सेव किए बदलाव स्वीकृति में शामिल नहीं होंगे।') : t(`${approved} of ${context.rows.length} employees finally approved for ${month}.`, `${month} के लिए ${context.rows.length} में से ${approved} कर्मचारियों की उपस्थिति स्वीकृत है।`)} />
    {error && <Alert type="error" showIcon message={error} />}
    <div className="attendance-two-stage-submit"><Input aria-label={t('Attendance project or work-order reference', 'परियोजना या कार्य आदेश का संदर्भ')} maxLength={180} placeholder={t('Actual project / work-order reference', 'परियोजना / कार्य आदेश का संदर्भ')} value={project} onChange={e => setProject(e.target.value)} /><Button type="primary" loading={busy} disabled={dirty || !selected.length || !project.trim()} onClick={event => void submit(event.currentTarget)}>{t('Submit selected for PI approval', 'चुने हुए रिकॉर्ड PI को भेजें')} ({selected.length})</Button></div>
    <Table<Row> size="small" rowKey="employeeId" dataSource={context.rows} scroll={{ x: 800 }} pagination={{ pageSize: 10, showSizeChanger: false }} rowSelection={{ selectedRowKeys: selected, onChange: keys => setSelected(keys.slice(0, 250)), getCheckboxProps: row => ({ disabled: dirty || !row.canSubmit || busy }) }} columns={[
      { title: t('Employee', 'कर्मचारी'), key: 'employee', width: 230, render: (_, row) => <div><strong>{row.employeeCode} · {row.employeeName}</strong><div>{row.workLocation} · {row.designation}</div></div> },
      { title: 'PI', dataIndex: 'piName', width: 170 },
      { title: t('Present / payable', 'उपस्थित / देय'), key: 'days', width: 130, render: (_, row) => `${row.presentDays ?? notSupplied} / ${row.payableDays ?? notSupplied}` },
      { title: t('Approval', 'स्वीकृति'), key: 'status', width: 200, render: (_, row) => <div>{enabled ? <PeopleHubRequestStatus className="task-status" status={row.status} /> : <Tag color={row.status === 'Approved' ? 'green' : row.status.startsWith('Pending') ? 'gold' : 'default'}>{row.status}</Tag>}{row.detail && <small>{row.detail}</small>}</div> },
      { title: t('Action', 'कार्रवाई'), key: 'action', width: 150, render: (_, row) => row.canApprove ? <Button disabled={dirty || busy} onClick={() => { setReview(row); setVerified(false); setRemarks(''); setError('') }}>{row.requiresRollVerification ? t('Project Cell review', 'प्रोजेक्ट सेल की समीक्षा') : t('PI review', 'PI की समीक्षा')}</Button> : '—' },
    ]} />
    {enabled ? <PeopleHubBubble open={!!review} onClose={closeReview} title={reviewTitle} subtitle={review ? `${review.employeeCode} · ${review.employeeName}` : undefined} icon="🔎" footer={reviewActions}>
      {review && <div className="ph-bubble-approval-review">
        <section className="ph-bubble-field" data-tone="blue">
          <strong className="ph-bubble-field-name"><span className="ph-bubble-field-icon" aria-hidden="true">📅</span>{t('Attendance summary', 'उपस्थिति का सारांश')}</strong>
          <span>{month} · {review.workLocation}</span>
          <span>{t('Project / work order', 'परियोजना / कार्य आदेश')}: {review.projectReference}</span>
          <span>{t('Present days', 'उपस्थित दिन')}: {review.presentDays ?? notSupplied} · {t('Payable days', 'देय दिन')}: {review.payableDays ?? notSupplied}</span>
        </section>
        {verification && <div className="ph-bubble-field" data-tone="mint">{verification}</div>}
        <div className="ph-bubble-field" data-tone="coral">
          <strong className="ph-bubble-field-name"><span className="ph-bubble-field-icon" aria-hidden="true">✍️</span>{t('Review remarks', 'समीक्षा की टिप्पणी')}</strong>
          {remarksInput}
        </div>
        {error && <Alert type="error" message={error} />}
      </div>}
    </PeopleHubBubble> : <Modal open={!!review} title={reviewTitle} onCancel={closeReview} footer={null}>
      {review && <><p><strong>{review.employeeCode} · {review.employeeName}</strong><br />{month} · {review.workLocation}<br />{t('Project / work order', 'परियोजना / कार्य आदेश')}: {review.projectReference}</p><p>{t('Present days', 'उपस्थित दिन')}: {review.presentDays ?? notSupplied} · {t('Payable days', 'देय दिन')}: {review.payableDays ?? notSupplied}</p>
        {verification}{remarksInput}{error && <Alert type="error" message={error} />}
        <Space wrap>{reviewActions}</Space></>}
    </Modal>}
  </section>
}
