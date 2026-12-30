// Ease shut in 80 ms, hold for 24 ms and reopen over 150 ms.
export function blinkWeight(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0 || ms >= 254) return 0
  const t = ms < 80 ? ms / 80 : ms < 104 ? 1 : (254 - ms) / 150
  return t * t * (3 - 2 * t)
}

// The WAV may have an optional, padded fvm1 chunk. End times are in the
// audio's own clock, so seeking, a stall or a speed change needs no new timer.
export type LipCue = { end: number; pose: number }
export type Mouth = (level: number, pose?: number) => void

function soundShape(sound: string) {
  if (/^[mpb]$/u.test(sound)) return 4
  if (/^[fvʋ]$/u.test(sound)) return 10
  if (/^[wuʊʃʒʉy]$/u.test(sound)) return 9
  if (/^[ɒɔoøœ]$/u.test(sound)) return 8
  if (/^[æɑaɶ]$/u.test(sound)) return 7
  if (/^[ɛʌɐɜəɚɝɤ]$/u.test(sound)) return 6
  if (/^[szijɪeɨ]$/u.test(sound)) return 11
  if (/^[.,;:?!^$।]$/u.test(sound)) return 0
  return 5
}

export function readLipCues(bytes: ArrayBuffer): LipCue[] {
  if (bytes.byteLength < 44) return []
  const view = new DataView(bytes)
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return []
  const limit = view.getUint32(4, true) + 8
  if (limit > bytes.byteLength) return []
  let byteRate = 0, length = 0
  for (let offset = 12; offset + 8 <= limit;) {
    const id = view.getUint32(offset)
    const size = view.getUint32(offset + 4, true)
    offset += 8
    if (offset + size > limit) return []
    if (id === 0x666d7420 && size >= 16) byteRate = view.getUint32(offset + 8, true)
    if (id === 0x64617461) length = size
    if (id === 0x66766d31 && length && byteRate && size <= 262144) {
      try {
        const entries: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, offset, size)))
        if (!Array.isArray(entries) || !entries.length || entries.length > 8192) return []
        const cues: LipCue[] = []
        let last = 0
        for (const pair of entries) {
          if (!Array.isArray(pair) || pair.length !== 2) return []
          const [end, sound] = pair
          if (!Number.isSafeInteger(end) || end <= last || typeof sound !== 'string' || sound.length > 16) return []
          const duration = end - last
          last = end
          // Stress belongs to the next vowel. Length/diacritics prolong the previous sound.
          if (sound === 'ˈ' || sound === 'ˌ') continue
          const prior = cues.at(-1)
          let pose = soundShape(sound)
          if (/^[ːˑ\p{M}]$/u.test(sound)) pose = prior?.pose ?? 0
          if (sound === ' ') pose = duration > 135 ? 0 : 5
          if (pose === prior?.pose) prior.end = end
          else cues.push({ end, pose })
        }
        return Math.abs(length * 1000 / byteRate - last) <= 50 ? cues : []
      } catch { return [] }
    }
    offset += size + (size % 2)
  }
  return []
}

function cueIndex(cues: LipCue[], ms: number) {
  let lo = 0, hi = cues.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (ms < cues[mid].end) hi = mid
    else lo = mid + 1
  }
  return lo
}

export function poseAt(cues: LipCue[], ms: number) {
  return ms >= 0 ? cues[cueIndex(cues, ms)]?.pose ?? 0 : 0
}

// Lips prepare a seal or round before the following sound is heard. Start
// that movement slightly early so the rig reaches its target on the beat.
// Never shorten a stop consonant, cross a silence or skip a brief phoneme.
function articulatedPose(cues: LipCue[], ms: number) {
  const i = cueIndex(cues, ms)
  const current = cues[i], next = cues[i + 1]?.pose
  if (!current || ms < 0) return 0
  if (!next || current.pose === 0 || current.pose === 4 || current.pose === 10) return current.pose
  const duration = current.end - (cues[i - 1]?.end ?? 0)
  const lead = next === 4 ? 38 : next === 8 || next === 9 ? 32 : next === 10 ? 22 : 0
  return current.end - ms <= Math.min(lead, duration * .3) ? next : current.pose
}

// ARKit targets for a neutral face. Bilabials seal even when they carry
// little energy. Keep jaw and lip roll distinct from smiling or eyebrows.
export function lipWeights(pose: number, level: number): Record<string, number> {
  const strength = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0
  const effort = Math.sqrt(strength)
  let jaw = 0, close = 0, funnel = 0, pucker = 0, stretch = 0
  let press = 0, roll = 0, upper = 0, lower = 0
  if (pose === 4) {
    // /m b p/ — mouthClose counteracts jawOpen, it isn't a negative jaw.
    jaw = .02
    close = .02
    press = .23
  } else if (strength > 0) {
    switch (pose) {
      case 5: // Small consonant release
        jaw = .045 + .085 * effort
        break
      case 6: // Central vowels
        jaw = .11 + .20 * effort
        lower = .08 * effort
        break
      case 7: // Open vowel
        jaw = .20 + .28 * effort
        lower = .15 * effort
        upper = .045 * effort
        break
      case 8: // Open and rounded
        jaw = .12 + .19 * effort
        funnel = .29 + .12 * effort
        pucker = .12
        break
      case 9: // Narrow rounding, /w u/
        jaw = .055 + .095 * effort
        pucker = .36 + .16 * effort
        funnel = .15
        break
      case 10: // Lower lip meets the upper teeth
        jaw = .055
        roll = .34
        upper = .105
        break
      case 11: // Spread vowel, /i/
        jaw = .075 + .12 * effort
        stretch = .20 + .14 * effort
        upper = .08 * effort
        break
    }
  }
  return {
    jawOpen: jaw, mouthClose: close, mouthFunnel: funnel, mouthPucker: pucker,
    mouthRollLower: roll, mouthPressLeft: press, mouthPressRight: press,
    mouthStretchLeft: stretch, mouthStretchRight: stretch,
    mouthUpperUpLeft: upper, mouthUpperUpRight: upper,
    mouthLowerDownLeft: lower, mouthLowerDownRight: lower,
  }
}

// Legacy WAVs lack timing. Approximate broad articulation from the waveform
// rather than cycling the jaw or assuming every loud sound is a vowel.
export function playbackCue(samples: Float32Array, sampleRate: number, cues: LipCue[] = [], ms = 0) {
  let sum = 0, change = 0
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i]
    if (i) change += (samples[i] - samples[i - 1]) ** 2
  }
  const level = sum ? Math.min(1, Math.sqrt(sum / samples.length) * 9) : 0
  if (level < .012) return { level, pose: 0 }
  if (cues.length) return { level, pose: articulatedPose(cues, ms) }
  const brightness = sum ? Math.sqrt(change / sum) * sampleRate / (2 * Math.PI) : 0
  const pose = level < .045 ? 0
    : brightness > 3000 && level < .38 ? 10
    : brightness > 1800 ? 11
    : brightness > 320 && brightness < 620 && level > .24 ? 8
    : level > .45 ? 6 : 5
  return { level, pose }
}
