import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import AuthGate from './components/AuthGate'
import AppGlobalLoader from './components/AppGlobalLoader'
import ToastProvider from './components/ToastProvider'
import PublicCandidateActionPage from './pages/PublicCandidateActionPage'
import PublicCareersPage from './pages/PublicCareersPage'
import SettingsApp from './SettingsApp'
import { lazy, Suspense } from 'react'
const InternalInterviewPage = lazy(() => import('./pages/InternalInterviewPage'))
const TestMeetingPage = lazy(() => import('./pages/TestMeetingPage'))
const InterviewGuestPage = lazy(() => import('./pages/InterviewGuestPage'))
const PublicJobsBoardPage = lazy(() => import('./pages/PublicJobsBoardPage'))
const JoiningOfferSignInPage = lazy(() => import('./pages/JoiningOfferSignInPage'))

export default function AppRoutes() {
  return <BrowserRouter>
    <ToastProvider>
      <AppGlobalLoader />
      <Routes>
        <Route path="/careers" element={<Suspense fallback={<p>Loading open opportunities…</p>}><PublicJobsBoardPage /></Suspense>} />
        <Route path="/careers/:slug" element={<PublicCareersPage />} />
        <Route path="/candidate-action/:token" element={<PublicCandidateActionPage />} />
        <Route path="/candidate-documents/:token" element={<Suspense fallback={null}><JoiningOfferSignInPage /></Suspense>} />
        <Route path="/joining-offer" element={<Suspense fallback={<p>Loading your offer…</p>}><JoiningOfferSignInPage /></Suspense>} />
        <Route path="/interview/:id" element={<Suspense fallback={<p>Loading secured interview…</p>}><InternalInterviewPage candidate /></Suspense>} />
        <Route path="/meeting/:id" element={<Suspense fallback={<p>Loading meeting…</p>}><TestMeetingPage /></Suspense>} />
        <Route path="/interview-guest/:id" element={<Suspense fallback={<p>Opening guest lobby…</p>}><InterviewGuestPage /></Suspense>} />
        <Route path="/recruitment/interview-session/:id" element={<AuthGate><Suspense fallback={<p>Loading secured interview…</p>}><InternalInterviewPage /></Suspense></AuthGate>} />
        <Route path="/*" element={<AuthGate><Routes><Route path="/" element={<Navigate to="/dashboard" replace />} /><Route path="/*" element={<SettingsApp />} /></Routes></AuthGate>} />
      </Routes>
    </ToastProvider>
  </BrowserRouter>
}
