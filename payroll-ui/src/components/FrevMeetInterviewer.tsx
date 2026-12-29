import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { RoomSpeaker } from './InterviewControls'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { InternalInterviewEvent, InternalInterviewView } from '../types/internalInterviews'
import type { InterviewSessionClient } from '../services/internalInterviewService'
import type { FrevMeetMedia } from '../services/frevMeetMedia'
import { interviewTurn, recordMeetingAnswer, type AnswerRecording } from '../services/frevMeetInterview'
import { CallIcon } from './InterviewControls'
import './FrevMeetInterviewer.css'

export type MeetInterview = {
  view: InternalInterviewView
  events: InternalInterviewEvent[]
  candidate: boolean
  client: InterviewSessionClient
  busy: boolean
  text: string
  onText: (text: string) => void
  submit: () => void
  retry: () => void
  takeControl?: () => void
}

type Props = MeetInterview & { media: FrevMeetMedia; muted: boolean; blocked: boolean }
type Phase = 'idle' | 'loading' | 'speaking' | 'listening' | 'transcribing'
const clock = (seconds: number) => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')

export default function FrevMeetInterviewer(props: Props) {
  const { view, candidate, events, muted, busy } = props
  const turn = interviewTurn(events)
  const { question, answer, timedOut, finished, failed } = turn
  const [listenNext, setListenNext] = useState(false)
  const [readAloud, setReadAloud] = useState(true)
  if (muted && listenNext) setListenNext(false)
  const active = question && !timedOut && !answer && !finished
  const progress = Math.min(turn.count, view.configuration.maxQuestions)
  const status = finished ? 'Questions complete' : !question ? 'Preparing your interview'
    : question.questionEventId ? 'Follow-up' : 'Question ' + progress
  return <aside className="fm-interviewer" aria-label="FrevoPilot · AI interviewer">
    <header>
      <span className="fm-pilot"><WorkspaceIcon icon="pilot" /></span>
      <div><strong>FrevoPilot · AI interviewer</strong><small>{view.configuration.language === 'hi' ? 'हिन्दी' : 'English'} · {clock(view.configuration.answerSeconds)} per answer</small></div>
      <b>{progress} / {view.configuration.maxQuestions}</b>
    </header>
    <progress value={progress} max={view.configuration.maxQuestions} aria-label="Main questions asked"/>
    <div className="fm-turn" key={question?.id}>
      <span className="fm-turn-label">{status}</span>
      <div aria-live="polite">
        {finished ? <p>Thank you. The panel can now continue or end the interview.</p>
          : question ? <h2 lang={view.configuration.language}>{question.text}</h2>
          : <p>{candidate ? 'Your first question will appear here.' : 'Waiting for the candidate to connect and the first question to arrive.'}</p>}
      </div>
      {candidate && active && <CandidateTurn key={String(view.speechEnabled)} {...props} question={question} listenNext={listenNext}
        listen={setListenNext} readAloud={readAloud} read={setReadAloud}/>}
      {!finished && !candidate && question && <div className="fm-panel-answer">
        <small>Candidate answer</small>
        <p>{answer?.text || (timedOut ? 'Answer time expired.' : 'Waiting for a submitted answer…')}</p>
      </div>}
      {candidate && !finished && failed && <p role="status">FrevoPilot paused. The panel can resume the interview.</p>}
      {!finished && !failed && (answer || timedOut) && <p className="fm-next-question" role="status">
        {answer ? 'Answer saved.' : 'Answer time expired.'} Preparing the next question…
      </p>}
      {!candidate && failed && <div role="alert">FrevoPilot paused. Retry or continue with the panel.
        <button className="fm-action" disabled={busy} onClick={props.retry}>Retry FrevoPilot</button></div>}
      {!candidate && props.takeControl && <button type="button" className="fm-action" disabled={busy} onClick={props.takeControl}>Resume human control</button>}
    </div>
  </aside>
}

type TurnProps = Props & {
  question: InternalInterviewEvent
  listenNext: boolean; listen: (on: boolean) => void
  readAloud: boolean; read: (on: boolean) => void
}

// Mounted only for a single unanswered AI turn. Losing the socket or panel
// control also disposes the turn, including work that completed out of order.
function CandidateTurn(props: TurnProps) {
  const { muted: speakerMuted, toggle: unmuteSpeaker } = useContext(RoomSpeaker)
  const { question, media, view, muted, text, client, blocked, busy, readAloud, onText } = props
  const speech = view.speechEnabled === true && view.transcriptionConsent
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState('')
  const [remaining, setRemaining] = useState(view.configuration.answerSeconds)
  const pending = useRef<AbortController | null>(null)
  const recording = useRef<AnswerRecording | null>(null)
  const cache = useRef<Blob | undefined>(undefined)
  const latest = useRef(props)
  const tried = useRef(false)
  useLayoutEffect(() => { latest.current = props })
  const cancel = () => {
    pending.current?.abort()
    recording.current?.cancel()
    recording.current = null
  }
  useLayoutEffect(() => () => { cancel(); tried.current = false }, [media, speech])
  const stopPlayback = () => { cancel(); setPhase('idle') }
  const stop = () => { stopPlayback(); props.listen(false) }
  const fail = (problem: unknown) => {
    stop()
    setError(problem instanceof Error ? problem.message : 'Audio unavailable. You can type your answer.')
  }
  const start = () => {
    const current = latest.current
    if (!speech || current.muted || current.text || current.busy || recording.current) return
    cancel()
    const request = pending.current = new AbortController()
    const seconds = view.configuration.answerSeconds
    setError('')
    try {
      recording.current = recordMeetingAnswer(media, seconds, async clip => {
        if (request.signal.aborted) return
        recording.current = null
        if (clip instanceof Error) return fail(clip)
        setPhase('transcribing')
        try {
          const draft = await client.transcribe(question.id, clip, request.signal)
          if (request.signal.aborted) return
          if (!draft.text?.trim()) throw new Error('No speech detected. Try again or type your answer.')
          if (!latest.current.text) onText(draft.text.trim())
          setPhase('idle')
        } catch (problem) { if (!request.signal.aborted) fail(problem) }
      })
      setRemaining(seconds)
      setPhase('listening')
    } catch (problem) { fail(problem) }
  }
  useEffect(() => {
    if (phase !== 'listening') return
    const end = Date.now() + view.configuration.answerSeconds * 1000
    const timer = window.setInterval(() => setRemaining(Math.max(0, Math.ceil((end - Date.now()) / 1000))), 500)
    return () => window.clearInterval(timer)
  }, [phase, view.configuration.answerSeconds])
  const play = async () => {
    if (!speech || recording.current) return
    cancel()
    tried.current = true
    const request = pending.current = new AbortController()
    request.signal.addEventListener('abort', () => {
      if (pending.current === request) setPhase(current => current === 'loading' || current === 'speaking' ? 'idle' : current)
    }, { once: true })
    setPhase('loading'); setError('')
    try {
      const clip = cache.current ?? await client.speak(question.id, AbortSignal.any([request.signal, AbortSignal.timeout(20000)]))
      if (request.signal.aborted) return
      cache.current = clip
      setPhase('speaking')
      await media.playQuestion(clip, request.signal)
      if (request.signal.aborted) return
      setPhase('idle')
      if (latest.current.listenNext) start()
    } catch (problem) {
      if (!request.signal.aborted) fail(problem instanceof DOMException && problem.name === 'TimeoutError'
        ? new Error('Voice is taking too long. Read the question or replay it.') : problem)
    }
  }
  const autoPlay = useEffectEvent(play)
  useEffect(() => {
    if (speech && readAloud && !speakerMuted && !blocked && !tried.current && !text && question.actor === 'ai-assistant') {
      const timer = window.setTimeout(() => void autoPlay(), 0)
      return () => window.clearTimeout(timer)
    }
  }, [speech, readAloud, speakerMuted, blocked, text, question.id, question.actor, media])
  const playing = phase === 'speaking' || phase === 'loading'
  useLayoutEffect(() => {
    if (speakerMuted && playing) pending.current?.abort()
  }, [speakerMuted, playing])
  const listening = phase === 'listening'
  const parsing = phase === 'transcribing'
  const state = playing ? phase === 'loading' ? 'Preparing voice…' : 'Asking question'
    : listening ? 'Listening · ' + clock(remaining) : parsing ? 'Transcribing…' : text ? 'Review your answer' : 'Your turn'
  return <>
    {speech && <div className="fm-voice-bar">
      <span role="status" className={'fm-voice-state ' + phase}>
        <span aria-hidden="true">{[1,2,3,4,5].map(i => <i key={i}/>)}</span>{state}
      </span>
      {speakerMuted && !listening && !parsing && <button type="button" onClick={unmuteSpeaker}>Unmute speaker</button>}
      {!speakerMuted && !listening && !parsing && <button type="button" onClick={() => {
        if (playing) stop()
        else { media.resume(); void play() }
      }}>{playing ? 'Stop' : 'Replay'}</button>}
      {(listening || parsing) && <button type="button" onClick={stop}>Cancel</button>}
    </div>}
    {error && <p role="alert">{error}</p>}
    {speech && <div className="fm-answer-prefs">
      <label><input type="checkbox" checked={readAloud} onChange={e => {
        props.read(e.target.checked)
        if (!e.target.checked) { props.listen(false); if (playing) stopPlayback() }
      }}/>Read aloud</label>
      <label><input type="checkbox" disabled={muted || !readAloud} checked={props.listenNext && !muted && readAloud}
        onChange={e => { props.listen(e.target.checked); if (!e.target.checked && listening) stop() }}/>Listen after questions</label>
    </div>}
    <div className="fm-answer-box">
      <label htmlFor="fm-turn-text">Your answer</label>
      {!listening && !parsing && <textarea id="fm-turn-text" maxLength={8000} rows={4} disabled={busy}
        placeholder={speech ? 'Speak or type your answer…' : 'Type your answer…'} value={text}
        onChange={e => { if (playing) stop(); tried.current = true; onText(e.target.value) }}/>}
      <small>{!speech ? 'Interview voice is off. Submit a written answer to continue.'
        : listening ? 'Pause for a moment or finish to review your transcript. Muting cancels this clip.'
        : parsing ? 'Preparing your draft. Nothing has been submitted.'
        : text ? 'Edit as needed. Only the submitted text goes to FrevoPilot and the panel.'
        : muted ? 'Turn on the meeting microphone to speak. You can also type.'
        : 'Speaking uses your meeting mic. Check the transcript before sending.'}</small>
      {!parsing && <footer>
        {speech && !text && <button type="button" className="fm-action" disabled={muted || busy}
          onClick={() => { if (listening) recording.current?.finish(); else { tried.current = true; start() } }}>
          <CallIcon icon={muted ? 'micOff' : 'mic'}/>{listening ? 'Finish answer' : 'Speak answer'}
        </button>}
        {text && <button className="fm-action" disabled={busy} onClick={() => onText('')}>Clear</button>}
        {!listening && <button className="fm-primary" disabled={!text.trim() || busy} onClick={() => { stopPlayback(); props.submit() }}>Submit answer</button>}
      </footer>}
    </div>
  </>
}
