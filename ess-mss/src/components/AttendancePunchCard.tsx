import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, Button, Drawer, Input, Modal, Space } from 'antd'
import { ArrowRightOutlined, CameraOutlined, CheckCircleFilled, ClockCircleOutlined, EnvironmentOutlined, LockOutlined, LoginOutlined, LogoutOutlined, ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import type { User } from '../types'
import { getPunchWorkspace, PunchRequestError, recordBrowserPunch } from '../services/attendancePunchService'
import { capturePunchCameraFrame, getFreshPunchLocation, getPunchDeviceDetails, openPunchCamera, stopPunchCamera } from '../services/attendancePunchDevice'
import { attendanceClock, buildBrowserPunch, cameraErrorMessage, canMarkAttendance, mapsLocationUrl, resultNeedsReason, validMapLocation } from '../utils/attendancePunch'
import type { AttendanceToday, BrowserPunchRequest, PunchAction, PunchLocation, SavedAttendancePunch } from '../utils/attendancePunch'
import { showToast } from '../utils/ui'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'
import { usePeopleHubRewards } from '../peoplehub/PeopleHubRewards'
import './AttendancePunchCard.css'
import './PeopleHubPunch.css'

type PunchCardProps = { user: User; onRecorded: () => Promise<void>; presentation?: 'peoplehub' }
type PunchWorkspaceToday = AttendanceToday & { shiftCheckInTime?: string; shiftCheckOutTime?: string; totalHours?: number }

export function AttendancePunchCard({ user, onRecorded, presentation }: PunchCardProps) {
  if (!canMarkAttendance(user)) return null
  return <AttendancePunchSession key={`${user.id}:${user.clientId || 0}:${user.employeeId || 0}`} user={user} onRecorded={onRecorded} presentation={presentation} />
}

function AttendancePunchSession({ user, onRecorded, presentation }: PunchCardProps) {
  const { language, t } = usePeopleHub()
  const reward = usePeopleHubRewards()
  const peopleHub = presentation === 'peoplehub'
  const permitted = canMarkAttendance(user)
  const scope = `${user.id}:${user.clientId || 0}:${user.employeeId || 0}`
  const [today, setToday] = useState<PunchWorkspaceToday | null>(null), [punches, setPunches] = useState<SavedAttendancePunch[]>([])
  const [clock, setClock] = useState(() => new Date())
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [logError, setLogError] = useState(''), [success, setSuccess] = useState('')
  const [open, setOpen] = useState(false), [action, setAction] = useState<PunchAction>('CheckIn'), [online, setOnline] = useState(navigator.onLine)
  const [proofPanelVisible, setProofPanelVisible] = useState(false)
  const [location, setLocation] = useState<PunchLocation | null>(null), [locating, setLocating] = useState(false)
  const [photo, setPhoto] = useState(''), [cameraRunning, setCameraRunning] = useState(false), [cameraStarting, setCameraStarting] = useState(false), [cameraReady, setCameraReady] = useState(false)
  const [reason, setReason] = useState(''), [needsReason, setNeedsReason] = useState(false)
  const [submitting, setSubmitting] = useState(false), [pendingRetry, setPendingRetry] = useState(false), [retryAfter, setRetryAfter] = useState(0), [proofError, setProofError] = useState('')
  const video = useRef<HTMLVideoElement>(null), stream = useRef<MediaStream | null>(null)
  const cameraVersion = useRef(0), gpsVersion = useRef(0), loadVersion = useRef(0), drawerOpen = useRef(false), sending = useRef(false)
  // An uncertain result retains the same request id and coordinates in memory.
  // Nothing is queued or persisted; the existing login authenticates each call.
  const attempt = useRef<BrowserPunchRequest | null>(null)

  const stopCamera = useCallback(() => {
    cameraVersion.current++
    stopPunchCamera(stream.current); stream.current = null
    if (video.current) video.current.srcObject = null
    setCameraRunning(false); setCameraReady(false); setCameraStarting(false)
  }, [])

  const applyWorkspace = useCallback((snapshot: Awaited<ReturnType<typeof getPunchWorkspace>>, version: number) => {
    if (version !== loadVersion.current) return
    setToday(snapshot.today); setPunches(snapshot.punches.filter(punch => punch.decision !== 'Superseded')); setLogError(snapshot.logError); setClock(new Date()); setError(''); setLoading(false)
  }, [])
  const failWorkspace = useCallback((failure: unknown, version: number) => {
    if (version !== loadVersion.current) return
    setToday(null); setError(failure instanceof Error ? failure.message : 'Unable to load attendance.'); setLoading(false)
  }, [])
  const refreshToday = useCallback(async () => {
    const version = ++loadVersion.current
    setLoading(true); setError('')
    try { applyWorkspace(await getPunchWorkspace(), version) } catch (failure) { failWorkspace(failure, version) }
  }, [applyWorkspace, failWorkspace])

  const disposeSession = useCallback(() => { loadVersion.current++; gpsVersion.current++; cameraVersion.current++; drawerOpen.current = false; stopPunchCamera(stream.current); stream.current = null }, [])
  useEffect(() => {
    const version = ++loadVersion.current
    void getPunchWorkspace().then(snapshot => applyWorkspace(snapshot, version)).catch(failure => failWorkspace(failure, version))
    return disposeSession
  }, [applyWorkspace, failWorkspace, disposeSession])
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    window.addEventListener('online', update); window.addEventListener('offline', update)
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update) }
  }, [])
  useEffect(() => {
    const refreshOnReturn = () => {
      if (!drawerOpen.current && !sending.current && document.visibilityState === 'visible') void refreshToday()
    }
    window.addEventListener('focus', refreshOnReturn)
    return () => window.removeEventListener('focus', refreshOnReturn)
  }, [refreshToday])
  useEffect(() => {
    const timer = window.setInterval(() => setClock(new Date()), 30000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (retryAfter <= 0) return
    const timer = setTimeout(() => setRetryAfter(value => Math.max(0, value - 1)), 1000)
    return () => clearTimeout(timer)
  }, [retryAfter])

  const refreshLocation = async () => {
    if (pendingRetry || sending.current) return
    const version = ++gpsVersion.current
    setLocating(true); setProofError('')
    try {
      const reading = await getFreshPunchLocation()
      if (drawerOpen.current && version === gpsVersion.current) setLocation(reading)
    } catch (failure) { if (drawerOpen.current && version === gpsVersion.current) { setLocation(null); setProofError(failure instanceof Error ? failure.message : 'Unable to obtain GPS.') } }
    finally { if (drawerOpen.current && version === gpsVersion.current) setLocating(false) }
  }

  const startCamera = async () => {
    if (sending.current) return
    stopCamera(); setPhoto(''); setProofError(''); setCameraStarting(true)
    const version = cameraVersion.current
    try {
      const next = await openPunchCamera()
      if (!drawerOpen.current || version !== cameraVersion.current) { stopPunchCamera(next); return }
      stream.current = next
      if (!video.current) throw new Error('Camera preview is not ready. Open the camera again.')
      video.current.srcObject = next
      await video.current.play()
      if (drawerOpen.current && version === cameraVersion.current) { setCameraRunning(true); setCameraReady(video.current.readyState >= 2 && video.current.videoWidth > 0) }
    } catch (failure) { if (drawerOpen.current && version === cameraVersion.current) { stopCamera(); setProofError(cameraErrorMessage(failure)) } }
    finally { if (drawerOpen.current && version === cameraVersion.current) setCameraStarting(false) }
  }

  const capturePhoto = () => {
    try {
      if (!video.current || !stream.current) throw new Error('Open the camera and wait for its live picture first.')
      setPhoto(capturePunchCameraFrame(video.current)); stopCamera(); setProofError('')
    } catch (failure) { setProofError(failure instanceof Error ? failure.message : 'Unable to capture the camera picture.') }
  }

  const openPunch = () => {
    const next = pendingRetry && attempt.current ? attempt.current.action : today?.nextExpectedAction
    if (!permitted || !online || !['CheckIn', 'CheckOut'].includes(next || '')) return
    setAction(next as PunchAction); setOpen(true); drawerOpen.current = true; setPhoto(''); setProofError(''); setSuccess('')
    if (peopleHub) setProofPanelVisible(true)
    if (pendingRetry && attempt.current) setLocation(attempt.current)
    else { setReason(''); setNeedsReason(false); setLocation(null); void refreshLocation() }
  }

  const closeProof = () => {
    if (sending.current) return
    drawerOpen.current = false; gpsVersion.current++; stopCamera(); setOpen(false); setPhoto(''); setLocation(null); setLocating(false); setProofError('')
    if (!pendingRetry) { attempt.current = null; setReason(''); setNeedsReason(false) }
  }

  const submit = async (source: HTMLElement) => {
    if (sending.current || !permitted) return
    if (!navigator.onLine) { setProofError('You are offline. Reconnect before confirming attendance. Punches are not queued offline.'); return }
    if (!photo || needsReason && !reason.trim()) { setProofError(!photo ? 'Capture a photo with the camera first.' : 'Enter the reason requested for this punch.'); return }
    setSubmitting(true); sending.current = true; setProofError('')
    try {
      let request: BrowserPunchRequest
      if (pendingRetry && attempt.current) request = { ...attempt.current, cameraCaptureConfirmed: true }
      else {
        // Acquire another fresh reading at the actual submit, after the user
        // has captured their camera picture.
        setLocating(true)
        const reading = await getFreshPunchLocation()
        setLocation(reading); setLocating(false)
        const details = getPunchDeviceDetails(scope)
        request = buildBrowserPunch({ requestId: attempt.current?.clientRequestId || crypto.randomUUID(), action, location: reading, cameraFrameCaptured: !!photo, reason, ...details })
        attempt.current = { ...request }
      }
      const result = await recordBrowserPunch(request)
      setPendingRetry(false)
      if (result.status === 'PunchSuperseded') {
        attempt.current = null
        drawerOpen.current = false; gpsVersion.current++; stopCamera()
        setOpen(false); setPhoto(''); setLocation(null); setReason(''); setNeedsReason(false); setRetryAfter(0)
        showToast(result.message, 'error')
        await refreshToday()
        return
      }
      if (result.punchRecorded) {
        if (!result.idempotentReplay) reward(request.action === 'CheckIn' ? 'checkIn' : 'checkOut', source)
        attempt.current = null; drawerOpen.current = false; gpsVersion.current++; stopCamera(); setOpen(false); setPhoto(''); setLocation(null); setReason(''); setNeedsReason(false)
        const punch = action === 'CheckIn' ? t('Punch In', 'पंच इन') : t('Punch Out', 'पंच आउट')
        setSuccess(result.idempotentReplay
          ? t(`${punch} was already recorded. The saved location is unchanged.`, `${punch} पहले ही दर्ज हो चुका था। दर्ज की गई लोकेशन वही है।`)
          : t(`${punch} recorded successfully.`, `${punch} सफलतापूर्वक दर्ज हो गया।`))
        await refreshToday()
        try { await onRecorded() } catch { setLogError('Attendance is recorded. Refresh the attendance history to see the latest entry.') }
      } else {
        setNeedsReason(resultNeedsReason(result)); setProofError(result.message || 'This punch was not recorded. Review the details and retry.')
        if (result.retryAfterSeconds) setRetryAfter(Math.min(3600, Math.max(0, Math.ceil(result.retryAfterSeconds))))
        if (!resultNeedsReason(result)) void refreshToday()
      }
    } catch (failure) {
      const uncertain = !!attempt.current && (pendingRetry || failure instanceof PunchRequestError && failure.uncertain)
      setPendingRetry(uncertain); setProofError(failure instanceof Error ? failure.message : 'Unable to confirm this punch.')
    } finally { sending.current = false; setSubmitting(false); setLocating(false) }
  }

  if (!permitted) return null
  const next = today?.nextExpectedAction
  const ready = next === 'CheckIn' || next === 'CheckOut'
  const correction = today?.status === 'Rejected by reporting manager' || today?.status === 'Sent back by reporting manager'
  const checkedIn = next === 'CheckOut'
  const completed = next === 'Completed'
  const awaiting = !!today?.approvalPending || next === 'WaitForApproval'
  const punchInLabel = t('Punch In', 'पंच इन')
  const punchOutLabel = t('Punch Out', 'पंच आउट')
  const awaitingLabel = t('Awaiting approval', 'मंज़ूरी बाकी है')
  const unavailableLabel = t('Punch unavailable', 'पंच उपलब्ध नहीं है')
  const buttonLabel = pendingRetry ? t('Retry pending punch', 'लंबित पंच दोबारा भेजें')
    : awaiting ? awaitingLabel
    : completed ? (correction ? t('Punches reviewed', 'पंच की समीक्षा हो चुकी है') : t('Attendance complete', 'उपस्थिति पूरी'))
    : next === 'Unavailable' ? unavailableLabel : checkedIn ? punchOutLabel : punchInLabel
  const stateLabel = loading ? t('Updating attendance', 'उपस्थिति अपडेट हो रही है')
    : error ? t('Unable to load', 'लोड नहीं हो सका')
    : awaiting ? awaitingLabel : correction ? today?.status
    : completed ? t('Workday complete', 'कार्य दिवस पूरा')
    : checkedIn ? t('Punched in', 'पंच इन हो चुका है')
    : ready ? t('Not punched in', 'पंच इन बाकी है') : unavailableLabel
  const dateLabel = new Intl.DateTimeFormat(peopleHub && language === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short', year: 'numeric', weekday: 'short', timeZone: 'Asia/Kolkata' }).format(today ? new Date(`${today.attendanceDate.slice(0, 10)}T12:00:00+05:30`) : clock)
  const currentTime = new Intl.DateTimeFormat('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).format(clock)
  const displayTime = (value?: string | null) => value ? attendanceClock(/^\d{1,2}:/.test(value) ? `2000-01-01T${value}` : value) : '—'
  const lastLocation = [...punches].reverse().find(validMapLocation)
  const disablePunch = !online || loading || submitting || !pendingRetry && (!ready || awaiting)
  const approximateLocation = !!location && location.accuracyMeters > 100
  return <>
    <section className={`ess-punch-card${peopleHub ? ' ess-peoplehub-punch' : ''}`} aria-label={t('Punch attendance', 'उपस्थिति पंच')} aria-busy={loading}>
      {peopleHub ? <PeopleHubPunchHero
        today={today}
        punches={punches}
        buttonLabel={buttonLabel}
        stateLabel={stateLabel}
        dateLabel={dateLabel}
        checkInLabel={displayTime(today?.checkInTime)}
        checkOutLabel={displayTime(today?.checkOutTime)}
        checkedIn={checkedIn}
        loading={loading}
        submitting={submitting}
        disabled={disablePunch}
        onPunch={openPunch}
        onRefresh={() => void refreshToday()}
      /> : <>
      <div className="ess-punch-heading">
        <div className="ess-punch-identity"><span className="ess-punch-heading-icon"><ClockCircleOutlined /></span><div><h3>Today’s attendance</h3><span>{dateLabel}</span></div></div>
        <div className="ess-punch-heading-actions"><span className={`ess-punch-state ${awaiting ? 'is-pending' : checkedIn || completed ? 'is-positive' : ''}`} role="status"><i />{stateLabel}</span><Button type="text" icon={<ReloadOutlined />} aria-label="Refresh attendance" title="Refresh attendance" onClick={() => void refreshToday()} loading={loading} disabled={submitting} /></div>
      </div>
      <div className="ess-punch-workday">
        <div className="ess-punch-clock"><span className="ess-punch-overline">INDIA STANDARD TIME</span><strong>{currentTime}</strong><span>{awaiting ? 'Your request is with your approver.' : completed ? 'You’re all done for this workday.' : checkedIn ? 'Your attendance is in progress.' : 'Ready when you are. Have a great day.'}</span></div>
        <div className="ess-punch-timings"><div><span><LoginOutlined />Punch In</span><b>{displayTime(today?.checkInTime)}</b></div><div><span><LogoutOutlined />Punch Out</span><b>{displayTime(today?.checkOutTime)}</b></div></div>
        <div className="ess-punch-action"><Button type="primary" size="large" className={checkedIn ? 'is-checkout' : ''} icon={completed ? <CheckCircleFilled /> : checkedIn ? <LogoutOutlined /> : <LoginOutlined />} disabled={disablePunch} onClick={openPunch}>{buttonLabel}{ready && <ArrowRightOutlined />}</Button><span><SafetyCertificateOutlined /> Location & camera verification</span></div>
      </div>
      </>}
      {!online && <Alert type="warning" showIcon message={t('You are offline. Reconnect to mark attendance; punches are not queued offline.', 'आप ऑफ़लाइन हैं। उपस्थिति दर्ज करने के लिए इंटरनेट से जुड़ें।')} />}
      {error && <Alert type="error" showIcon message={error} />}{success && !peopleHub && <Alert type="success" showIcon message={success} />}
      {pendingRetry && !open && <Alert type="warning" showIcon message={t('The last submission was not confirmed. Retry the pending punch to check its result without creating a duplicate.', 'पिछला पंच कन्फ़र्म नहीं हुआ। उसी पंच का नतीजा देखने के लिए दोबारा कोशिश करें।')} />}
      {today && !ready && !pendingRetry && <p className="ess-punch-note">{awaiting
        ? t('An attendance request is waiting for approval.', 'उपस्थिति अनुरोध की मंज़ूरी बाकी है।')
        : correction ? t('Use attendance regularization to submit corrected times to your reporting manager.', 'सही पंच समय अपने रिपोर्टिंग मैनेजर को भेजने के लिए उपस्थिति सुधार का अनुरोध करें।')
        : completed ? t('Punch In and Punch Out are complete for this attendance date.', 'इस तारीख का पंच इन और पंच आउट पूरा हो गया।')
        : t('Attendance is unavailable for punching. Contact HR if a correction is needed.', 'पंच उपलब्ध नहीं है। सुधार के लिए HR से संपर्क करें।')}</p>}
      <div className="ess-punch-location-strip">
        <EnvironmentOutlined />
        <span>{lastLocation ? <>{t('Latest location saved', 'नई लोकेशन दर्ज है')} <a href={mapsLocationUrl(lastLocation)} target="_blank" rel="noopener noreferrer">{t('View on map', 'मैप पर देखें')} <ArrowRightOutlined /></a></>
          : t('Your location is captured when you punch.', 'आपके पंच करते समय लोकेशन दर्ज होती है।')}</span>
        <span className={`ess-punch-connection ${online ? '' : 'is-offline'}`}><i />{online ? t('Online', 'ऑनलाइन') : t('Offline', 'ऑफ़लाइन')}</span>
      </div>
      {!!punches.length && <details className="ess-punch-saved">
        <summary>{t('Saved punches and locations', 'दर्ज पंच और लोकेशन')} ({punches.length})</summary>
        <ul>{punches.map(punch => <li key={punch.id}>
          <span className={`ess-punch-log-icon ${punch.action === 'CheckOut' ? 'is-out' : ''}`}>{punch.action === 'CheckIn' ? <LoginOutlined /> : <LogoutOutlined />}</span>
          <span><b>{punch.action === 'CheckIn' ? punchInLabel : punchOutLabel}</b><time>{attendanceClock(punch.capturedAt)}</time></span>
          {validMapLocation(punch) ? <a href={mapsLocationUrl(punch)} target="_blank" rel="noopener noreferrer"><EnvironmentOutlined /> {t('View saved location', 'दर्ज लोकेशन देखें')} <small>{t('Accuracy', 'सटीकता')} {punch.accuracyMeters} m</small></a>
            : <span>{t('Location not available', 'लोकेशन उपलब्ध नहीं')}</span>}
        </li>)}</ul>
      </details>}
      {logError && <p className="ess-punch-note" role="status">{logError}</p>}
    </section>
    <Drawer title={<span className="ess-punch-drawer-title">{action === 'CheckIn' ? <LoginOutlined /> : <LogoutOutlined />}{action === 'CheckIn' ? t('Punch In attendance', 'उपस्थिति पंच इन') : t('Punch Out attendance', 'उपस्थिति पंच आउट')}</span>}
      open={open} width="min(500px, 100vw)" className="ess-punch-drawer"
      rootClassName={peopleHub ? 'ess-peoplehub-punch-overlay peoplehub-motion-overlay' : undefined}
      afterOpenChange={peopleHub ? setProofPanelVisible : undefined} closable={!submitting} maskClosable={!submitting} onClose={closeProof}
      footer={<div className="ess-punch-footer">
        <Button onClick={closeProof} disabled={submitting}>{t('Cancel', 'रद्द करें')}</Button>
        <Button type="primary" icon={<CheckCircleFilled />} onClick={event => void submit(event.currentTarget)} loading={submitting} disabled={!online || !photo || locating || retryAfter > 0 || needsReason && !reason.trim()}>
          {retryAfter > 0 ? t(`Retry in ${retryAfter}s`, `${retryAfter} सेकंड में दोबारा कोशिश करें`)
            : pendingRetry ? t('Retry same punch', 'उसी पंच के लिए दोबारा कोशिश करें') : t('Confirm attendance', 'उपस्थिति कन्फ़र्म करें')}
        </Button>
      </div>}>
      <div className="ess-punch-intro">
        <span className="ess-punch-overline">{t('A QUICK, SECURE CHECK', 'त्वरित और सुरक्षित जाँच')}</span>
        <h3>{t('Let’s record your attendance', 'अपनी उपस्थिति दर्ज करें')}</h3>
        <p>{t('Capture your location and take a picture to confirm your punch.', 'पंच कन्फ़र्म करने के लिए अपनी लोकेशन और फ़ोटो दर्ज करें।')}</p>
      </div>
      {proofError && <Alert type="error" showIcon message={proofError} />}
      {pendingRetry && <Alert type="warning" showIcon message={t('This retries the previous submission with the same request ID and captured location. Take a new camera picture to continue.', 'पिछला पंच उसी अनुरोध ID और दर्ज लोकेशन के साथ दोबारा भेजा जाएगा। आगे बढ़ने के लिए नई फ़ोटो लें।')} />}
      <section className="ess-punch-step">
        <div className="ess-punch-step-head">
          <span className={`ess-punch-step-number ${location ? 'is-done' : ''}`}>{location ? <CheckCircleFilled /> : '1'}</span>
          <div><h3>{t('Capture location', 'लोकेशन दर्ज करें')}</h3><p>{t('Current location from your device', 'आपके डिवाइस की मौजूदा लोकेशन')}</p></div>
          {location && <span className={`ess-punch-verified ${approximateLocation ? 'is-approximate' : ''}`}>{approximateLocation ? t('Approximate', 'अनुमानित') : t('Captured', 'दर्ज हो गई')}</span>}
        </div>
        <div className={`ess-punch-gps ${approximateLocation ? 'is-approximate' : location ? 'is-ready' : ''}`}>
          <EnvironmentOutlined />
          <div>
            <b>{location ? t('Location captured', 'लोकेशन दर्ज हो गई') : locating ? t('Finding your location…', 'लोकेशन खोज रहे हैं…') : t('Location required', 'लोकेशन ज़रूरी है')}</b>
            <span>{location ? t(`GPS accuracy: ${location.accuracyMeters} m`, `GPS सटीकता: ${location.accuracyMeters} मीटर`) : t('Allow location access in your browser.', 'ब्राउज़र में लोकेशन की अनुमति दें।')}</span>
          </div>
          <Button type="text" size="small" aria-label={location ? t('Refresh GPS', 'GPS रीफ़्रेश करें') : t('Get GPS location', 'GPS लोकेशन लें')}
            loading={locating} disabled={submitting || pendingRetry} onClick={() => void refreshLocation()} icon={<ReloadOutlined />} />
        </div>
        {approximateLocation && <p className="ess-punch-note">{t('This is an approximate reading. A configured geofence may require a more accurate location.', 'यह अनुमानित लोकेशन है। जियोफ़ेंस के लिए ज़्यादा सटीक लोकेशन की ज़रूरत हो सकती है।')}</p>}
      </section>
      <section className="ess-punch-step">
        <div className="ess-punch-step-head">
          <span className={`ess-punch-step-number ${photo ? 'is-done' : ''}`}>{photo ? <CheckCircleFilled /> : '2'}</span>
          <div><h3>{t('Camera picture', 'कैमरे की फ़ोटो')}</h3><p>{t('A fresh picture for this punch', 'इस पंच के लिए नई फ़ोटो')}</p></div>
          {photo && <span className="ess-punch-verified">{t('Ready', 'तैयार')}</span>}
        </div>
        <div className="ess-punch-camera">
          {!photo && !cameraRunning && !cameraStarting && <div className="ess-punch-camera-placeholder"><CameraOutlined /><b>{t('A quick camera check', 'कैमरा जाँच')}</b><span>{t('Keep your face in the frame', 'चेहरे को फ़्रेम में रखें')}</span></div>}
          {photo && <img src={photo} alt={t('Captured camera preview', 'ली गई फ़ोटो')} />}
          <video ref={video} autoPlay muted playsInline aria-label={t('Live camera preview', 'लाइव कैमरा प्रीव्यू')} hidden={!cameraRunning && !cameraStarting} onLoadedData={() => setCameraReady(!!video.current && video.current.readyState >= 2 && video.current.videoWidth > 0)} />
        </div>
        <Space wrap className="ess-punch-camera-actions">
          <Button icon={<CameraOutlined />} onClick={() => void startCamera()} loading={cameraStarting} disabled={submitting}>{photo ? t('Retake photo', 'फ़ोटो फिर से लें') : t('Open camera', 'कैमरा खोलें')}</Button>
          {cameraRunning && <Button type="primary" onClick={capturePhoto} disabled={!cameraReady || submitting}>{t('Capture photo', 'फ़ोटो लें')}</Button>}
        </Space>
        <p className="ess-punch-note"><LockOutlined /> {t('Your camera preview is cleared when you close this window.', 'विंडो बंद करते ही कैमरा प्रीव्यू हट जाता है।')}</p>
      </section>
      {needsReason && <label className="ess-punch-input"><span>{t('Reason for this punch', 'इस पंच का कारण')}</span><Input.TextArea aria-label={t('Punch reason', 'पंच का कारण')} maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} disabled={submitting} /></label>}
      <p className="ess-punch-note"><LockOutlined /> {t('Your current employee login session confirms this punch.', 'इस पंच की पुष्टि आपके मौजूदा कर्मचारी लॉगिन से होती है।')}</p>
    </Drawer>
    {peopleHub && <Modal
      open={!!success && !proofPanelVisible}
      centered
      width={380}
      title={action === 'CheckIn' ? t('Punch In saved', 'पंच इन दर्ज हो गया') : t('Punch Out saved', 'पंच आउट दर्ज हो गया')}
      rootClassName="ess-peoplehub-punch-overlay ess-peoplehub-punch-success peoplehub-motion-overlay"
      onCancel={() => setSuccess('')}
      footer={<Button type="primary" onClick={() => setSuccess('')}>{t('Done', 'हो गया')}</Button>}
    >
      <span className="ess-peoplehub-punch-celebration" aria-hidden="true">{action === 'CheckIn' ? '🎉' : '🌙'}</span>
      <p>{success}</p>
    </Modal>}
  </>
}

type PeopleHubPunchHeroProps = {
  today: PunchWorkspaceToday | null
  punches: SavedAttendancePunch[]
  buttonLabel: string
  stateLabel?: string
  dateLabel: string
  checkInLabel: string
  checkOutLabel: string
  checkedIn: boolean
  loading: boolean
  submitting: boolean
  disabled: boolean
  onPunch: () => void
  onRefresh: () => void
}

const recordedCheckInDecisions = new Set(['Accepted', 'AcceptedWithReason', 'SubmittedWithReason', 'AwaitingCheckOut', 'AwaitingManager', 'ManagerRejected', 'ManagerSentBack'])
const dayMilliseconds = 24 * 60 * 60 * 1000

function shiftTime(date: string, time?: string | null) {
  if (!time || !/^\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(time)) return NaN
  return Date.parse(`${date.slice(0, 10)}T${time.slice(0, 8)}+05:30`)
}

function elapsedLabel(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  return [Math.floor(seconds / 3600), Math.floor(seconds % 3600 / 60), seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':')
}

function PeopleHubPunchHero({ today, punches, buttonLabel, stateLabel, dateLabel, checkInLabel, checkOutLabel, checkedIn, loading, submitting, disabled, onPunch, onRefresh }: PeopleHubPunchHeroProps) {
  const { t } = usePeopleHub()
  const [now, setNow] = useState(Date.now)
  const date = today?.attendanceDate || ''
  const shiftStart = shiftTime(date, today?.shiftCheckInTime)
  const sameDayEnd = shiftTime(date, today?.shiftCheckOutTime)
  const shiftEnd = sameDayEnd < shiftStart ? sameDayEnd + dayMilliseconds : sameDayEnd
  const hasShift = Number.isFinite(shiftStart) && shiftEnd > shiftStart
  const showShift = hasShift && (!today?.checkOutTime || checkedIn)
  const openPunch = checkedIn ? punches.findLast(punch => punch.action === 'CheckIn' && recordedCheckInDecisions.has(punch.decision)) : undefined
  const savedCheckIn = shiftTime(date, today?.checkInTime)
  const datedCheckIn = hasShift && shiftEnd !== sameDayEnd && savedCheckIn <= sameDayEnd ? savedCheckIn + dayMilliseconds : savedCheckIn
  const activeSince = checkedIn ? openPunch ? Date.parse(openPunch.capturedAt) : datedCheckIn : NaN
  const activeElapsed = Number.isFinite(activeSince)
  const recordedHours = today?.totalHours ?? NaN
  const elapsed = activeElapsed ? Math.max(0, now - activeSince) : Math.round(recordedHours * 3600000)
  const shiftProgress = hasShift && Number.isFinite(elapsed) ? Math.min(100, Math.max(0, elapsed / (shiftEnd - shiftStart) * 100)) : 0
  const remainingMinutes = Math.max(0, Math.ceil((shiftEnd - now) / 60000))
  const shiftEndLabel = today?.shiftCheckOutTime ? attendanceClock(`2000-01-01T${today.shiftCheckOutTime}`) : ''
  const punchTitle = buttonLabel === t('Punch In', 'पंच इन') ? <>{t('Punch', 'पंच')}<br />{t('In', 'इन')}</>
    : buttonLabel === t('Punch Out', 'पंच आउट') ? <>{t('Punch', 'पंच')}<br />{t('Out', 'आउट')}</> : buttonLabel
  useEffect(() => {
    if (!activeElapsed && !showShift) return
    const timer = window.setInterval(() => setNow(Date.now()), activeElapsed ? 1000 : 15000)
    return () => window.clearInterval(timer)
  }, [activeElapsed, showShift])

  return <div className="ess-peoplehub-punch-hero">
    <div className="ess-peoplehub-punch-ring">
      <svg viewBox="0 0 260 260" aria-hidden="true">
        <circle cx="130" cy="130" r="118" stroke="#F3ECE2" strokeWidth="16" fill="none" />
        <circle cx="130" cy="130" r="118" stroke={shiftProgress >= 100 ? '#8b5cf6' : '#3ddc97'} strokeWidth="16" fill="none" strokeLinecap="round" pathLength="100" strokeDasharray="100" strokeDashoffset={100 - shiftProgress} transform="rotate(-90 130 130)" />
      </svg>
      <button type="button" className={`ess-peoplehub-punch-button${checkedIn ? ' is-checkout' : ''}`} disabled={disabled} onClick={onPunch} aria-label={buttonLabel}>
        <span>{punchTitle}</span>
      </button>
    </div>
    <div className="ess-peoplehub-punch-content">
      <div className="ess-peoplehub-punch-meta">
        <span>{dateLabel}</span>
        <Button type="text" icon={<ReloadOutlined />} aria-label={t('Refresh attendance', 'उपस्थिति रीफ़्रेश करें')} onClick={onRefresh} loading={loading} disabled={submitting} />
      </div>
      <span className="ess-peoplehub-punch-caption">{activeElapsed ? t('Current punch session', 'मौजूदा पंच का समय') : t('Hours recorded today', 'आज दर्ज किए गए घंटे')}</span>
      <strong className="ess-peoplehub-punch-elapsed">{Number.isFinite(elapsed) ? elapsedLabel(elapsed) : '—'}</strong>
      <span className="ess-peoplehub-punch-status" role="status">{stateLabel}</span>
      <div className="ess-peoplehub-punch-times">
        {showShift && <div className="ess-peoplehub-punch-shift">
          <span><ClockCircleOutlined /> {remainingMinutes > 0 ? t('Shift ends in', 'शिफ़्ट खत्म होने में') : t('Scheduled shift ended', 'शिफ़्ट का समय पूरा हुआ')}</span>
          {remainingMinutes > 0 && <strong>{Math.floor(remainingMinutes / 60)}{t('h', ' घंटे')} {String(remainingMinutes % 60).padStart(2, '0')}{t('m', ' मिनट')}</strong>}
          <small>{t('Scheduled end', 'शिफ़्ट खत्म होने का समय')} {shiftEndLabel}{shiftEnd !== sameDayEnd ? t(' (next day)', ' (अगले दिन)') : ''}</small>
        </div>}
        <div className="ess-peoplehub-punch-recent">
          <span><LoginOutlined /> {t('In', 'इन')} <b>{checkInLabel}</b></span>
          <span><LogoutOutlined /> {t('Out', 'आउट')} <b>{checkOutLabel}</b></span>
        </div>
      </div>
      <small className="ess-peoplehub-punch-verification"><SafetyCertificateOutlined /> {t('Location & camera verification', 'लोकेशन और कैमरा सत्यापन')}</small>
    </div>
  </div>
}
