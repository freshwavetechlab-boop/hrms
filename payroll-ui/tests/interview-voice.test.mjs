import { test } from 'node:test'
import assert from 'node:assert/strict'
import { interviewerVoice, isClarificationRequest, speakOnDevice } from '../src/services/interviewVoice.ts'

test('short English, Hindi and Hinglish clarification requests are not ordinary answers', () => {
  for (const text of ['Please explain the question.', 'Could you rephrase that in simpler words?',
    'मुझे ये सवाल समझ नहीं आया', 'इसको ठीक से समझाओ', 'सवाल समझा दो', 'Isko thoda samjha do',
    'Question samajh nahi aaya', 'Please explain that again', "I didn't understand the question"]) {
    assert.ok(isClarificationRequest(text), text)
  }
  for (const text of ['Explain how I sold it', 'I asked the customer to explain that again.',
    'I did not understand the problem at first so I asked my team.', 'क्या ये सामान ज़रूरी था?',
    'मैंने उसको समझा दिया', 'My team did not understand the question', 'How much time is left?']) {
    assert.equal(isClarificationRequest(text), false, text)
  }
})

test('FrevoPilot uses a recognisable female voice for this locale regardless of enumeration order', async () => {
  const online = { name: 'Neerja', localService: false, lang: 'en-IN' }
  const us = { name: 'Microsoft Zira Desktop', localService: true, lang: 'en-US' }
  const ravi = { name: 'Microsoft Ravi - English (India)', localService: true, lang: 'en-IN' }
  const unknown = { name: 'Default', localService: true, lang: 'en-IN' }
  const india = { name: 'Microsoft Heera - English (India)', localService: true, lang: 'en_IN' }
  const hindi = { name: 'Microsoft Kalpana', localService: true, lang: 'hi-IN' }
  const voices = [online, us, ravi, unknown, { ...hindi, name: 'Microsoft Hemant' }]
  assert.equal(interviewerVoice(voices, 'en'), undefined)
  assert.equal(interviewerVoice(voices, 'hi'), undefined)
  assert.equal(interviewerVoice([...voices, hindi, india], 'en'), india)
  assert.equal(interviewerVoice([india, ...voices, hindi], 'hi'), hindi)
  assert.equal(await speakOnDevice('Test', ravi, .9, new AbortController().signal, assert.fail, assert.fail), false)
  assert.equal(await speakOnDevice('Test', online, .9, new AbortController().signal, assert.fail, assert.fail), false)
  assert.equal(await speakOnDevice('Test', india, .9, AbortSignal.abort(), assert.fail, assert.fail), false)
})

test('native speech respects speed and stops the whole sentence on interruption', async () => {
  const previous = globalThis.window, oldLine = globalThis.SpeechSynthesisUtterance
  const lines = []
  let stopped = false
  const voice = { name: 'Microsoft Heera', localService: true, lang: 'en-IN' }
  const controller = new AbortController()
  globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text } }
  globalThis.window = { SpeechSynthesisUtterance, setTimeout, speechSynthesis: {
    speak(line) { lines.push(line) }, cancel() { stopped = true },
  } }
  globalThis.cancelAnimationFrame = () => {}
  try {
    const job = speakOnDevice('On your first call with a new customer, how would you find out what they need?',
      voice, .9, controller.signal, assert.fail, () => {})
    controller.abort()
    assert.equal(await job, false)
    assert.equal(lines.length, 1)
    assert.equal(lines[0].text, 'On your first call with a new customer, how would you find out what they need?')
    assert.equal(lines[0].rate, .9)
    assert.equal(lines[0].pitch, undefined)
    assert.equal(stopped, true)
    assert.equal(lines[0].onend, null)
  } finally {
    globalThis.window = previous
    globalThis.SpeechSynthesisUtterance = oldLine
    delete globalThis.cancelAnimationFrame
  }
})
