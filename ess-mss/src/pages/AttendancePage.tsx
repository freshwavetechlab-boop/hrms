import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Alert, Button, Card, Drawer, Form, Input, Segmented, Select, Space, Table, Tag } from 'antd'
import { CalendarOutlined, FilterOutlined, HistoryOutlined, PlusOutlined } from '@ant-design/icons'
import type { DailyAttendance, Holiday, LeaveRequest, MonthlyAttendanceTiming, User, View } from '../types'
import { formatPolicyTimings } from '../shared/attendanceShift'
import { essApi, essFetch } from '../services/essApi'
import { showToast } from '../utils/ui'
import { AttendancePunchCard } from '../components/AttendancePunchCard'
import { ClassicPageActions } from '../components/ClassicPageActions'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'
import { PeopleHubAttendanceCalendar } from '../peoplehub/PeopleHubPages'
import { PeopleHubBubble } from '../peoplehub/PeopleHubBubble'
import { usePeopleHubRewards } from '../peoplehub/PeopleHubRewards'
import { PeopleHubTimeInput } from '../peoplehub/PeopleHubTimeInput'
import type { PeopleHubPunchTimes } from '../peoplehub/PeopleHubTimeInput'
import { attendanceStatusLabel } from '../peoplehub/peopleHubCalendarLabels'
import './AttendancePage.css'

type Options = {
  settings: { allowRegularizationRequests: boolean; rules: { monthlyMissPunchLimit: number | null; monthlyOdLimit: number | null } }
  leaveTypes: { code: string; name: string; allowHalfDay: boolean }[]
  managerApproval?: boolean
  approverName?: string | null
}

type RegularizationForm = {
  leaveCode?: string
  fromDate: string
  toDate?: string
  dayType?: string
  reason: string
  checkInTime?: string
  checkOutTime?: string
  punchTimes?: PeopleHubPunchTimes
}

function BubbleFieldName({ icon, children }: { icon: string; children: ReactNode }) {
  return <span className="ph-bubble-field-name"><span className="ph-bubble-field-icon" aria-hidden="true">{icon}</span>{children}</span>
}

export function AttendancePage({ user, setView, peopleHub = false, requestIntent, onRequestIntentHandled }: {
  user: User; setView: (view: View) => void; peopleHub?: boolean;
  requestIntent?: { date?: string; kind: 'MissPunch' | 'OD' } | null; onRequestIntentHandled?: () => void
}) {
  const { language, t } = usePeopleHub()
  const reward = usePeopleHubRewards()
  const submitSource = useRef<HTMLElement | null>(null)
  const [month, setMonth] = useState(() => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7))
  const [rows, setRows] = useState<DailyAttendance[]>([])
  const [loadedMonthlyTiming, setMonthlyTiming] = useState<{ month: string; userId: User['id']; timing: MonthlyAttendanceTiming } | null>(null)
  const monthlyTiming = loadedMonthlyTiming?.month === month && loadedMonthlyTiming.userId === user.id ? loadedMonthlyTiming.timing : null
  const monthlyPolicyTimes = formatPolicyTimings(monthlyTiming?.policyTimings)
  const [calendar, setCalendar] = useState<{ holidays: Holiday[]; requests: LeaveRequest[] }>({ holidays: [], requests: [] })
  const [options, setOptions] = useState<Options | null>(null)
  const [view, setListView] = useState(() => sessionStorage.getItem(`attendance.view:${user.id}`) || (window.matchMedia('(max-width: 600px)').matches ? 'Cards' : 'Table'))
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('MissPunch')
  const [form] = Form.useForm<RegularizationForm>()
  const filterLabel = t('Attendance filters', 'उपस्थिति फ़िल्टर')
  const searchLabel = t('Search attendance', 'उपस्थिति खोजें')
  const regularizeLabel = t('Regularize', 'सुधार का अनुरोध')
  const missingLabel = t('Missing', 'उपलब्ध नहीं')
  const formRequired = { required: true, ...(peopleHub ? { message: t('Please fill in this field.', 'यह फ़ील्ड भरें।') } : {}) }
  const checkInLabel = t('Correct check-in time', 'सही चेक-इन का समय')
  const checkOutLabel = t('Correct check-out time', 'सही चेक-आउट का समय')
  const regularizationTitle = t('Request attendance regularization', 'उपस्थिति सुधार का अनुरोध')
  const reasonType = t('Reason type', 'अनुरोध का कारण')
  const reason = t('Reason', 'कारण')
  const submitLabel = t('Submit for approval', 'मंज़ूरी के लिए भेजें')
  const kindOptions = [
    { label: t('Miss punch / time correction', 'छूटा पंच / समय सुधार'), value: 'MissPunch' },
    { label: t('Outdoor duty (OD)', 'आउटडोर ड्यूटी (OD)'), value: 'OD' },
  ]
  const dayTypeOptions = [
    { label: t('Full day', 'पूरा दिन'), value: 'Full Day' },
    { label: t('First half', 'पहला आधा दिन'), value: 'First Half' },
    { label: t('Second half', 'दूसरा आधा दिन'), value: 'Second Half' },
  ]
  const statusLabel = (value: string) => attendanceStatusLabel(value, language)
  const statusOptions = [...new Set(rows.map(row => row.status))].map(value => ({ value, label: statusLabel(value) }))
  const leaveCode = Form.useWatch('leaveCode', form)
  const singleType = options?.leaveTypes.length === 1 ? options.leaveTypes[0] : undefined
  const selectedType = singleType ?? options?.leaveTypes.find(type => type.code === leaveCode)
  const limit = kind === 'MissPunch' ? options?.settings.rules.monthlyMissPunchLimit : options?.settings.rules.monthlyOdLimit
  const policyNote = limit === 0 && <Alert type="warning" message={kind === 'MissPunch'
    ? t('Miss punch requests are disabled by your attendance policy.', 'आपकी उपस्थिति नीति में छूटे पंच का अनुरोध बंद है।')
    : t('Outdoor duty requests are disabled by your attendance policy.', 'आपकी उपस्थिति नीति में आउटडोर ड्यूटी का अनुरोध बंद है।')} />
  const body = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(300)
  const load = async () => {
    setBusy(true)
    setMonthlyTiming(null)
    try {
      const response = await essFetch(`/api/ess/attendance/history?month=${month}&scope=calendar-month`)
      if (!response.ok) throw new Error('Unable to load attendance.')
      const data = await response.json() as { records: DailyAttendance[]; monthlyTiming?: MonthlyAttendanceTiming | null }
      setRows(data.records); setMonthlyTiming(data.monthlyTiming ? { month, userId: user.id, timing: data.monthlyTiming } : null); setError('')
      const config = await essFetch('/api/ess/attendance/regularization-options'); if (!config.ok) throw new Error('Unable to load regularization policy.'); setOptions(await config.json())
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to load attendance.') } finally { setBusy(false) }
  }
  useEffect(() => { void load() }, [month, user.id])
  useEffect(() => {
    if (!peopleHub) return
    let active = true
    void Promise.all([essApi.holidays(month), essApi.leaveRequests()]).then(([holidays, requests]) => {
      if (active) setCalendar({ holidays, requests })
    }).catch(() => { if (active) setCalendar({ holidays: [], requests: [] }) })
    return () => { active = false }
  }, [month, peopleHub, user.id])
  useEffect(() => { sessionStorage.setItem(`attendance.view:${user.id}`, view) }, [view, user.id])
  useEffect(() => { if (!body.current) return; const observer = new ResizeObserver(([entry]) => setHeight(Math.max(120, entry.contentRect.height - 112))); observer.observe(body.current); return () => observer.disconnect() }, [view])
  const unavailable = !options ? '' : !options.settings.allowRegularizationRequests
    ? t('Ask HR to enable regularization requests in Attendance Policy.', 'HR से उपस्थिति नीति में सुधार अनुरोध चालू करने को कहें।')
    : !options.leaveTypes.length ? t('Attendance request options are unavailable. Ask HR to check the attendance setup.', 'उपस्थिति अनुरोध के विकल्प उपलब्ध नहीं हैं। HR से सेटअप की जाँच करने को कहें।')
    : options.managerApproval && !options.approverName ? t('Ask HR to assign your reporting manager in Employee Master.', 'HR से Employee Master में आपका रिपोर्टिंग मैनेजर जोड़ने को कहें।') : ''
  const allowed = Boolean(options && !unavailable)
  const request = (date?: string, requestKind = 'MissPunch') => { submitSource.current = null; form.resetFields(); setKind(requestKind); form.setFieldsValue({ fromDate: date?.slice(0, 10), toDate: date?.slice(0, 10), leaveCode: options?.leaveTypes[0]?.code, dayType: 'Full Day' }); setOpen(true) }
  const submit = async (values: RegularizationForm) => {
    const requestCode = singleType?.code ?? values.leaveCode
    if (!allowed || !requestCode || limit === 0) return
    const missPunch = kind === 'MissPunch'
    const checkIn = peopleHub ? values.punchTimes?.checkInTime : values.checkInTime
    const checkOut = peopleHub ? values.punchTimes?.checkOutTime : values.checkOutTime
    const source = submitSource.current
    setBusy(true)
    try {
      await essApi.createLeaveRequest({
        leaveCode: requestCode, fromDate: values.fromDate, toDate: missPunch ? values.fromDate : values.toDate || values.fromDate,
        dayType: missPunch || !selectedType?.allowHalfDay ? 'Full Day' : values.dayType || 'Full Day',
        reason: values.reason, regularizationKind: kind,
        checkInTime: missPunch && checkIn ? checkIn + ':00' : undefined,
        checkOutTime: missPunch && checkOut ? checkOut + ':00' : undefined,
      })
      reward('submission', source)
      setOpen(false)
      showToast(t('Request sent to your configured approver.', 'अनुरोध आपके अनुमोदक को भेज दिया गया।'), 'success')
      await load()
    }
    catch (err) { showToast(err instanceof Error ? err.message : t('Unable to submit request.', 'अनुरोध भेजा नहीं जा सका।'), 'error') } finally { setBusy(false) }
  }
  useEffect(() => {
    if (!requestIntent || (!options && !error)) return
    if (allowed) request(requestIntent.date, requestIntent.kind)
    onRequestIntentHandled?.()
  // Consume only the explicit dashboard request once the policy is available.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed, error, options, requestIntent])
  const visible = rows.filter(row => (!query || `${row.attendanceDate} ${row.status} ${row.remarks} ${statusLabel(row.status)}`.toLowerCase().includes(query.toLowerCase())) && (view === 'Table' || !status || row.status === status))
  return <section className="ess-attendance-workspace">
    <AttendancePunchCard user={user} onRecorded={load} presentation={peopleHub ? 'peoplehub' : undefined} />
    <ClassicPageActions><div className="ess-attendance-controls">
      <Space wrap>
        <Segmented value={view} options={[{ label: t('Card view', 'कार्ड'), value: 'Cards' }, { label: t('Table view', 'तालिका'), value: 'Table' }]} onChange={value => setListView(String(value))} />
        <Input aria-label={t('Attendance month', 'उपस्थिति का महीना')} type="month" value={month} onChange={e => { if (e.target.value || !peopleHub) setMonth(e.target.value) }} />
      </Space>
      <Space wrap>
        <Button icon={<HistoryOutlined />} onClick={() => setView('Leave')}>{t('Request history', 'अनुरोध का इतिहास')}</Button>
        <Button type="primary" icon={<PlusOutlined />} disabled={!allowed} onClick={() => request()}>{t('Request regularization', 'उपस्थिति सुधार का अनुरोध')}</Button>
      </Space>
    </div></ClassicPageActions>
    {monthlyTiming && <Alert type="info" message={`${t('Monthly Present days', 'मासिक उपस्थित दिन')} ${monthlyTiming.presentDays}`} description={monthlyPolicyTimes ? `${t('Policy In/Out', 'नीति के अनुसार प्रवेश / प्रस्थान')} ${monthlyPolicyTimes}` : undefined} />}
    {peopleHub && month && <PeopleHubAttendanceCalendar month={month} rows={rows.filter(row => row.attendanceDate.startsWith(month))} calendar={calendar} busy={busy} requestAllowed={allowed} onRegularize={request} />}
    {error && <Alert type="error" showIcon message={error} />}
    {unavailable && <Alert className="ess-attendance-policy-note" type="warning" showIcon message={unavailable} />}
    <div className="ess-attendance-records-layout">
      <div className="ess-attendance-records">
        <div className="ess-attendance-history-head">
          <div><span className="ess-attendance-history-icon"><CalendarOutlined /></span><h3>{t('Attendance history', 'उपस्थिति का इतिहास')} <span>{visible.length} {t('records', 'रिकॉर्ड')}</span></h3></div>
          <div className="ess-attendance-history-tools">
            <Input.Search aria-label={searchLabel} allowClear placeholder={searchLabel} value={query} onChange={e => setQuery(e.target.value)} />
            {view === 'Cards' && <Button className="ess-attendance-filter-trigger" icon={<FilterOutlined />} aria-label={filterLabel} onClick={() => setFiltersOpen(true)}>{status ? '(1)' : null}</Button>}
          </div>
        </div>
        <div className="ess-attendance-records-body" ref={body}>{view === 'Table' ? <Table rowKey="attendanceDate" loading={busy} dataSource={visible} scroll={{ x: 750, y: height }} pagination={{ pageSize: 31, showSizeChanger: false }} columns={[
          { title: t('Date', 'तारीख'), dataIndex: 'attendanceDate', render: (value: string) => value.slice(0, 10), sorter: (a, b) => a.attendanceDate.localeCompare(b.attendanceDate) },
          { title: t('Status', 'स्थिति'), dataIndex: 'status', render: statusLabel,
            filters: statusOptions.map(({ label, value }) => ({ text: label, value })), onFilter: (value, row) => row.status === value },
          { title: t('In', 'चेक-इन'), dataIndex: 'checkInTime', render: (value?: string) => value?.slice(0, 5) || missingLabel },
          { title: t('Out', 'चेक-आउट'), dataIndex: 'checkOutTime', render: (value?: string) => value?.slice(0, 5) || missingLabel },
          { title: t('Hours', 'घंटे'), dataIndex: 'totalHours', sorter: (a, b) => (a.totalHours || 0) - (b.totalHours || 0) },
          { title: t('Payable', 'देय'), dataIndex: 'payableValue' },
          { title: t('Details', 'विवरण'), dataIndex: 'remarks' },
          { title: t('Action', 'कार्रवाई'), fixed: 'right', width: 130, render: (_, row) => <Button size="small" disabled={!allowed} onClick={() => request(row.attendanceDate)}>{regularizeLabel}</Button> },
        ]} /> : <div className="ess-attendance-cards" role="region" aria-label={t('Attendance history cards', 'उपस्थिति इतिहास कार्ड')} tabIndex={0}>
          {visible.map(row => <Card size="small" key={row.attendanceDate}>
            <Space><b>{row.attendanceDate.slice(0, 10)}</b><Tag>{statusLabel(row.status)}</Tag><Tag>{row.payableValue} {t('payable', 'देय')}</Tag></Space>
            <p>{t('In', 'चेक-इन')}: {row.checkInTime?.slice(0, 5) || missingLabel} · {t('Out', 'चेक-आउट')}: {row.checkOutTime?.slice(0, 5) || missingLabel} · {row.totalHours || 0} {t('hours', 'घंटे')}</p>
            <p>{row.remarks}</p>
            <Button size="small" disabled={!allowed} onClick={() => request(row.attendanceDate)}>{regularizeLabel}</Button>
          </Card>)}
          {!visible.length && <p>{t('No attendance recorded for this month.', 'इस महीने की उपस्थिति दर्ज नहीं है।')}</p>}
        </div>}</div>
      </div>
      {view === 'Cards' && <aside className="ess-attendance-filters">
        <b>{t('Quick filters', 'फ़िल्टर')}</b>
        <Select allowClear placeholder={t('All statuses', 'सभी स्थितियाँ')} value={status || undefined} options={statusOptions} onChange={value => setStatus(value || '')} />
        <Button onClick={() => { setStatus(''); setQuery('') }}>{t('Reset filters', 'फ़िल्टर रीसेट करें')}</Button>
      </aside>}
    </div>
    <Drawer title={filterLabel} open={filtersOpen && view === 'Cards'} width="min(360px, 100vw)" onClose={() => setFiltersOpen(false)}
      rootClassName={peopleHub ? 'peoplehub-motion-overlay' : undefined}
      footer={<Button type="primary" block onClick={() => setFiltersOpen(false)}>{t(`Show ${visible.length} records`, `${visible.length} रिकॉर्ड दिखाएँ`)}</Button>}>
      <Space direction="vertical" style={{ width: '100%' }}>
        <Select aria-label={t('Filter attendance status', 'उपस्थिति की स्थिति चुनें')} style={{ width: '100%' }} allowClear
          placeholder={t('All statuses', 'सभी स्थितियाँ')} value={status || undefined}
          options={statusOptions} onChange={value => setStatus(value || '')} />
        <Button onClick={() => { setStatus(''); setQuery('') }}>{t('Reset filters', 'फ़िल्टर रीसेट करें')}</Button>
      </Space>
    </Drawer>
    {peopleHub ? <PeopleHubBubble open={open} onClose={() => setOpen(false)} title={regularizationTitle} icon="🕒"
      subtitle={options?.approverName && <>{t('Reporting manager', 'रिपोर्टिंग मैनेजर')}: <strong>{options.approverName}</strong></>}
      footer={<>
        <Button onClick={() => setOpen(false)}>{t('Cancel', 'रद्द करें')}</Button>
        <Button type="primary" loading={busy} disabled={!allowed || limit === 0} onClick={event => { submitSource.current = event.currentTarget; form.submit() }}>{submitLabel}</Button>
      </>}>
      <Form form={form} className="ph-regularization-grid" layout="vertical" onFinish={values => void submit(values)}>
        {policyNote}
        <div className="ph-regularization-content" data-kind={kind}>
          <div className="ph-regularization-fields">
            <div className="ph-bubble-field">
              <BubbleFieldName icon="✨">{reasonType}</BubbleFieldName>
              <div className="ph-regularization-segments" role="group" aria-label={reasonType}>
                {kindOptions.map(({ value, label }, index) => <button key={value} type="button" aria-pressed={kind === value} onClick={() => setKind(value)}>
                  <span aria-hidden="true">{index === 0 ? '🕘' : '📍'}</span>
                  {value === 'MissPunch' ? t('Miss punch', 'छूटा पंच') : label}
                </button>)}
              </div>
            </div>
            {!singleType && <div className="ph-bubble-field" data-tone="mint">
              <Form.Item name="leaveCode" label={<BubbleFieldName icon="📝">{t('Attendance request type', 'उपस्थिति अनुरोध का प्रकार')}</BubbleFieldName>} rules={[formRequired]}>
                <Select options={options?.leaveTypes.map(type => ({ value: type.code, label: type.name }))} />
              </Form.Item>
            </div>}
            <div className="ph-bubble-field" data-tone="blue">
              <Form.Item name="fromDate" label={<BubbleFieldName icon="📅">{t('Attendance date', 'उपस्थिति की तारीख')}</BubbleFieldName>} rules={[formRequired]}><Input type="date" /></Form.Item>
            </div>
            {kind === 'OD' && <>
              <div className="ph-bubble-field" data-tone="blue">
                <Form.Item name="toDate" label={<BubbleFieldName icon="🗓️">{t('To date', 'अंतिम तारीख')}</BubbleFieldName>}><Input type="date" /></Form.Item>
              </div>
              {selectedType?.allowHalfDay && <div className="ph-bubble-field" data-tone="sun">
                <Form.Item name="dayType" label={<BubbleFieldName icon="🌤️">{t('Day type', 'दिन का प्रकार')}</BubbleFieldName>}><Select options={dayTypeOptions} /></Form.Item>
              </div>}
            </>}
            <div className="ph-bubble-field" data-tone="coral">
              <Form.Item name="reason" label={<BubbleFieldName icon="💬">{reason}</BubbleFieldName>} rules={[formRequired]}>
                <Input.TextArea maxLength={1000} placeholder={t('Tell us what happened', 'बताएँ क्या हुआ')} />
              </Form.Item>
            </div>
          </div>
          {kind === 'MissPunch' && <div className="ph-bubble-field ph-regularization-clock">
            <BubbleFieldName icon="🕰️">{t('Correct punch times', 'पंच का सही समय')}</BubbleFieldName>
            <Form.Item name="punchTimes" rules={[{
              validator: (_rule, times?: PeopleHubPunchTimes) => times?.checkInTime && times.checkOutTime
                ? Promise.resolve() : Promise.reject(new Error(t('Set both times on the clock.', 'घड़ी पर दोनों समय चुनें।'))),
            }]}>
              <PeopleHubTimeInput />
            </Form.Item>
          </div>}
        </div>
      </Form>
    </PeopleHubBubble> : <Drawer title={regularizationTitle} open={open} width="min(500px, 96vw)" onClose={() => setOpen(false)}>
      {options?.approverName && <p>{t('Reporting manager', 'रिपोर्टिंग मैनेजर')}: <strong>{options.approverName}</strong></p>}
      {policyNote}
      <Form form={form} layout="vertical" onFinish={values => void submit(values)}>
        <Form.Item label={reasonType}><Select value={kind} onChange={setKind} options={kindOptions} /></Form.Item>
        {!singleType && <Form.Item name="leaveCode" label={t('Attendance request type', 'उपस्थिति अनुरोध का प्रकार')} rules={[formRequired]}><Select options={options?.leaveTypes.map(type => ({ value: type.code, label: type.name }))} /></Form.Item>}
        <Form.Item name="fromDate" label={t('Attendance date', 'उपस्थिति की तारीख')} rules={[formRequired]}><Input type="date" /></Form.Item>
        {kind === 'OD' && <Form.Item name="toDate" label={t('To date', 'अंतिम तारीख')}><Input type="date" /></Form.Item>}
        {kind === 'OD' && selectedType?.allowHalfDay && <Form.Item name="dayType" label={t('Day type', 'दिन का प्रकार')}><Select options={dayTypeOptions} /></Form.Item>}
        {kind === 'MissPunch' && <>
          <Form.Item name="checkInTime" label={checkInLabel} rules={[formRequired]}>
            <Input type="time" />
          </Form.Item>
          <Form.Item name="checkOutTime" label={checkOutLabel} rules={[formRequired]}>
            <Input type="time" />
          </Form.Item>
        </>}
        <Form.Item name="reason" label={reason} rules={[formRequired]}><Input.TextArea maxLength={1000} /></Form.Item>
        <Button type="primary" htmlType="submit" loading={busy} disabled={!allowed || limit === 0}>{submitLabel}</Button>
      </Form>
    </Drawer>}
  </section>
}
