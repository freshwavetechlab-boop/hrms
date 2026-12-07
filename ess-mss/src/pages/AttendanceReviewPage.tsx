import { useState } from 'react'
import MssAttendanceManager from '../components/MssAttendanceManager'
import type { User } from '../types'
import { usePeopleHub } from '../peoplehub/PeopleHubLanguage'

export function AttendanceReviewPage({ user }: { user: User }) {
  const { t } = usePeopleHub()
  const clientId = user.clientId ?? 0
  const [notice, setNotice] = useState<{ message: string; type: string } | null>(null)

  if (!clientId) return <section className="mss-attendance-review"><div className="attendance-policy-empty"><h3>{t('Manager account mapping required', 'मैनेजर खाते को क्लाइंट से जोड़ें')}</h3><p>{t('Assign this MSS manager to a client before granting attendance management.', 'उपस्थिति प्रबंधन का अधिकार देने से पहले इस MSS मैनेजर को क्लाइंट सौंपें।')}</p></div></section>

  return <section className="mss-attendance-review payroll-attendance-page">
    {notice && <div className={`mss-attendance-notice ${notice.type}`} role="status">{notice.message}<button type="button" onClick={() => setNotice(null)}>{t('Dismiss', 'बंद करें')}</button></div>}
    <MssAttendanceManager clientId={clientId} onMessage={(message, type = 'success') => setNotice({ message, type })} />
  </section>
}
