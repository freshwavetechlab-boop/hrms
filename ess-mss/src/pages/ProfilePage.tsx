import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AppstoreOutlined, BankOutlined, ClockCircleOutlined, EditOutlined, FileTextOutlined, HomeOutlined, IdcardOutlined, LockOutlined, ReloadOutlined, SaveOutlined, SendOutlined, UndoOutlined, UserOutlined } from '@ant-design/icons'
import type { LoadState, ProfileData, SaveProfileData, User } from '../types'
import { essApi } from '../services/essApi'
import { showToast } from '../utils/ui'
import { ProfileAdditionalFields } from '../components/ProfileAdditionalFields'
import { ProfileDocuments } from '../components/ProfileDocuments'
import { AccountProfileAvatar } from '../components/AccountProfileAvatar'
import { usePeopleHubRewards } from '../peoplehub/PeopleHubRewards'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'
import '../ProfileWorkspace.css'
import '../peoplehub/PeopleHubProfile.css'

export function ProfilePage({ user }: { user: User }) {
  const { enabled, language, t } = usePeopleHub()
  const reward = usePeopleHubRewards()
  const [profile, setProfile] = useState<ProfileData | null>(null)
  const [form, setForm] = useState<SaveProfileData | null>(null)
  const [state, setState] = useState<LoadState>('loading')
  const [saving, setSaving] = useState(false)
  const [editReason, setEditReason] = useState('')
  const [requesting, setRequesting] = useState(false)
  const [documentsBusy, setDocumentsBusy] = useState(false)
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({})

  const load = useCallback(async () => {
    setState('loading')
    try {
      const data = await essApi.profile()
      setProfile(data)
      setForm(data ? toForm(data) : null)
      setState(data ? 'ready' : 'error')
    } catch {
      setState('error')
    }
  }, [])
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0)
    return () => window.clearTimeout(timer)
  }, [load, user.email])
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('ess:page-title', { detail: { section: t('Home', 'होम'), title: t('My profile', 'मेरी प्रोफ़ाइल') } }))
  }, [t])

  useEffect(() => {
    if (profile?.editStatus !== 'Pending approval') return
    const refresh = () => { if (!document.hidden) void essApi.profile().then(data => { setProfile(data); if (data) setForm(toForm(data)) }).catch(() => {}) }
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [profile?.editStatus])
  const requestEdit = async (source: HTMLElement) => {
    if (!editReason.trim()) return showToast(t('Please enter why you need to edit your profile.', 'बताएँ कि आपको प्रोफ़ाइल में बदलाव क्यों करना है।'), 'error')
    setRequesting(true)
    try {
      setProfile(await essApi.requestProfileEdit(editReason.trim()))
      reward('submission', source)
      setEditReason('')
      showToast(t('Edit request sent to your approver.', 'बदलाव का अनुरोध अनुमोदक को भेज दिया गया।'), 'success')
    }
    catch (error) { showToast(error instanceof Error ? error.message : t('Unable to request edit access.', 'बदलाव की अनुमति का अनुरोध नहीं भेज सके।'), 'error') }
    finally { setRequesting(false) }
  }
  const set = <K extends keyof SaveProfileData>(key: K, value: SaveProfileData[K]) => setForm(current => current ? { ...current, [key]: value } : current)
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!form || !profile?.canEdit || documentsBusy || saving) return
    setSaving(true)
    try {
      const saved = await essApi.saveProfile(form)
      setProfile(saved)
      setForm(toForm(saved))
      showToast(t('Profile saved. Editing is now locked; request approval for any further changes.', 'प्रोफ़ाइल सेव हुई। फिर से बदलाव के लिए स्वीकृति माँगें।'), 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : t('Unable to update profile.', 'प्रोफ़ाइल सेव नहीं हो सकी।'), 'error')
    } finally {
      setSaving(false)
    }
  }

  if (state === 'loading') return <section className="feature-page profile-workspace-state"><div className="empty-work"><span>{t('Loading your profile...', 'प्रोफ़ाइल लोड हो रही है…')}</span></div></section>
  if (state === 'error' || !profile || !form) return <section className="feature-page profile-workspace-state"><div className="empty-work"><b>{t('Profile is unavailable.', 'प्रोफ़ाइल उपलब्ध नहीं है।')}</b><span>{t('Your account may not yet be linked to an active employee record. Contact HR for assistance.', 'आपका खाता शायद किसी सक्रिय कर्मचारी रिकॉर्ड से जुड़ा नहीं है। HR से संपर्क करें।')}</span></div></section>
  const notAssigned = t('Not assigned', 'आवंटित नहीं')
  const fields = [
    [t('Department', 'विभाग'), profile.department || notAssigned, '💼'],
    [t('Work location', 'कार्यस्थल'), profile.workLocation || notAssigned, '📍'],
    [t('Attendance office', 'उपस्थिति कार्यालय'), profile.attendanceOffice || t('Not configured', 'सेट नहीं है'), '🏢'],
    [t('Joining date', 'कार्यग्रहण की तारीख'), profile.dateOfJoining ? new Date(profile.dateOfJoining).toLocaleDateString(language === 'hi' ? 'hi-IN' : 'en-IN') : t('Not available', 'उपलब्ध नहीं'), '📅'],
    [t('Reporting manager', 'रिपोर्टिंग मैनेजर'), profile.reportingManager.trim() || notAssigned, '👥'],
  ]
  const pendingApproval = profile.editStatus === 'Pending approval'
  const personName = `${profile.firstName} ${profile.lastName}`.trim()
  const jumpToSection = (section: string) => sectionRefs.current[section]?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' })
  return <form className={`profile-page profile-edit-page ess-profile-workspace${enabled ? ' ph-profile' : ''}`} onSubmit={save}>
    <section className="profile-overview" aria-label={t('Employment details', 'रोज़गार की जानकारी')}>
      <div className="profile-head">
      <AccountProfileAvatar personName={personName} profileHasPhoto={profile.hasPhoto} size={48} />
      <div><h3>{personName}</h3><p>{profile.employeeCode} / {profile.designation || t('Employee', 'कर्मचारी')}</p></div>
      <small className={profile.canEdit ? 'profile-edit-badge on' : 'profile-edit-badge'}>{profile.canEdit ? t('One save available', 'एक बार सेव कर सकते हैं') : pendingApproval ? t('Pending approval', 'स्वीकृति लंबित') : profile.editStatus === 'Locked' || !profile.editStatus ? t('Locked', 'लॉक है') : profile.editStatus}</small>
      </div>
      <div className="profile-grid readonly">{fields.map(([label, value, icon]) => <div key={label}>{enabled && <i className="ph-profile-fact-icon" aria-hidden="true">{icon}</i>}<span>{label}</span><b>{value}</b></div>)}</div>
    </section>
    <section className={`profile-form-section profile-edit-access ${profile.canEdit ? 'can-edit' : pendingApproval ? 'pending' : ''}`} aria-labelledby="profile-edit-access-title">
      <div className="profile-access-summary">
        <span className="profile-access-icon" aria-hidden="true">{profile.canEdit ? <EditOutlined /> : pendingApproval ? <ClockCircleOutlined /> : <LockOutlined />}</span>
        <div><h4 id="profile-edit-access-title">{profile.canEdit ? t('Editing available', 'बदलाव कर सकते हैं') : pendingApproval ? t('Awaiting approval', 'स्वीकृति का इंतज़ार') : t('Profile locked', 'प्रोफ़ाइल लॉक है')}</h4><p>{profile.canEdit ? t('Complete your details and upload the required documents before saving. One successful save locks editing again.', 'सेव करने से पहले विवरण भरें और ज़रूरी दस्तावेज़ अपलोड करें। एक बार सेव होने पर बदलाव फिर लॉक हो जाएँगे।') : pendingApproval ? t('Your edit request is pending approval. This page checks the status automatically.', 'बदलाव का अनुरोध स्वीकृति के इंतज़ार में है। यह पेज अपने आप स्थिति जाँचता है।') : t('Your profile is locked. Request edit access for one more save.', 'आपकी प्रोफ़ाइल लॉक है। एक बार फिर सेव करने के लिए बदलाव की अनुमति माँगें।')}</p></div>
        {!profile.canEdit && <button type="button" className="secondary" onClick={() => void load()}><ReloadOutlined /> {t('Refresh edit status', 'स्थिति रीफ़्रेश करें')}</button>}
      </div>
      {profile.canRequestEdit && <div className="profile-edit-request"><label><span>{t('Reason for editing', 'बदलाव का कारण')}</span><textarea aria-label={t('Reason for editing', 'बदलाव का कारण')} rows={2} maxLength={1000} placeholder={t('Describe the details you need to update', 'बताएँ कौन-सी जानकारी बदलनी है')} value={editReason} onChange={event => setEditReason(event.target.value)} /></label><button type="button" disabled={requesting || !editReason.trim()} onClick={event => void requestEdit(event.currentTarget)}><SendOutlined />{requesting ? t('Requesting...', 'अनुरोध भेज रहे हैं…') : t('Request edit access', 'बदलाव की अनुमति माँगें')}</button></div>}
    </section>
    <nav className="profile-section-nav" aria-label={t('Profile sections', 'प्रोफ़ाइल के अनुभाग')}>
      <span>{t('Jump to', 'सीधे जाएँ')}</span>
      <button type="button" onClick={() => jumpToSection('contact')}><UserOutlined /> {t('Contact', 'संपर्क')}</button>
      <button type="button" onClick={() => jumpToSection('identity')}><IdcardOutlined /> {t('Identity', 'पहचान')}</button>
      <button type="button" onClick={() => jumpToSection('address')}><HomeOutlined /> {t('Address', 'पता')}</button>
      <button type="button" onClick={() => jumpToSection('bank')}><BankOutlined /> {t('Bank', 'बैंक')}</button>
      {Boolean(profile.additionalInformation?.fields.length) && <button type="button" onClick={() => jumpToSection('additional')}><AppstoreOutlined /> {t('Additional information', 'अतिरिक्त जानकारी')}</button>}
      {user.employeeId && <button type="button" className="profile-jump-documents" onClick={() => jumpToSection('documents')}><FileTextOutlined /> {t('Documents', 'दस्तावेज़')}</button>}
    </nav>
    <fieldset disabled={!profile.canEdit || saving} className="profile-edit-fields">
      <section className="profile-form-section profile-section-anchor" ref={element => { sectionRefs.current.contact = element }} aria-labelledby="profile-contact-title"><h4 id="profile-contact-title"><UserOutlined /> {t('Basic and contact details', 'बुनियादी और संपर्क विवरण')}</h4><div className="travel-form-grid profile-form-grid">
        <label><span>{t('First name', 'पहला नाम')}</span><input value={form.firstName} onChange={event => set('firstName', event.target.value)} /></label>
        <label><span>{t('Last name', 'अंतिम नाम')}</span><input value={form.lastName} onChange={event => set('lastName', event.target.value)} /></label>
        <label><span>{t('Gender', 'लिंग')}</span><select value={form.gender} onChange={event => set('gender', event.target.value)}><option value="">{t('Select', 'चुनें')}</option>{form.gender && !['Male', 'Female', 'Other'].includes(form.gender) && <option value={form.gender}>{form.gender}</option>}<option value="Male">{t('Male', 'पुरुष')}</option><option value="Female">{t('Female', 'महिला')}</option><option value="Other">{t('Other', 'अन्य')}</option></select></label>
        <label><span>{t('Work email', 'कार्य ईमेल')}</span><input type="email" value={form.workEmail} onChange={event => set('workEmail', event.target.value)} /></label>
        <label><span>{t('Date of birth', 'जन्म तिथि')}</span><input type="date" value={dateInput(form.dateOfBirth)} onChange={event => set('dateOfBirth', event.target.value)} /></label>
        <label><span>{t('Mobile', 'मोबाइल')}</span><input value={form.mobile} onChange={event => set('mobile', event.target.value)} /></label>
      </div></section>
      <section className="profile-form-section profile-section-anchor" ref={element => { sectionRefs.current.identity = element }} aria-labelledby="profile-identity-title"><h4 id="profile-identity-title"><IdcardOutlined /> {t('Identity and statutory details', 'पहचान और वैधानिक विवरण')}</h4><div className="travel-form-grid profile-form-grid">
        <label><span>PAN</span><input value={form.panNumber} onChange={event => set('panNumber', event.target.value)} /></label>
        <label><span>{t('Aadhaar', 'आधार')}</span><input inputMode="numeric" value={form.aadhaarNumber} onChange={event => set('aadhaarNumber', event.target.value)} /></label>
        <label><span id="profile-uan-label">UAN</span><input inputMode="numeric" maxLength={12} aria-labelledby="profile-uan-label" aria-describedby="profile-uan-help" value={form.uanNumber} onChange={event => set('uanNumber', event.target.value)} /><small id="profile-uan-help">{t('12 digits, if allotted. Check your EPFO record before saving.', 'आवंटित होने पर 12 अंक भरें। सेव करने से पहले अपना EPFO रिकॉर्ड जाँचें।')}</small></label>
        <label><span id="profile-esic-label">{t('ESIC number', 'ESIC नंबर')}</span><input inputMode="numeric" maxLength={10} aria-labelledby="profile-esic-label" aria-describedby="profile-esic-help" value={form.esicNumber} onChange={event => set('esicNumber', event.target.value)} /><small id="profile-esic-help">{t('10 digits, if allotted.', 'आवंटित होने पर 10 अंक भरें।')}</small></label>
      </div></section>
      <section className="profile-form-section profile-section-anchor" ref={element => { sectionRefs.current.address = element }} aria-labelledby="profile-address-title"><h4 id="profile-address-title"><HomeOutlined /> {t('Address', 'पता')}</h4><div className="travel-form-grid profile-form-grid profile-address-grid">
        <label className="wide"><span>{t('Current address', 'वर्तमान पता')}</span><textarea value={form.address} onChange={event => set('address', event.target.value)} /></label>
        <label className="wide"><span>{t('Correspondence address', 'पत्राचार का पता')}</span><textarea value={form.correspondenceAddress} onChange={event => set('correspondenceAddress', event.target.value)} /></label>
        <label className="wide"><span>{t('Permanent address', 'स्थायी पता')}</span><textarea value={form.permanentAddress} onChange={event => set('permanentAddress', event.target.value)} /></label>
        <label><span>{t('City', 'शहर')}</span><input value={form.city} onChange={event => set('city', event.target.value)} /></label>
        <label><span>{t('District', 'ज़िला')}</span><input value={form.district} onChange={event => set('district', event.target.value)} /></label>
        <label><span>{t('State', 'राज्य')}</span><input value={form.state} onChange={event => set('state', event.target.value)} /></label>
      </div></section>
      <section className="profile-form-section profile-section-anchor" ref={element => { sectionRefs.current.bank = element }} aria-labelledby="profile-bank-title"><h4 id="profile-bank-title"><BankOutlined /> {t('Bank details', 'बैंक विवरण')}</h4><div className="travel-form-grid profile-form-grid">
        <label><span>{t('Bank name', 'बैंक का नाम')}</span><input value={form.bankName} onChange={event => set('bankName', event.target.value)} /></label>
        <label><span>{t('Account number', 'खाता संख्या')}</span><input value={form.bankAccountNo} onChange={event => set('bankAccountNo', event.target.value)} /></label>
        <label><span>IFSC</span><input value={form.ifscCode} onChange={event => set('ifscCode', event.target.value)} /></label>
        <label><span>{t('Payment mode', 'भुगतान का तरीका')}</span><select value={form.paymentMode} onChange={event => set('paymentMode', event.target.value)}><option value="">{t('Select', 'चुनें')}</option><option value="Bank Transfer">{t('Bank Transfer', 'बैंक ट्रांसफ़र')}</option><option value="Cheque">{t('Cheque', 'चेक')}</option><option value="Cash">{t('Cash', 'नकद')}</option></select></label>
      </div></section>
      {Boolean(profile.additionalInformation?.fields.length) && <div className="profile-section-anchor profile-additional-group" ref={element => { sectionRefs.current.additional = element }}><ProfileAdditionalFields translate={t} information={profile.additionalInformation} employeeId={user.employeeId!} clientId={profile.clientId} values={form.additionalFields} onChange={(code, value) => set('additionalFields', [...form.additionalFields.filter(field => field.code !== code), { code, value }])} /></div>}
    </fieldset>
    {user.employeeId && <div className="profile-section-anchor profile-document-group" ref={element => { sectionRefs.current.documents = element }}><ProfileDocuments translate={t} employeeId={user.employeeId} clientId={profile.clientId} canEdit={profile.canEdit && !saving} onBusyChange={setDocumentsBusy} /></div>}
    {profile.canEdit && <div className="profile-actions"><span><LockOutlined /> {t('One successful save locks editing again.', 'एक बार सेव करने के बाद बदलाव फिर लॉक हो जाएँगे।')}</span><div><button type="button" className="secondary" disabled={saving} onClick={() => setForm(toForm(profile))}><UndoOutlined /> {t('Reset', 'रीसेट करें')}</button><button disabled={saving || documentsBusy}><SaveOutlined />{saving ? t('Saving...', 'सेव कर रहे हैं…') : t('Save profile and lock editing', 'प्रोफ़ाइल सेव और लॉक करें')}</button></div></div>}
  </form>
}

function toForm(profile: ProfileData): SaveProfileData {
  return {
    additionalFields: Object.entries(Object.values(profile.additionalInformation?.values || {})[0] || {}).map(([code, value]) => ({ code, value })),
    firstName: profile.firstName || '',
    lastName: profile.lastName || '',
    gender: profile.gender || '',
    workEmail: profile.workEmail || '',
    dateOfBirth: dateInput(profile.dateOfBirth),
    mobile: profile.mobile || '',
    panNumber: profile.panNumber || '',
    aadhaarNumber: profile.aadhaarNumber || '',
    uanNumber: profile.uanNumber || '',
    esicNumber: profile.esicNumber || '',
    address: profile.address || '',
    correspondenceAddress: profile.correspondenceAddress || '',
    permanentAddress: profile.permanentAddress || '',
    city: profile.city || '',
    district: profile.district || '',
    state: profile.state || '',
    bankName: profile.bankName || '',
    bankAccountNo: profile.bankAccountNo || '',
    ifscCode: profile.ifscCode || '',
    paymentMode: profile.paymentMode || '',
  }
}

function dateInput(value: string) {
  return value ? String(value).slice(0, 10) : ''
}
