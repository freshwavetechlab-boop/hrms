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
export function detectAnswerPause() {
  let voiced = 0, quiet = 0
  return (samples: Int16Array) => {
    let sum = 0
    for (const value of samples) sum += value * value
    if (samples.length && sum / samples.length > 350 ** 2) {
      quiet = 0
      voiced++
    } else if (++quiet >= 120) {
      if (voiced >= 15) return true
      voiced = 0
    }
    return false
  }
}

export type AnswerRecording = { finish: () => void; cancel: () => void }
export function recordMeetingAnswer(media: FrevMeetMedia, seconds: number, result: (clip: Blob | Error) => void): AnswerRecording {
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
