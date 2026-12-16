import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'antd/dist/reset.css'
import './index.css'
import App from './App.tsx'

const isCandidateJoining = window.location.pathname.replace(/\/$/, '') === '/joining-documents'

function CandidateJoiningPage() {
  const recruitmentPortal = import.meta.env.VITE_RECRUITMENT_PORTAL_URL || (import.meta.env.DEV ? 'http://localhost:5173' : 'https://gad-hrms.frevo.co.in')
  const joiningFrame = new URL('/joining-offer', recruitmentPortal)
  const legacyOffer = new URLSearchParams(window.location.search).get('offer')
  if (legacyOffer && /^[a-f0-9]{64}$/.test(legacyOffer)) joiningFrame.searchParams.set('offer', legacyOffer)
  return <iframe title="Review your offer and upload joining documents" src={joiningFrame.toString()}
    referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
    style={{ position: 'fixed', inset: 0, border: 0, width: '100%', height: '100dvh', background: '#f5f7fa' }} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isCandidateJoining ? <CandidateJoiningPage /> : <App />}
  </StrictMode>,
)

if (!isCandidateJoining && 'serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js')
  })
}
