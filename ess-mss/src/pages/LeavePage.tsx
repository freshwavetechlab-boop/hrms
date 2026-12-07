import { useEffect, useId, useState } from 'react'
import type { FormEvent } from 'react'
import { PlusOutlined } from '@ant-design/icons'
import type { LeaveBalance, LeaveRequest, LoadState, User, WorkflowTrail } from '../types'
import { essApi } from '../services/essApi'
import { showToast, statusClass } from '../utils/ui'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'
import { PeopleHubRequestStatus, peopleHubStatusLabel } from '../peoplehub/PeopleHubRequest'
import { PeopleHubBubble } from '../peoplehub/PeopleHubBubble'
import { usePeopleHubRewards } from '../peoplehub/PeopleHubRewards'
import { ClassicPageActions } from '../components/ClassicPageActions'
import { ClassicRecordViewSwitch, RecordCollection } from '../components/ClassicRecordCollection'
import { useClassicRecordView } from '../hooks/useClassicRecordView'
import '../peoplehub/PeopleHubLeave.css'

type LeaveMode = 'list' | 'create'

export function LeavePage({ user }: { user: User }) {
  const { enabled, language, t } = usePeopleHub()
  const reward = usePeopleHubRewards()
  const recordView = useClassicRecordView(user, 'leave')
  const locale = language === 'hi' ? 'hi-IN' : 'en-IN'
  const formId = useId()
  const [rows, setRows] = useState<LeaveBalance[]>([])
  const [requests, setRequests] = useState<LeaveRequest[]>([])
  const [state, setState] = useState<LoadState>('loading')
  const [mode, setMode] = useState<LeaveMode>('list')
  const [leaveCode, setLeaveCode] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [dayType, setDayType] = useState('Full Day')
  const [reason, setReason] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [statusFilter, setStatusFilter] = useState('All')
  const [typeFilter, setTypeFilter] = useState('All')
  const [query, setQuery] = useState('')
  const [trail, setTrail] = useState<WorkflowTrail | null>(null)
  const [trailRequest, setTrailRequest] = useState<LeaveRequest | null>(null)
  const selectedLeave = rows.find(row => row.leaveCode === leaveCode)

  const load = () => Promise.all([essApi.leaveBalances(), essApi.leaveRequests()])
    .then(([balances, items]) => { setRows(balances); setRequests(items); setLeaveCode(current => current || balances[0]?.leaveCode || ''); setState('ready') })
    .catch(() => setState('error'))

  useEffect(() => { void load() }, [user.email])
  useEffect(() => {
    const openCreate = () => setMode('create')
    const openList = () => setMode('list')
    window.addEventListener('ess:leave:new', openCreate)
    window.addEventListener('ess:leave:list', openList)
    return () => {
      window.removeEventListener('ess:leave:new', openCreate)
      window.removeEventListener('ess:leave:list', openList)
    }
  }, [])
  useEffect(() => {
    if (dayType !== 'Full Day' && fromDate && toDate !== fromDate) setToDate(fromDate)
  }, [dayType, fromDate, toDate])
  useEffect(() => {
    if (dayType !== 'Full Day' && selectedLeave && !selectedLeave.allowHalfDay) setDayType('Full Day')
  }, [dayType, selectedLeave])
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('ess:page-title', { detail: { section: t('Time & leave', 'समय और छुट्टी'), title: mode === 'create' ? t('Apply leave', 'छुट्टी के लिए आवेदन') : t('Leave history', 'छुट्टी का इतिहास') } }))
  }, [mode, t])

  const resetForm = () => {
    setFromDate('')
    setToDate('')
    setDayType('Full Day')
    setReason('')
  }
  const apply = async (event: FormEvent) => {
    event.preventDefault()
    if (enabled && submitting) return
    const source = (event.nativeEvent as SubmitEvent).submitter
    if (enabled) setSubmitting(true)
    try {
      await essApi.createLeaveRequest({ leaveCode, fromDate, toDate: dayType === 'Full Day' ? toDate : fromDate, dayType, reason })
      reward('submission', source instanceof HTMLElement ? source : null)
      showToast(t('Leave request submitted for approval.', 'छुट्टी का आवेदन स्वीकृति के लिए भेज दिया गया।'), 'success')
      resetForm()
      setMode('list')
      void load()
    } catch (e) {
      showToast(e instanceof Error ? e.message : t('Unable to submit leave request.', 'छुट्टी का आवेदन भेजा नहीं जा सका।'), 'error')
    } finally {
      if (enabled) setSubmitting(false)
    }
  }

  const openTrail = async (request: LeaveRequest) => {
    setTrailRequest(request)
    setTrail(null)
    try { setTrail(await essApi.leaveTrail(request.id)) }
    catch { showToast(t('Unable to load approval trail.', 'स्वीकृति का इतिहास लोड नहीं हो सका।'), 'error') }
  }

  const statuses = ['All', ...Array.from(new Set(requests.map(item => item.status)))]
  const types = ['All', ...Array.from(new Set(requests.map(item => item.leaveType)))]
  const filtered = requests.filter(item => (statusFilter === 'All' || item.status === statusFilter) && (typeFilter === 'All' || item.leaveType === typeFilter) && (!query || `${item.leaveType} ${item.leaveCode} ${item.reason} ${item.status}`.toLowerCase().includes(query.toLowerCase())))
  const dayLabel = (value: string) => {
    if (value === 'First Half') return t('First Half', 'पहला आधा दिन')
    if (value === 'Second Half') return t('Second Half', 'दूसरा आधा दिन')
    return value && value !== 'Full Day' ? value : t('Full Day', 'पूरा दिन')
  }
  const allowance = (allowed: boolean) => allowed ? t('Half-day allowed', 'आधे दिन की अनुमति') : t('Full-day only', 'केवल पूरा दिन')
  const leaveTitle = t('Apply leave', 'छुट्टी के लिए आवेदन')
  const closeApply = () => { if (!submitting) setMode('list') }

  if (state === 'loading') return <section className="leave-workspace"><div className="empty-work"><span>{t('Loading your leave balances...', 'बची हुई छुट्टियाँ लोड हो रही हैं…')}</span></div></section>
  if (state === 'error') return <section className="leave-workspace"><div className="empty-work"><b>{t('Leave data is unavailable.', 'छुट्टी की जानकारी उपलब्ध नहीं है।')}</b><span>{t('Contact HR for assistance.', 'मदद के लिए HR से संपर्क करें।')}</span></div></section>

  if (!enabled && mode === 'create') return <section className="leave-workspace frevo-record-editor">
    <section className="leave-create-layout">
      <form className="leave-form-page" onSubmit={apply}>
        <section className="leave-form-section">
          <h4>{t('Request details', 'आवेदन की जानकारी')}</h4>
          {rows.length ? <div className="leave-form-grid">
            <label className="wide">
              <span>{t('Leave type', 'छुट्टी का प्रकार')}</span>
              <select value={leaveCode} onChange={event => setLeaveCode(event.target.value)}>
                {rows.map(item => <option value={item.leaveCode} key={item.leaveCode}>{item.leaveType} ({item.leaveCode}) / {t('Balance', 'बाकी')} {item.balance}</option>)}
              </select>
              <small>{selectedLeave?.allowHalfDay ? t('Half-day leave is allowed for this leave type.', 'इस प्रकार की छुट्टी आधे दिन के लिए भी ले सकते हैं।') : t('Only full-day leave is allowed for this leave type.', 'इस प्रकार की छुट्टी केवल पूरे दिन के लिए ले सकते हैं।')}</small>
            </label>
            <label>
              <span>{t('Duration', 'अवधि')}</span>
              <select value={dayType} onChange={event => setDayType(event.target.value)}>
                <option value="Full Day">{dayLabel('Full Day')}</option>
                {selectedLeave?.allowHalfDay && <option value="First Half">{dayLabel('First Half')}</option>}
                {selectedLeave?.allowHalfDay && <option value="Second Half">{dayLabel('Second Half')}</option>}
              </select>
            </label>
            <label><span>{t('From date', 'शुरुआत की तारीख')}</span><input required type="date" value={fromDate} onChange={event => setFromDate(event.target.value)} /></label>
            {dayType === 'Full Day' && <label><span>{t('To date', 'आखिरी तारीख')}</span><input required type="date" value={toDate} onChange={event => setToDate(event.target.value)} /></label>}
            <label className="wide"><span>{t('Reason', 'कारण')}</span><textarea required value={reason} onChange={event => setReason(event.target.value)} placeholder={t('Brief reason for leave', 'छुट्टी का कारण संक्षेप में लिखें')} /></label>
          </div> : <div className="empty-work"><b>{t('No leave type available.', 'छुट्टी का कोई प्रकार उपलब्ध नहीं है।')}</b><span>{t('Please ask HR to activate Leave Types for your client.', 'अपने क्लाइंट के लिए छुट्टी के प्रकार चालू करने के लिए HR से कहें।')}</span></div>}
        </section>
        <footer className="leave-form-actions"><button type="button" className="secondary" onClick={() => setMode('list')}>{t('Cancel', 'रद्द करें')}</button><button disabled={!rows.length}>{t('Submit for approval', 'स्वीकृति के लिए भेजें')}</button></footer>
      </form>
      <aside className="leave-balance-panel"><h4>{t('Available balances', 'बची हुई छुट्टियाँ')}</h4><div>{rows.map(row => <article key={`${row.leaveCode}-${row.balanceDate}`}><span>{row.leaveCode}</span><b>{row.leaveType}</b><strong>{row.balance}</strong><small>{allowance(row.allowHalfDay)}</small></article>)}</div></aside>
    </section>
  </section>

  return <section className={`leave-workspace${enabled ? '' : ' frevo-record-workspace frevo-leave-history'}`}>
    {enabled ? <div className="leave-head"><button type="button" onClick={() => setMode('create')}>{leaveTitle}</button></div> : <ClassicPageActions>
      <ClassicRecordViewSwitch {...recordView} />
      <button className="frevo-record-primary" type="button" onClick={() => setMode('create')}><PlusOutlined aria-hidden="true" /> {leaveTitle}</button>
    </ClassicPageActions>}
    {enabled && <PeopleHubBubble
      open={mode === 'create'} onClose={closeApply} icon="🌴" title={leaveTitle}
      className="ph-leave-bubble"
      footer={<>
        <button type="button" className="ph-leave-secondary" disabled={submitting} onClick={closeApply}>{t('Cancel', 'रद्द करें')}</button>
        <button type="submit" form={formId} className="ph-leave-submit" disabled={!rows.length || submitting}>{submitting ? t('Submitting…', 'भेज रहे हैं…') : t('Submit for approval', 'स्वीकृति के लिए भेजें')}</button>
      </>}
    >
      {rows.length ? <form className="ph-leave-bubble-form" id={formId} onSubmit={apply}>
        <label className="ph-bubble-field ph-leave-type" htmlFor={`${formId}-type`}>
          <span className="ph-leave-field-heading">
            <span className="ph-bubble-field-icon" aria-hidden="true">🌿</span>
            <span className="ph-bubble-field-name" id={`${formId}-type-caption`}>{t('Leave type', 'छुट्टी का प्रकार')}</span>
            {selectedLeave && <span className="ph-leave-balance" id={`${formId}-balance`}>{t('Balance', 'बाकी')} <strong>{selectedLeave.balance}</strong></span>}
          </span>
          <select id={`${formId}-type`} aria-labelledby={`${formId}-type-caption`} aria-describedby={selectedLeave ? `${formId}-balance` : undefined} value={leaveCode} onChange={event => setLeaveCode(event.target.value)} disabled={submitting}>
            {rows.map(item => <option value={item.leaveCode} key={item.leaveCode}>{item.leaveType}</option>)}
          </select>
        </label>
        <fieldset className="ph-bubble-field ph-leave-duration" disabled={submitting}>
          <legend className="ph-leave-field-heading">
            <span className="ph-bubble-field-icon" aria-hidden="true">⏳</span>
            <span className="ph-bubble-field-name">{t('Duration', 'अवधि')}</span>
          </legend>
          <div className="ph-leave-duration-choices">
            {(selectedLeave?.allowHalfDay ? ['Full Day', 'First Half', 'Second Half'] : ['Full Day']).map(duration => <label className="ph-leave-duration-choice" key={duration}>
              <input type="radio" name={`${formId}-duration`} value={duration} checked={duration === dayType} onChange={event => setDayType(event.target.value)} />
              <span>{dayLabel(duration)}</span>
            </label>)}
          </div>
        </fieldset>
        <div className="ph-leave-dates">
          <label className="ph-bubble-field ph-leave-date" htmlFor={`${formId}-start`}>
            <span className="ph-leave-field-heading"><span className="ph-bubble-field-icon" aria-hidden="true">📅</span><span className="ph-bubble-field-name">{dayType === 'Full Day' ? t('From date', 'शुरुआत की तारीख') : t('Date', 'तारीख')}</span></span>
            <input id={`${formId}-start`} required type="date" value={fromDate} disabled={submitting} onChange={event => setFromDate(event.target.value)} />
          </label>
          {dayType === 'Full Day' && <label className="ph-bubble-field ph-leave-date" htmlFor={`${formId}-end`}>
            <span className="ph-leave-field-heading"><span className="ph-bubble-field-icon" aria-hidden="true">🗓️</span><span className="ph-bubble-field-name">{t('To date', 'आखिरी तारीख')}</span></span>
            <input id={`${formId}-end`} required type="date" value={toDate} disabled={submitting} onChange={event => setToDate(event.target.value)} />
          </label>}
        </div>
        <label className="ph-bubble-field ph-leave-reason" htmlFor={`${formId}-reason`}>
          <span className="ph-leave-field-heading"><span className="ph-bubble-field-icon" aria-hidden="true">✍️</span><span className="ph-bubble-field-name">{t('Reason', 'कारण')}</span></span>
          <textarea id={`${formId}-reason`} required value={reason} disabled={submitting} onChange={event => setReason(event.target.value)} placeholder={t('Brief reason for leave', 'छुट्टी का कारण संक्षेप में लिखें')} />
        </label>
      </form> : <div className="empty-work"><b>{t('No leave type available.', 'छुट्टी का कोई प्रकार उपलब्ध नहीं है।')}</b><span>{t('Please ask HR to activate Leave Types for your client.', 'अपने क्लाइंट के लिए छुट्टी के प्रकार चालू करने के लिए HR से कहें।')}</span></div>}
    </PeopleHubBubble>}
    <div className="balance-grid">
      {rows.map(row => <article key={`${row.leaveCode}-${row.balanceDate}`}><span>{row.leaveCode}</span><strong>{row.balance}</strong><b>{row.leaveType}</b><small>{allowance(row.allowHalfDay)} / {t('As of', 'तारीख')} {new Date(row.balanceDate).toLocaleDateString(locale)}</small></article>)}
      {!rows.length && <div className="empty-work"><b>{t('No active leave types found.', 'छुट्टी का कोई सक्रिय प्रकार नहीं मिला।')}</b><span>{t('Configure active leave types for your client in Settings / Leave Types.', 'Settings / Leave Types में अपने क्लाइंट के लिए छुट्टी के प्रकार चालू करें।')}</span></div>}
    </div>
    <section className={`request-list${enabled ? '' : ' frevo-record-panel'}`}>
      <div className="request-list-head"><h3>{enabled ? t('Requests', 'आवेदन') : `${filtered.length} ${filtered.length === 1 ? 'request' : 'requests'}`}</h3><div>
        <input aria-label={enabled ? undefined : 'Search requests'} value={query} onChange={event => setQuery(event.target.value)} placeholder={t('Search requests', 'आवेदन खोजें')} />
        <select aria-label={t('Leave type', 'छुट्टी का प्रकार')} value={typeFilter} onChange={event => setTypeFilter(event.target.value)}>{types.map(item => <option key={item} value={item}>{item === 'All' ? t('All', 'सभी') : item}</option>)}</select>
        <select aria-label={t('Status', 'स्थिति')} value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>{statuses.map(item => <option key={item} value={item}>{item === 'All' ? t('All', 'सभी') : peopleHubStatusLabel(item, language)}</option>)}</select>
      </div></div>
      {!enabled ? <RecordCollection columns={['Leave type', 'Dates', 'Reason', 'Created', 'Status', 'Action']} view={recordView.view} label="Leave requests" empty="No matching leave requests."
        rows={filtered.map(item => ({ id: item.id, cells: [
          <><b>{item.leaveType}</b><small>{item.leaveCode} · {dayLabel(item.dayType)} · {item.days} {item.days === 1 ? 'day' : 'days'}</small></>,
          item.fromDate.slice(0, 10) === item.toDate.slice(0, 10) ? item.fromDate.slice(0, 10) : `${item.fromDate.slice(0, 10)} to ${item.toDate.slice(0, 10)}`,
          item.reason || '—',
          item.createdAt ? new Date(item.createdAt).toLocaleString(locale) : '—',
          <PeopleHubRequestStatus as="small" className={`status-pill ${statusClass(item.status)}`} status={item.status} />,
          <button className="trail-link" type="button" onClick={() => void openTrail(item)}>Details</button>,
        ] }))} /> : <>
      {filtered.map(item => <article key={item.id}>
        <div><b>{item.leaveType}</b><span>{item.leaveCode} / {dayLabel(item.dayType)} / {item.days} {t('day(s)', 'दिन')}</span></div>
        <div><b>{item.fromDate.slice(0, 10)}{item.fromDate.slice(0, 10) !== item.toDate.slice(0, 10) ? ` ${t('to', 'से')} ${item.toDate.slice(0, 10)}` : ''}</b><span>{item.reason || t('No reason added', 'कारण दर्ज नहीं है')}</span></div>
        <div><b>{item.createdAt ? new Date(item.createdAt).toLocaleString(locale) : '-'}</b><span>{t('Created', 'दर्ज किया गया')}</span></div>
        <PeopleHubRequestStatus as="small" className={`status-pill ${statusClass(item.status)}`} status={item.status} />
        <button className="trail-link" type="button" onClick={() => void openTrail(item)}><span aria-hidden="true">i</span>{t('Details', 'विवरण')}</button>
      </article>)}
      {!filtered.length && <p>{t('No matching leave requests.', 'कोई मिलता-जुलता छुट्टी आवेदन नहीं मिला।')}</p>}
      </>}
    </section>
    {trailRequest && <TrailModal request={trailRequest} trail={trail} onClose={() => { setTrailRequest(null); setTrail(null) }} />}
  </section>
}

function TrailModal({ request, trail, onClose }: { request: LeaveRequest; trail: WorkflowTrail | null; onClose: () => void }) {
  const { language, t } = usePeopleHub()
  const titleId = useId()
  return <div className="ess-modal-backdrop" onClick={onClose}>
    <section className="trail-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={event => event.stopPropagation()}>
      <header>
        <div><span className="eyebrow">{t('Approval trail', 'स्वीकृति का इतिहास')}</span><h3 id={titleId}>{request.leaveType} / {request.fromDate.slice(0, 10)}</h3></div>
        <PeopleHubRequestStatus as="small" className={`trail-status ${statusClass(request.status)}`} status={request.status} />
        <button type="button" aria-label={t('Close', 'बंद करें')} onClick={onClose}>x</button>
      </header>
      {!trail && <div className="empty-work"><span>{t('Loading trail...', 'इतिहास लोड हो रहा है…')}</span></div>}
      {trail && !trail.events.length && <div className="empty-work"><b>{t('No workflow trail found.', 'स्वीकृति का इतिहास नहीं मिला।')}</b><span>{t('This request may not have entered workflow.', 'संभव है कि इस आवेदन की स्वीकृति प्रक्रिया शुरू न हुई हो।')}</span></div>}
      {trail && trail.events.length > 0 && <div className="trail-list">{trail.events.map((event, index) => <article className={event.isPending ? 'pending' : ''} key={`${event.action}-${event.createdAt}-${index}`}>
        <i>{index + 1}</i><div><b>{peopleHubStatusLabel(event.action, language)}</b><span>{event.stageName}</span>{event.comment && <small>{event.comment}</small>}</div><div><b>{event.actor}</b><span>{new Date(event.createdAt).toLocaleString(language === 'hi' ? 'hi-IN' : 'en-IN')}</span></div>
      </article>)}</div>}
    </section>
  </div>
}
