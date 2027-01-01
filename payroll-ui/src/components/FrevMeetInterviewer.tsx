import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { RoomSpeaker } from './InterviewControls'
import { createPortal } from 'react-dom'
import InterviewAvatar from './InterviewAvatar'
import { InterviewActivitySummary } from './InterviewActivitySummary'
import type { Delivery } from '../services/interviewActor'
import { interviewerVoice, isClarificationRequest, speakOnDevice } from '../services/interviewVoice'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { InternalInterviewEvent, InternalInterviewView } from '../types/internalInterviews'
import type { InterviewSessionClient } from '../services/internalInterviewService'
import type { FrevMeetMedia } from '../services/frevMeetMedia'
import { interviewTurn, interruptOnSpeech, recordMeetingAnswer, type AnswerRecording } from '../services/frevMeetInterview'
import { validInterviewChoices } from '../services/interviewChoices'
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

type Props = MeetInterview & { media: FrevMeetMedia; muted: boolean; blocked: boolean; pilotStage?: HTMLDivElement | null }
type Phase = 'idle' | 'loading' | 'clarifying' | 'speaking' | 'listening' | 'transcribing'
const clock = (seconds: number) => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')

export default function FrevMeetInterviewer(props: Props) {
  const { view, candidate, events, muted, busy } = props
  const turn = interviewTurn(events)
  const { question, answer, timedOut, finished, failed } = turn
  const [interruptible, setInterruptible] = useState(true)
  const [listenNext, setListenNext] = useState(false)
  const [readAloud, setReadAloud] = useState(true)
  const [rate, setRate] = useState(1)
  const [preferDevice, setPreferDevice] = useState(view.configuration.language === 'hi')
  const [delivery, setDelivery] = useState<Delivery>({ phase: 'idle' })
  const [avatarReady, setAvatarReady] = useState(false)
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
    {/* Keep the renderer and its rig alive while the keyed question form resets. */}
    {candidate && props.pilotStage && createPortal(<InterviewAvatar {...delivery}
      phase={active ? delivery.phase : finished ? 'idle' : 'loading'} onReady={setAvatarReady}/>, props.pilotStage)}
    <div className="fm-turn" key={question?.id}>
      {!candidate && <InterviewActivitySummary view={view} events={events}/>}
      <span className="fm-turn-label">{status}{!finished && question?.questionType === 'MCQ' && ' · Multiple choice'}</span>
      <div aria-live="polite">
        {finished ? <p>Thank you. The panel can now continue or end the interview.</p>
          : question ? <h2 lang={view.configuration.language}>{question.text}</h2>
          : <p>{candidate ? 'Your first question will appear here.' : 'Waiting for the candidate to connect and the first question to arrive.'}</p>}
      </div>
      {candidate && active && <CandidateTurn key={String(view.speechEnabled)} {...props} present={setDelivery} question={question} listenNext={listenNext}
        avatarReady={avatarReady}
        interruptible={interruptible} setInterruptible={setInterruptible}
        rate={rate} setRate={setRate} preferDevice={preferDevice} setPreferDevice={setPreferDevice}
        listen={setListenNext} readAloud={readAloud} read={setReadAloud}/>}
      {!finished && !candidate && question?.questionType === 'MCQ' && validInterviewChoices(question.options) &&
        <ol className="fm-panel-choices" type="A">{question.options.map(option =>
          <li key={option} className={answer?.text === option ? 'selected' : ''}>{option}</li>)}</ol>}
      {candidate && question?.questionType === 'MCQ' && answer && <div className="fm-panel-answer">
        <small>Your submitted choice</small><p>{answer.text}</p>
      </div>}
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
  present: (delivery: Delivery) => void
  avatarReady: boolean
  question: InternalInterviewEvent
  rate: number; setRate: (value: number) => void
  preferDevice: boolean; setPreferDevice: (value: boolean) => void
  interruptible: boolean; setInterruptible: (on: boolean) => void
  listenNext: boolean; listen: (on: boolean) => void
  readAloud: boolean; read: (on: boolean) => void
}

// Mounted only for a single unanswered AI turn. Losing the socket or panel
// control also disposes the turn, including work that completed out of order.
function CandidateTurn(props: TurnProps) {
  const { muted: speakerMuted, toggle: unmuteSpeaker } = useContext(RoomSpeaker)
  const { question, media, view, muted, text, client, blocked, busy, readAloud, onText } = props
  const speech = view.speechEnabled === true && view.transcriptionConsent
  const mcq = question.questionType === 'MCQ' || view.configuration.questionFormat === 'MCQ'
  const voiceAnswer = speech && !mcq
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState('')
  const [remaining, setRemaining] = useState(view.configuration.answerSeconds)
  const pending = useRef<AbortController | null>(null)
  const recording = useRef<AnswerRecording | null>(null)
  const cache = useRef<{ original?: Blob; simpler?: Blob }>({})
  const [simpler, setSimpler] = useState('')
  const [explaining, setExplaining] = useState(false)
  const language = view.configuration.language
  const [voice, setVoice] = useState<SpeechSynthesisVoice | undefined>(() =>
    speech && window.SpeechSynthesisUtterance
      ? interviewerVoice(window.speechSynthesis?.getVoices() ?? [], language) : undefined)
  const level = useRef(0)
  const pose = useRef(0)
  const { present } = props
  useLayoutEffect(() => {
    present({ phase, level, pose, gesture: explaining ? 'explain' : question.questionEventId ? 'follow-up' : 'invite' })
  }, [present, phase, explaining, question.questionEventId])
  const mouth = (amount: number, shape = 0) => { level.current = amount; pose.current = shape }
  const local = voice && props.preferDevice && media.canUseDeviceVoice
  useEffect(() => {
    const synth = window.speechSynthesis
    if (!speech || !synth || !window.SpeechSynthesisUtterance) return
    const refresh = () => setVoice(interviewerVoice(synth.getVoices(), language))
    refresh()
    synth.addEventListener('voiceschanged', refresh)
    return () => synth.removeEventListener('voiceschanged', refresh)
  }, [speech, language])
  const latest = useRef(props)
  const tried = useRef(false)
  useLayoutEffect(() => { latest.current = props })
  const releaseMonitor = useRef<(() => void) | undefined>(undefined)
  const cancel = () => {
    releaseMonitor.current?.()
    releaseMonitor.current = undefined
    pending.current?.abort()
    recording.current?.cancel()
    recording.current = null
  }
  useLayoutEffect(() => () => { cancel(); tried.current = false }, [media, speech])
  const stopPlayback = () => { cancel(); setPhase('idle') }
  const stop = () => { stopPlayback(); props.listen(false) }
  const fail = (problem: unknown) => {
    stop()
    setError(problem instanceof Error ? problem.message : mcq ? 'Audio unavailable. Select an option below.' : 'Audio unavailable. You can type your answer.')
  }
  const start = (onset?: Int16Array[]) => {
    const current = latest.current
    if (!voiceAnswer || current.muted || current.text || current.busy || recording.current) return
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
          if (!latest.current.text && question.actor === 'ai-assistant' && isClarificationRequest(draft.text)) {
            await explain()
            return
          }
          if (!latest.current.text) onText(draft.text.trim())
          setPhase('idle')
        } catch (problem) { if (!request.signal.aborted) fail(problem) }
      }, onset)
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
  const play = async (alternative = '') => {
    if (!speech || recording.current || speakerMuted || blocked) return
    setExplaining(!!alternative)
    cancel()
    tried.current = true
    const request = pending.current = new AbortController()
    request.signal.addEventListener('abort', () => {
      if (pending.current === request) setPhase(current => current === 'loading' || current === 'speaking' ? 'idle' : current)
    }, { once: true })
    setPhase('loading'); setError('')
    try {
      const spoken = local && voice && await speakOnDevice(alternative || question.text, voice, props.rate,
        request.signal, () => setPhase('speaking'), mouth)
      if (request.signal.aborted) return
      if (!spoken) {
        if (local) props.setPreferDevice(false)
        const key = alternative ? 'simpler' : 'original'
        const clip = cache.current[key] ?? await client.speak(question.id, AbortSignal.any([request.signal, AbortSignal.timeout(20000)]), !!alternative)
        if (request.signal.aborted) return
        cache.current[key] = clip
        setPhase('speaking')
        await media.playQuestion(clip, request.signal, props.rate, mouth)
      }
      if (request.signal.aborted) return
      setPhase('idle')
      if (voiceAnswer && latest.current.listenNext) start()
    } catch (problem) {
      if (!request.signal.aborted) fail(problem instanceof DOMException && problem.name === 'TimeoutError'
        ? new Error('Voice is taking too long. Read the question or replay it.') : problem)
    }
  }
  async function explain() {
    if (!voiceAnswer || busy || recording.current) return
    cancel()
    tried.current = true
    const request = pending.current = new AbortController()
    setError('')
    setPhase('clarifying')
    try {
      const clarified = simpler || await client.clarify(question.id, request.signal)
      if (request.signal.aborted) return
      setSimpler(clarified)
      setPhase('idle')
      if (latest.current.readAloud && !speakerMuted && !latest.current.blocked) await play(clarified)
    } catch (problem) { if (!request.signal.aborted) fail(problem) }
  }
  const allowInterrupt = voiceAnswer && props.interruptible && readAloud && !muted && !speakerMuted && !blocked
    && !busy && !text && question.actor === 'ai-assistant'
  const interrupt = useEffectEvent((onset: Int16Array[]) => {
    if (allowInterrupt && phase === 'speaking' && !pending.current?.signal.aborted) start(onset)
  })
  useEffect(() => {
    if (!allowInterrupt || phase !== 'speaking') return
    try {
      const release = interruptOnSpeech(media, () => level.current, interrupt)
      releaseMonitor.current = release
      return () => {
        release()
        if (releaseMonitor.current === release) releaseMonitor.current = undefined
      }
    } catch {
      // The device can close before the roster's mute event arrives.
      // Playback and the manual Speak answer control are still available.
    }
  }, [media, allowInterrupt, phase])
  const autoPlay = useEffectEvent(play)
  const waitingForAvatar = !!props.pilotStage && !props.avatarReady
  useEffect(() => {
    if (speech && readAloud && !speakerMuted && !blocked && !tried.current && !text && question.actor === 'ai-assistant') {
      // Give the first frame a head start. An unavailable GPU or a slow model
      // download must never prevent the candidate hearing their question.
      const timer = window.setTimeout(() => void autoPlay(), waitingForAvatar ? 2200 : 0)
      return () => window.clearTimeout(timer)
    }
  }, [speech, readAloud, speakerMuted, blocked, text, question.id, question.actor, media, waitingForAvatar])
  const playing = phase === 'speaking' || phase === 'loading' || phase === 'clarifying'
  useLayoutEffect(() => {
    if ((speakerMuted || blocked) && playing && phase !== 'clarifying') pending.current?.abort()
  }, [speakerMuted, blocked, playing, phase])
  const listening = phase === 'listening'
  const parsing = phase === 'transcribing'
  const state = phase === 'clarifying' ? 'Simplifying…' : playing ? phase === 'loading' ? 'Preparing voice…' : 'Asking question'
    : listening ? 'Listening · ' + clock(remaining) : parsing ? 'Transcribing…' : text ? 'Review your answer' : 'Your turn'
  return <>
    {simpler && <div className="fm-simpler" aria-live="polite"><strong>In simpler words</strong>{simpler}</div>}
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
    {speech && question.actor === 'ai-assistant' && <div className="fm-conversation">
      {!mcq && <button type="button" className="fm-action" disabled={busy || listening || parsing || phase === 'clarifying'}
        onClick={() => void explain()}>{simpler ? 'Replay simpler question' : 'Explain differently'}</button>}
      <select aria-label="Voice speed" value={props.rate} onChange={e => {
        props.setRate(Number(e.target.value))
        if (playing) stopPlayback()
      }}>
        <option value="0.75">0.75×</option><option value="0.9">0.9×</option><option value="1">1×</option>
      </select>
      {voice && media.canUseDeviceVoice && <select aria-label="Interview voice" value={local ? 'device' : 'server'}
        onChange={e => { props.setPreferDevice(e.target.value === 'device'); if (playing) stopPlayback() }}>
        <option value="device">{voice.name} · device</option><option value="server">FrevSpeech · {language === 'hi' ? 'Hindi' : 'English'}</option>
      </select>}
    </div>}
    {speech && <div className="fm-answer-prefs">
      <label><input type="checkbox" checked={readAloud} onChange={e => {
        props.read(e.target.checked)
        if (!e.target.checked) { props.listen(false); if (playing) stopPlayback() }
      }}/>Read aloud</label>
      {!mcq && question.actor === 'ai-assistant' && <label><input type="checkbox" disabled={muted || !readAloud}
        checked={props.interruptible && readAloud && !muted} onChange={e => props.setInterruptible(e.target.checked)}/>
        Pause &amp; listen when I speak</label>}
      {!mcq && <label><input type="checkbox" disabled={muted || !readAloud} checked={props.listenNext && !muted && readAloud}
        onChange={e => { props.listen(e.target.checked); if (!e.target.checked && listening) stop() }}/>Listen after questions</label>}
    </div>}
    {mcq ? <ChoiceAnswer question={question} language={language} busy={busy} value={text}
      select={option => { if (playing) stopPlayback(); tried.current = true; onText(option) }}
      submit={() => { stopPlayback(); props.submit() }}/> : <div className="fm-answer-box">
      <label htmlFor="fm-turn-text">Your answer</label>
      {!listening && !parsing && <textarea id="fm-turn-text" maxLength={8000} rows={4} disabled={busy}
        placeholder={speech ? 'Speak or type your answer…' : 'Type your answer…'} value={text}
        onChange={e => { if (playing) stop(); tried.current = true; onText(e.target.value) }}/>}
      <small>{!speech ? 'Interview voice is off. Submit a written answer to continue.'
        : allowInterrupt && phase === 'speaking' ? 'Speak to interrupt. Your words become a draft for review. Headphones help prevent echo.'
        : listening ? 'Pause for a moment or finish to review your transcript. Muting cancels this clip.'
        : parsing ? 'Preparing your draft. Nothing has been submitted.'
        : text ? 'Edit as needed. Only the submitted text goes to FrevoPilot and the panel.'
        : muted ? 'Turn on the meeting microphone to speak. You can also type.'
        : 'You can say “Please explain the question” or “सवाल समझा दो”. Review your answer before sending.'}</small>
      {!parsing && <footer>
        {speech && !text && <button type="button" className="fm-action" disabled={muted || busy}
          onClick={() => { if (listening) recording.current?.finish(); else { tried.current = true; start() } }}>
          <CallIcon icon={muted ? 'micOff' : 'mic'}/>{listening ? 'Finish answer' : 'Speak answer'}
        </button>}
        {text && <button className="fm-action" disabled={busy} onClick={() => onText('')}>Clear</button>}
        {!listening && <button className="fm-primary" disabled={!text.trim() || busy} onClick={() => { stopPlayback(); props.submit() }}>Submit answer</button>}
      </footer>}
    </div>}
  </>
}

function ChoiceAnswer({ question, language, busy, value, select, submit }: {
  question: InternalInterviewEvent; language: string; busy: boolean; value: string
  select: (option: string) => void; submit: () => void
}) {
  const options = question.options
  if (!validInterviewChoices(options)) return <p role="alert">The answer options are unavailable. Please tell the panel.</p>
  return <div className="fm-answer-box">
    <fieldset className="fm-choices" disabled={busy}>
      <legend>Select one answer</legend>
      {options.map((option, index) => <label key={option}>
        <input type="radio" name={'choice-' + question.id} value={option} checked={value === option} onChange={() => select(option)}/>
        <b>{'ABCD'[index]}.</b><span lang={language}>{option}</span>
      </label>)}
    </fieldset>
    <footer>
      <button type="button" className="fm-primary" disabled={busy || !options.includes(value)} onClick={submit}>Submit answer</button>
    </footer>
  </div>
}
