// Only accept short, standalone requests. An answer that mentions a question
// (for example, "I asked the customer to explain the issue") remains a draft.
export function isClarificationRequest(text: string) {
  const request = text.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}'’]+/gu, ' ').trim()
    .replace(/^(?:(?:please|sorry|sir|ma'am|kindly|प्लीज|कृपया) )+/, '')
    .replace(/ (please|sir|again please|प्लीज)$/, '')
  if (request.length > 105 || !request) return false
  if (/^(?:(?:can|could|would) you (?:please )?)?(?:explain|ask|phrase|say) (?:this|it|that|the question) (?:differently|in (?:a )?(?:different|simpler|simple) way)$/.test(request)) return true
  return /^(?:(?:can|could|would|will) you (?:please )?)?(?:explain|rephrase|simplify|clarify|repeat|say|ask)(?: (?:it|this|that|the question|your question|this question|that question|the last question|what you mean))?(?: (?:again|more simply|in (?:simpler|simple|other|different) (?:words|english|terms|language)|once more|a bit more))?$/.test(request)
    || /^(?:i (?:didn['’]?t|don['’]?t|did not|do not) (?:understand|get|follow)(?: (?:it|this|that|the question|your question))?|what do you mean(?: by that)?)$/.test(request)
    || /^(?:(?:mujhe|yeh?|is[kc]o|isko|ye wala|aap|thoda|thoda sa|zara|ek baar|fir se|phir se|dobara|dubara|question|sawa?l|aasaan|aasan|simple|words? me[i]?n?|hindi me[i]?n?|theek se|thik se|achhe se|मुझे|ये|यह|इसको|इसे|सवाल|क्वेश्चन|प्रश्न|आप|थोड़ा|थोड़ा सा|ज़रा|जरा|एक बार|फिर से|दोबारा|दुबारा|आसान|सरल|भाषा में|शब्दों में|ठीक से|अच्छे से) )*(?:samjha(?:o| do|iye| dena| dijiye)|samajh (?:nahi|nhi|nahin) (?:aaya|aya)|explain (?:karo|kar do)|समझा(?:ओ| दो|इए| दीजिए|ना)|समझ नहीं (?:आया|आया है|पाया)|बता दो|बताइए|रिपीट करो)$/.test(request)
}

// Browser voice lists have no standard gender field. A locale match alone can
// silently select Ravi or Hemant depending on the order of installed voices.
export function interviewerVoice(voices: SpeechSynthesisVoice[], language: string) {
  const locale = language === 'en' ? 'en-in' : language === 'hi' ? 'hi-in' : ''
  if (!locale) return undefined
  const local = voices.filter(voice => voice.localService && voice.lang.toLowerCase().replace('_', '-') === locale)
  const names = language === 'en' ? ['neerja', 'veena', 'aditi', 'heera'] : ['swara', 'lekha', 'kalpana']
  for (const name of names) {
    const match = local.find(voice => voice.name?.toLowerCase().split(/[^a-z]+/).includes(name))
    if (match) return match
  }
  return local.find(voice => /\bfemale\b/i.test(voice.name))
}

// Browser synthesis cannot use a custom Web Audio sink. Only use an installed
// offline voice on the default speaker. Never select a remote synthesis service.
export async function speakOnDevice(text: string, voice: SpeechSynthesisVoice, rate: number, signal: AbortSignal,
  started: () => void, mouth: (level: number, pose?: number) => void): Promise<boolean> {
  if (signal.aborted || !interviewerVoice([voice], voice.lang.slice(0, 2).toLowerCase()) || text.length > 420) return false
  const synth = window.speechSynthesis
  if (!synth || synth.speaking || synth.pending || synth.paused || !window.SpeechSynthesisUtterance) return false
  return new Promise(resolve => {
    const line = new SpeechSynthesisUtterance(text)
    // Respect the selected speed and native intonation throughout the whole sentence.
    line.lang = voice.lang
    line.voice = voice
    line.rate = rate
    let word = ''
    let frame = 0, since = 0, done = false, wordDuration = Infinity
    let timeout = window.setTimeout(() => finish(false, true), 2200)
    const finish = (ok: boolean, cancel = false) => {
      if (done) return
      done = true
      clearTimeout(timeout)
      cancelAnimationFrame(frame)
      line.onstart = line.onend = line.onerror = line.onboundary = null
      signal.removeEventListener('abort', abort)
      if (cancel) synth.cancel()
      mouth(0)
      resolve(ok)
    }
    const abort = () => finish(false, true)
    // System voices expose word boundaries, not the raw waveform.
    const animate = (now: number) => {
      const t = Math.max(0, now - since) * rate
      const letter = word[Math.floor(t * word.length / wordDuration)] || ''
      const rounded = /[ou]/i.test(letter) || /ू|ो|ु|ौ/.test(letter)
      const spread = /[ei]/i.test(letter) || /ी|ि|े/.test(letter)
      // Native voices do not expose aligned samples. Stay still without a
      // word event rather than animating to an unrelated periodic signal.
      const pose = !letter || t >= wordDuration ? 0
        : /[bmpबमप]/i.test(letter) ? 4 : rounded ? 8 : spread ? 11
          : /[fvफव]/i.test(letter) ? 10 : /[aअआ]/i.test(letter) ? 6 : 5
      mouth(pose > 4 ? .48 : 0, pose)
      frame = requestAnimationFrame(animate)
    }
    line.onstart = () => {
      clearTimeout(timeout)
      timeout = window.setTimeout(() => finish(false, true), Math.max(15000, text.length * 190 / rate))
      started()
      since = performance.now()
      frame = requestAnimationFrame(animate)
    }
    line.onboundary = event => {
      if (event.name !== 'word') return
      since = performance.now()
      word = text.slice(event.charIndex).split(/\s/, 1)[0]
      wordDuration = Math.max(135, Math.min(word.length * 66, 850))
    }
    line.onend = () => finish(true)
    line.onerror = () => finish(false)
    signal.addEventListener('abort', abort, { once: true })
    try { synth.speak(line) } catch { finish(false) }
  })
}
