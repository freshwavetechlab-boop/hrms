import { usePeopleHub } from './PeopleHubLanguage'
import './PeopleHubRequest.css'

const statusLabels: Record<string, { hindi: string; tone?: 'approved' | 'rejected' | 'pending' }> = {
  approved: { hindi: 'स्वीकृत', tone: 'approved' },
  rejected: { hindi: 'अस्वीकृत', tone: 'rejected' },
  declined: { hindi: 'अस्वीकृत', tone: 'rejected' },
  pending: { hindi: 'लंबित', tone: 'pending' },
  'pending approval': { hindi: 'स्वीकृति बाकी', tone: 'pending' },
  'pending pi': { hindi: 'PI की स्वीकृति बाकी', tone: 'pending' },
  'pending project cell': { hindi: 'प्रोजेक्ट सेल की स्वीकृति बाकी', tone: 'pending' },
  submitted: { hindi: 'जमा किया गया', tone: 'pending' },
  'in review': { hindi: 'समीक्षा में', tone: 'pending' },
  'in progress': { hindi: 'प्रगति में', tone: 'pending' },
  'sent back': { hindi: 'वापस भेजा गया', tone: 'pending' },
  draft: { hindi: 'ड्राफ़्ट' },
  cancelled: { hindi: 'रद्द' },
  canceled: { hindi: 'रद्द' },
}
const expressions = { approved: '😊', rejected: '😞', pending: '😐' }

export function peopleHubStatusLabel(status: string, language: 'en' | 'hi') {
  return language === 'hi' ? statusLabels[status.trim().toLowerCase()]?.hindi ?? status : status
}

export function PeopleHubRequestStatus({ status, className, as: Element = 'span' }: {
  status: string
  className: string
  as?: 'span' | 'small'
}) {
  const { enabled, language } = usePeopleHub()
  if (!enabled) return <Element className={className}>{status}</Element>

  const key = status.trim().toLowerCase()
  const tone = statusLabels[key]?.tone ?? (key.startsWith('pending ') ? 'pending' : undefined)
  return <Element className={`${className} peoplehub-request-status`} data-tone={tone}>
    {tone && <span className="peoplehub-status-emoji" aria-hidden="true">{expressions[tone]}</span>}
    {peopleHubStatusLabel(status, language)}
  </Element>
}
