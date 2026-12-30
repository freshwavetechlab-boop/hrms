import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blinkWeight, lipWeights, readLipCues, playbackCue, poseAt } from '../src/services/interviewMotion.ts'

test('blink eases shut, holds briefly and reopens more slowly without frame steps', () => {
  assert.deepEqual([-1, 0, 20, 40, 80, 92, 104, 179, 254, 290, NaN].map(blinkWeight),
    [0, 0, .15625, .5, 1, 1, 1, .5, 0, 0, 0])
  for (let t = 1; t <= 254; t++) {
    const change = blinkWeight(t) - blinkWeight(t - 1)
    assert.ok(Math.abs(change) <= .019)
    assert.ok(t <= 80 ? change > 0 : t <= 104 ? change === 0 : change < 0)
  }
})

// One second of 16-bit mono audio, plus an odd-size chunk before the optional metadata.
function wav(timing) {
  const payload = Buffer.from(JSON.stringify(timing))
  const b = Buffer.alloc(32062 + payload.length + payload.length % 2)
  b.write('RIFF')
  b.writeUInt32LE(b.length - 8, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(16000, 24)
  b.writeUInt32LE(32000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(32000, 40)
  b.write('JUNK', 32044)
  b.writeUInt32LE(1, 32048)
  b.write('fvm1', 32054)
  b.writeUInt32LE(payload.length, 32058)
  payload.copy(b, 32062)
  return b
}

test('Piper timings follow actual playback, stress marks, vowels, closures, pauses and seeking', () => {
  const cues = readLipCues(wav([[50,'^'],[120,'ˈ'],[200,'u'],[230,'ː'],[295,'m'],[420,'i'],[520,'f'],[635,'ɔ'],[900,'p'],[1000,'$']]).buffer)
  assert.deepEqual([0,50,220,230,295,500,620,665,980,1300,80].map(ms => poseAt(cues,ms)), [0,9,9,4,11,10,8,4,0,0,9])
  const loud = new Float32Array(320).fill(.5)
  assert.deepEqual(playbackCue(loud, 16000, cues, 246), { level: 1, pose: 4 })
  assert.equal(playbackCue(loud, 16000, cues, 505).pose, 10)
})

test('legacy and malformed timing data never block audio', () => {
  for (const bad of [[], null, [[500,'p']], [[900,'t'],[700,'i'],[1000,'e']], [[1000,{}]], [[null,'a']], [[-1,'p']], [[1000, 'x'.repeat(256)]]]) {
    assert.deepEqual(readLipCues(wav(bad).buffer), [])
  }
  const corrupt = wav([[1000,'e']])
  corrupt.writeUInt32LE(999999, 32058)
  assert.deepEqual(readLipCues(corrupt.buffer), [])
  assert.deepEqual(readLipCues(new ArrayBuffer(20)), [])
  assert.deepEqual(playbackCue(new Float32Array(500), 16000), {level:0,pose:0})
  assert.equal(playbackCue(new Float32Array(128).fill(.12), 16000).pose, 6)
})

test('rig uses independent jaw, rounding, closure, lip roll and spread controls with a full neutral reset', () => {
  const atRest = lipWeights(0, 1)
  assert.ok(Object.values(atRest).every(n => n === 0))
  for (const pose of [0, 4, 5, 6, 7, 8, 9, 10, 11, 22]) {
    for (const level of [0, .2, .8, 1.7, NaN]) {
      const values = lipWeights(pose, level)
      assert.deepEqual(Object.keys(values), Object.keys(atRest))
      assert.ok(Object.values(values).every(n => n >= 0 && n <= .6))
      assert.equal(values.mouthStretchLeft, values.mouthStretchRight)
      assert.equal(values.mouthPressLeft, values.mouthPressRight)
    }
  }
  assert.deepEqual(lipWeights(7, 0), atRest)
  assert.ok(lipWeights(4, 0).mouthPressLeft > 0)
  assert.ok(lipWeights(7, .8).jawOpen > lipWeights(7, .2).jawOpen)
  assert.ok(lipWeights(7, .8).jawOpen > lipWeights(6, .8).jawOpen)
  assert.ok(lipWeights(9, .7).mouthPucker > lipWeights(8, .7).mouthPucker)
  assert.ok(lipWeights(8, .7).mouthFunnel > lipWeights(9, .7).mouthFunnel)
  assert.ok(lipWeights(10, .7).mouthRollLower > 0)
  assert.ok(lipWeights(11, .7).mouthStretchLeft > 0)
  assert.equal(lipWeights(11, .7).mouthPucker, 0)
})

test('lips prepare rounded vowels and stops without shortening a closure or anticipating through silence', () => {
  const cues = readLipCues(wav([[110,'^'],[200,'a'],[300,'m'],[490,'u'],[620,'i'],[850,'ɔ'],[1000,'$']]).buffer)
  const voiced = new Float32Array(320).fill(.08)
  const sample = ms => playbackCue(voiced, 16000, cues, ms).pose
  assert.deepEqual([95,111,165,180,296,305,570,600,855,1001].map(sample), [0,7,7,4,4,9,11,8,0,0])
  assert.equal(poseAt(cues, 180), 7)
  assert.equal(poseAt(cues, 600), 11)
  assert.equal(sample(167), 7)
  assert.equal(playbackCue(new Float32Array(320), 16000, cues, 150).pose, 0)
  assert.equal(playbackCue(new Float32Array(320).fill(.0002), 16000, cues, 310).pose, 0)
})

test('without alignment, brightness distinguishes a soft fricative, spread and round vowel approximations', () => {
  for (const rate of [16000, 48000]) {
    const shape = (hz, amp) => playbackCue(Float32Array.from({length: 512},
      (_, i) => amp * Math.sin(i * hz * 2 * Math.PI / rate)), rate).pose
    assert.equal(shape(3600, .033), 10)
    assert.equal(shape(2400, .1), 11)
    assert.equal(shape(450, .07), 8)
    assert.equal(shape(900, .115), 6)
    assert.equal(shape(900, .024), 5)
    assert.equal(shape(900, .001), 0)
  }
})
