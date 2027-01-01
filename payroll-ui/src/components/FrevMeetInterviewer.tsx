import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { RoomSpeaker } from './InterviewControls'
import { createPortal } from 'react-dom'
import InterviewAvatar from './InterviewAvatar'
import { InterviewActivitySummary } from './InterviewActivitySummary'
import type { Delivery } from '../services/interviewActor'
import { interviewerVoice, isClarificationRequest, speakOnDevice } from '../services/interviewVoice'
import { WorkspaceIcon } from '../theme/WorkspaceTheme'
import type { InternalInterviewEvent, InternalInterviewView } from '../types/internalInterviews'
import type { InterviewSessionClient, InterviewVoiceClip } from '../services/internalInterviewService'
import type { FrevMeetMedia } from '../services/frevMeetMedia'
import { interviewTurn, interruptOnSpeech, recordMeetingAnswer, type AnswerRecording } from '../services/frevMeetInterview'
import { validInterviewChoices } from '../services/interviewChoices'
import FrevoPilotMicBar from './FrevoPilotMicBar'
import MeetingPrompt from './MeetingPrompt'
import './FrevMeetInterviewer.css'

export type MeetInterview = {
  view: InternalInterviewView
  events: InternalInterviewEvent[]
  candidate: boolean
  client: InterviewSessionClient
  busy: boolean
  text: string
  onText: (text: string) => void
  submit: (questionId: number, voice?: { clips: InterviewVoiceClip[]; eventKey: string }) => void
  retry: () => void
  takeControl?: () => void
}

type Props = MeetInterview & {
  media: FrevMeetMedia; muted: boolean; blocked: boolean; speaking: boolean
  enableMicrophone: (signal: AbortSignal) => Promise<boolean>
  pilotStage?: HTMLDivElement | null
}
type Phase = 'idle' | 'loading' | 'clarifying' | 'speaking' | 'opening' | 'listening' | 'transcribing'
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
    <div className={candidate && active ? 'fm-turn fm-candidate-turn' : 'fm-turn'} key={question?.id}>
      {!candidate && <InterviewActivitySummary view={view} events={events}/>}
      <span className="fm-turn-label">{status}{!finished && question?.questionType === 'MCQ' && ' · Multiple choice'}</span>
      {!(candidate && active) && <div className="fm-question-copy" aria-live="polite">
        {finished ? <p>Thank you. The panel can now continue or end the interview.</p>
          : question ? <h2 lang={view.configuration.language}>{question.text}</h2>
          : <p>{candidate ? 'Your first question will appear here.' : 'Waiting for the candidate to connect and the first question to arrive.'}</p>}
      </div>}
      {candidate && active && <CandidateTurn key={[view.interviewId, view.consentAtUtc, view.speechEnabled, view.transcriptionConsent,
        view.configuration.recordingEnabled, view.recordingConsent].join(':')} {...props} present={setDelivery} question={question} listenNext={listenNext}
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
  // Draft clips live only in this question's component. A consent change, new
  // turn or departure unmounts it and aborts unfinished transcription.
  const canAttach = voiceAnswer && view.configuration.recordingEnabled && view.recordingConsent
  const [clips, setClips] = useState<InterviewVoiceClip[]>([])
  const [includeAudio, setIncludeAudio] = useState(true)
  const submissionKey = useRef<string | undefined>(undefined)
  const hasClips = canAttach && clips.length > 0
  const editAnswer = (value: string) => {
    if (!value.trim()) setClips([])
    submissionKey.current = undefined
    onText(value)
  }
  const [phase, setPhase] = useState<Phase>('idle')
  const [settings, setSettings] = useState(false)
  const [error, setError] = useState('')
  const [remaining, setRemaining] = useState(view.configuration.answerSeconds)
  const pending = useRef<AbortController | null>(null)
  const recording = useRef<AnswerRecording | null>(null)
  const cache = useRef<{ original?: Blob; simpler?: Blob; explanation?: string }>({})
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
    present({ phase: phase === 'opening' ? 'loading' : phase, level, pose, gesture: explaining ? 'explain' : question.questionEventId ? 'follow-up' : 'invite' })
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
  const start = async (onset?: Int16Array[], manual = false) => {
    const current = latest.current
    if (!voiceAnswer || (!manual && (current.muted || current.text)) || current.busy || recording.current) return
    cancel()
    const request = pending.current = new AbortController()
    const seconds = view.configuration.answerSeconds
    setError('')
    try {
      if (manual && !media.microphoneActive) {
        setPhase('opening')
        const ready = await current.enableMicrophone(request.signal)
        if (request.signal.aborted) return
        if (!ready) { setPhase('idle'); return }
      }
      media.resume()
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
          const next = [latest.current.text.trimEnd(), draft.text.trim()].filter(Boolean).join(' ')
          if (next.length > 8000) throw new Error('This would exceed 8,000 characters. Shorten your answer or record a shorter clip.')
          if (canAttach && draft.audioReceipt) {
            if (clips.length < 10 && clips.reduce((size, item) => size + item.audio.size, clip.size) <= 12 * 1024 * 1024) {
              setClips([...clips, { audio: clip, receipt: draft.audioReceipt }])
            } else setError('The last clip was added as text only. Each answer can include up to 10 clips and 12 MB of audio.')
          }
          editAnswer(next)
          setPhase('idle')
        } catch (problem) { if (!request.signal.aborted) fail(problem) }
      }, onset)
      setRemaining(seconds)
      setPhase('listening')
    } catch (problem) { if (!request.signal.aborted) fail(problem) }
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
      if (voiceAnswer && latest.current.listenNext) void start()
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
      const clarified = cache.current.explanation || await client.clarify(question.id, request.signal)
      if (request.signal.aborted) return
      cache.current.explanation = clarified
      setSimpler(clarified)
      setPhase('idle')
      if (latest.current.readAloud && !speakerMuted && !latest.current.blocked) await play(clarified)
    } catch (problem) { if (!request.signal.aborted) fail(problem) }
  }
  const allowInterrupt = voiceAnswer && props.interruptible && readAloud && !muted && !speakerMuted && !blocked
    && !busy && !text && question.actor === 'ai-assistant'
  const interrupt = useEffectEvent((onset: Int16Array[]) => {
    if (allowInterrupt && phase === 'speaking' && !pending.current?.signal.aborted) void start(onset)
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
      // Playback and the manual dictation control are still available.
    }
  }, [media, allowInterrupt, phase])
  const autoPlay = useEffectEvent(play)
  const waitingForAvatar = !!props.pilotStage && !props.avatarReady
  useEffect(() => {
    if (speech && readAloud && !speakerMuted && !blocked && !tried.current && !text && question.actor === 'ai-assistant') {
      // Give the first frame a head start. An unavailable GPU or a slow model
      // download must never prevent the candidate hearing their question.
      const timer = window.setTimeout(() => { if (!tried.current) void autoPlay() }, waitingForAvatar ? 2200 : 0)
      return () => window.clearTimeout(timer)
    }
  }, [speech, readAloud, speakerMuted, blocked, text, question.id, question.actor, media, waitingForAvatar])
  const playing = phase === 'speaking' || phase === 'loading' || phase === 'clarifying'
  useLayoutEffect(() => {
    if ((speakerMuted || blocked) && playing && phase !== 'clarifying') pending.current?.abort()
  }, [speakerMuted, blocked, playing, phase])
  const listening = phase === 'listening'
  const parsing = phase === 'transcribing'
  const dictating = listening || parsing || phase === 'opening'
  const aiQuestion = question.actor === 'ai-assistant'
  const hasAnswer = !!text.trim()
  const micLabel = muted ? 'Unmute & speak' : hasAnswer ? 'Add more' : 'Start talking'
  const status = phase === 'clarifying' ? 'Simplifying…' : phase === 'loading' ? 'Preparing voice…'
    : phase === 'speaking' ? 'Asking question' : listening ? 'Listening' : muted ? 'Mic off' : 'Mic on'
  return <>
    <div className="fm-question-copy" aria-live="polite" lang={language}>
      <h2 key={simpler ? 'simpler' : 'original'}>{simpler || question.text}</h2>
    </div>
    {speech && <div className="fm-voice-bar">
      {speakerMuted ? <button type="button" onClick={unmuteSpeaker}>Unmute speaker</button> :
        <button type="button" disabled={dictating} onClick={() => {
          if (playing) stop()
          else { media.resume(); void play(simpler) }
        }}>{playing ? 'Stop voice' : 'Replay'}</button>}
      {voiceAnswer && aiQuestion && <button type="button" disabled={busy || dictating || phase === 'clarifying'}
        onClick={() => {
          if (simpler) { stopPlayback(); setSimpler('') }
          else void explain()
        }}>{simpler ? 'Back to question' : 'Explain differently'}</button>}
      <button type="button" className="fm-voice-options" aria-label="Voice settings" aria-haspopup="dialog"
        title="Voice settings" disabled={dictating} onClick={() => setSettings(true)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M3 7h4m5 0h9M3 17h9m5 0h4"/><circle cx="9.5" cy="7" r="2.5"/><circle cx="14.5" cy="17" r="2.5"/>
        </svg>
      </button>
    </div>}
    {speech && settings && <MeetingPrompt title="Voice settings" icon="pilot" className="fm-voice-settings" close={() => setSettings(false)}>
      {aiQuestion && <div className="fm-conversation">
        <label>Voice speed
          <select value={props.rate} onChange={e => {
            props.setRate(Number(e.target.value))
            if (playing) stopPlayback()
          }}>
            <option value="0.75">0.75×</option><option value="0.9">0.9×</option><option value="1">1×</option>
          </select>
        </label>
        {voice && media.canUseDeviceVoice && <label>Interview voice
          <select value={local ? 'device' : 'server'}
            onChange={e => { props.setPreferDevice(e.target.value === 'device'); if (playing) stopPlayback() }}>
            <option value="device">{voice.name} · device</option><option value="server">FrevSpeech · {language === 'hi' ? 'Hindi' : 'English'}</option>
          </select>
        </label>}
      </div>}
      <div className="fm-answer-prefs">
        <label><input type="checkbox" checked={readAloud} onChange={e => {
          props.read(e.target.checked)
          if (!e.target.checked) { props.listen(false); if (playing) stopPlayback() }
        }}/>Read aloud</label>
        {voiceAnswer && aiQuestion && <label><input type="checkbox" disabled={muted || !readAloud}
          checked={props.interruptible && readAloud && !muted} onChange={e => props.setInterruptible(e.target.checked)}/>
          Pause &amp; listen when I speak</label>}
        {voiceAnswer && <label><input type="checkbox" disabled={muted || !readAloud} checked={props.listenNext && !muted && readAloud}
          onChange={e => { props.listen(e.target.checked); if (!e.target.checked && listening) stop() }}/>Listen after questions</label>}
        {voiceAnswer && muted && <small>Turn on your mic to enable listening.</small>}
      </div>
      <footer><button type="button" className="fm-primary" onClick={() => setSettings(false)}>Done</button></footer>
    </MeetingPrompt>}
    {error && <p role="alert">{error}</p>}
    {mcq ? <ChoiceAnswer question={question} language={language} busy={busy} value={text}
      select={option => { if (playing) stopPlayback(); tried.current = true; onText(option) }}
      submit={() => { stopPlayback(); props.submit(question.id) }}/> : <div className="fm-answer-box fm-draft">
      {voiceAnswer && <div className="fm-dictate">
        <FrevoPilotMicBar phase={dictating ? phase : 'idle'} time={clock(remaining)} speaking={props.speaking}
          label={micLabel} disabled={busy} onCancel={stop}
          onToggle={() => {
            if (listening) recording.current?.finish()
            else { tried.current = true; void start(undefined, true) }
          }}/>
        {hasClips && !dictating ? <label className="fm-attach-audio" title="Include the original voice clips for authorized HR and panel review">
          <input type="checkbox" checked={includeAudio} disabled={busy}
            aria-label={`Attach ${clips.length} original voice clip${clips.length === 1 ? '' : 's'}`}
            onChange={event => setIncludeAudio(event.target.checked)}/>
          <span>{clips.length} <span className="fm-audio-kind">voice </span>clip{clips.length === 1 ? '' : 's'}</span>
        </label> : !parsing && phase !== 'opening' && <span role="status" className={'fm-voice-state ' + (muted && phase === 'idle' ? 'muted' : phase)}>
          <i aria-hidden="true"/>{status}
        </span>}
      </div>}
      <label className="fm-draft-heading" htmlFor="fm-turn-text">Your answer</label>
      <textarea id="fm-turn-text" maxLength={8000} rows={4} disabled={busy} readOnly={dictating}
        placeholder={listening ? 'Listening…' : parsing ? 'Your words will appear here…' : speech ? 'Speak or type here…' : 'Type your answer…'}
        value={text} onChange={e => { if (playing) stop(); tried.current = true; editAnswer(e.target.value) }}/>
      <small>{!speech ? 'Voice is off. Type your answer to continue.'
        : listening ? 'Pause or press Stop to fill your answer. × discards this clip.'
        : parsing ? 'You can review the text before sending.'
        : phase === 'opening' ? 'Allow microphone access in your browser.'
        : hasClips ? includeAudio ? 'Editing the text keeps the original audio. Uncheck to send text only.' : 'Only the text will be attached to this answer.'
        : hasAnswer ? 'Edit your draft before submitting.'
        : allowInterrupt && phase === 'speaking' ? 'Speak to interrupt or tap Start talking.'
        : muted ? 'Unmute & speak turns on your meeting mic.'
        : 'Press Stop or pause to fill your answer.'}</small>
      {hasAnswer && !dictating && <footer>
        <button type="button" className="fm-clear" disabled={busy} onClick={() => editAnswer('')}>Clear</button>
        <button type="button" className="fm-primary" disabled={busy} onClick={() => {
          stopPlayback()
          if (hasClips && includeAudio) {
            submissionKey.current ??= crypto.randomUUID()
            props.submit(question.id, { clips, eventKey: submissionKey.current })
          } else props.submit(question.id)
        }}>{hasClips ? includeAudio ? 'Submit with audio' : 'Submit text only' : 'Submit answer'}</button>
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
