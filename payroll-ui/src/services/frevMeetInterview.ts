import type { FrevMeetMedia } from './frevMeetMedia'
import type { InternalInterviewEvent } from '../types/internalInterviews'

// A follow-up points to its original bank question. It has its own answer and
// timing window, but does not increment the count of main questions.
export function interviewTurn(events: InternalInterviewEvent[]) {
  let count = 0
  let question: InternalInterviewEvent | undefined
  let answer: InternalInterviewEvent | undefined
  let timedOut = false, finished = false, failed = false
  for (const event of events) {
    switch (event.kind) {
      case 'session-ai':
        finished = failed = false
        break
      case 'question':
        if (!event.questionEventId) count++
        question = event
        answer = undefined
        failed = timedOut = finished = false
        break
      case 'answer':
        if (question && event.questionEventId === question.id) answer = event
        break
      case 'answer-timeout':
        if (question && event.questionEventId === question.id) timedOut = true
        break
      case 'questions-finished': finished = true; break
      case 'ai-error': failed = true; break
      case 'ai-retry': failed = false; break
    }
  }
  return { count, question, answer, timedOut, finished, failed }
}

// 20 ms frames from the local FrevMeet sender. Ignore initial silence and short
// clicks. A pause finishes a draft only; submitting remains a candidate action.
export function detectAnswerPause(quietFrames = 120, voiceFrames = 15) {
  let voiced = 0, quiet = 0
  return (samples: Int16Array) => {
    let sum = 0
    for (const value of samples) sum += value * value
    if (samples.length && sum / samples.length > 350 ** 2) {
      quiet = 0
      voiced++
    } else if (++quiet >= quietFrames) {
      if (voiced >= voiceFrames) return true
      voiced = 0
    }
    return false
  }
}

export type AnswerRecording = { finish: () => void; cancel: () => void }
export function recordMeetingAnswer(media: FrevMeetMedia, seconds: number, result: (clip: Blob | Error) => void, onset?: Int16Array[]): AnswerRecording {
  if (onset?.length) return recordInterruptedAnswer(media, seconds, result, onset)
  const input = media.answerInput()
  const mimeType = typeof MediaRecorder !== 'undefined' && ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']
    .find(type => MediaRecorder.isTypeSupported(type))
  if (!mimeType) throw new Error('Voice input is unavailable in this browser. Type your answer instead.')
  const recorder = new MediaRecorder(input.stream, { mimeType, audioBitsPerSecond: 64000 })
  const parts: Blob[] = []
  const paused = detectAnswerPause()
  let bytes = 0, done = false, timer: number | undefined
  const finish = () => { if (!done && recorder.state === 'recording') recorder.stop() }
  const cleanUp = () => {
    done = true
    window.clearTimeout(timer)
    unsubscribe()
    recorder.onstop = recorder.onerror = recorder.ondataavailable = null
    if (recorder.state === 'recording') recorder.stop()
  }
  const cancel = () => { if (!done) cleanUp() }
  const fail = (message: string) => { if (!done) { cleanUp(); result(new Error(message)) } }
  const unsubscribe = input.observe(frame => { if (paused(frame)) finish() },
    () => fail('Microphone off. The unfinished clip was discarded.'))
  recorder.ondataavailable = ({ data }) => {
    bytes += data.size
    if (bytes > 12 * 1024 * 1024) fail('Answer too long. Try a shorter clip or type your answer.')
    else if (data.size) parts.push(data)
  }
  recorder.onerror = () => fail('Recording stopped. Try again or type your answer.')
  recorder.onstop = () => {
    if (!bytes || !input.stream.active) return fail('No audio received. Please try again.')
    cleanUp()
    result(new Blob(parts, { type: mimeType }))
  }
  try {
    recorder.start(1000)
    timer = window.setTimeout(finish, seconds * 1000)
  } catch (error) { cleanUp(); throw error }
  return { finish, cancel }
}

// A single local sender produces 320 signed samples every 20 ms. The worklet
// transfers its buffer to the relay, so keep only a *copy* of the last 240 ms.
// Discard it when the prompt finishes without an interruption.
export function interruptOnSpeech(media: FrevMeetMedia, playback: () => number, interrupt: (onset: Int16Array[]) => void) {
  const input = media.answerInput()
  const frames: Int16Array[] = []
  const levels: number[] = []
  let closed = false
  const release = () => {
    if (closed) return
    closed = true
    unsubscribe()
    frames.length = levels.length = 0
  }
  const unsubscribe = input.observe(samples => {
    if (closed || samples.length !== 320) return
    let sum = 0, squares = 0, crossings = 0
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i]
      sum += s
      squares += s * s
      if (i && (s >= 0) !== (samples[i - 1] >= 0)) crossings++
    }
    const rms = Math.sqrt(Math.max(0, squares / 320 - (sum / 320) ** 2))
    // Browser AEC is already enabled. Require more mic energy during loud
    // playback. Reject brief clicks, steady hum and high-frequency hiss.
    const active = crossings >= 3 && crossings <= 122 && rms > 480 + 610 * playback()
    frames.push(samples.slice())
    if (frames.length > 12) frames.shift()
    levels.push(active ? rms : 0)
    if (levels.length > 10) levels.shift()
    if (!active) return
    const voiced = levels.filter(Boolean)
    if (voiced.length < 8 || Math.max(...voiced) < Math.min(...voiced) * 1.14) return
    const onset = frames.slice()
    release()
    interrupt(onset)
  }, release)
  return release
}

// MediaRecorder cannot prepend the syllables that caused the interruption.
// Use the same PCM stream throughout this answer, including the onset.
function recordInterruptedAnswer(media: FrevMeetMedia, seconds: number, result: (clip: Blob | Error) => void, onset: Int16Array[]): AnswerRecording {
  const input = media.answerInput()
  const frames = onset.slice()
  const paused = detectAnswerPause(70, 8)
  for (const frame of frames) paused(frame)
  let done = false
  const stop = () => {
    done = true
    unsubscribe()
    window.clearTimeout(timer)
  }
  const cancel = () => {
    if (!done) stop()
    frames.length = 0
  }
  const finish = () => {
    if (done) return
    stop()
    if (!input.stream.active) {
      frames.length = 0
      return result(new Error('Microphone off. The unfinished clip was discarded.'))
    }
    // Keep the 12 MiB speech limit even for a full 15-minute answer. Only
    // downsample long clips, never end the candidate's answer early.
    const compact = frames.length * 640 + 44 > 12 * 1024 * 1024
    const sampleRate = compact ? 8000 : 16000
    const bytes = compact ? 1 : 2
    const size = frames.length * (sampleRate / 50) * bytes
    const buffer = new ArrayBuffer(44 + size)
    const wav = new DataView(buffer)
    const chars = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i++) wav.setUint8(offset + i, text.charCodeAt(i))
    }
    chars(0, 'RIFF')
    wav.setUint32(4, size + 36, true)
    chars(8, 'WAVEfmt ')
    wav.setUint32(16, 16, true)
    wav.setUint16(20, 1, true)
    wav.setUint16(22, 1, true)
    wav.setUint32(24, sampleRate, true)
    wav.setUint32(28, sampleRate * bytes, true)
    wav.setUint16(32, bytes, true)
    wav.setUint16(34, bytes * 8, true)
    chars(36, 'data')
    wav.setUint32(40, size, true)
    let offset = 44
    for (const frame of frames) {
      if (compact) {
        for (let i = 0; i < frame.length; i += 2) {
          wav.setUint8(offset++, 128 + ((frame[i] + frame[i + 1]) >> 9))
        }
      } else {
        for (const sample of frame) { wav.setInt16(offset, sample, true); offset += 2 }
      }
    }
    frames.length = 0
    result(new Blob([buffer], { type: 'audio/wav' }))
  }
  const unsubscribe = input.observe(frame => {
    if (done || frame.length !== 320) return
    frames.push(frame.slice())
    if (paused(frame) || frames.length >= seconds * 50) finish()
  }, () => {
    if (done) return
    cancel()
    result(new Error('Microphone off. The unfinished clip was discarded.'))
  })
  const timer = window.setTimeout(finish, Math.max(0, seconds * 1000 - frames.length * 20))
  return { finish, cancel }
}
