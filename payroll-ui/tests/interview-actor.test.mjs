import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Texture, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { setupActor } from '../src/services/interviewActor.ts'

async function loadRig(textures) {
  // Exercise the shipped skeleton, face targets and animation curves on CPU.
  // Drop just the material maps in memory so Node needs no DOM or GPU.
  const bytes = readFileSync(new URL('../public/assets/frevopilot.glb', import.meta.url))
  const end = 20 + bytes.readUInt32LE(12)
  const doc = JSON.parse(bytes.toString('utf8', 20, end))
  doc.materials = doc.materials.map(() => ({}))
  bytes.fill(32, 20, end)
  bytes.write(JSON.stringify(doc), 20)
  const { scene, animations } = await new GLTFLoader().parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '')
  const actor = setupActor(scene, animations, textures)
  const face = scene.getObjectByName('Body')
  const joint = name => scene.getObjectByName('mixamorig' + name)
  const hand = () => joint('RightHand').getWorldPosition(new Vector3())
  const weight = name => face.morphTargetInfluences[face.morphTargetDictionary[name]]
  const run = (phase, frames, pose = 0, gesture = 'invite', reduced = false) => {
    for (let i = 0; i < frames; i++) {
      actor.advance(1/30, { phase, gesture, level: { current: pose ? .7 : 0 }, pose: { current: pose } }, reduced)
    }
  }
  return { actor, joint, hand, weight, run, scene }
}

test('portrait follows the head in depth and closes the lips when speech is interrupted', async () => {
  const textures = [new Texture(), new Texture(), new Texture()]
  let released = 0
  for (const texture of textures) texture.addEventListener('dispose', () => released++)
  const { actor, scene, run, hand } = await loadRig(textures)
  try {
    const face = scene.getObjectByName('InterviewerPortrait')
    assert.equal(scene.getObjectByName('Body').visible, false)
    assert.equal(scene.getObjectByName('Hair').visible, false)
    assert.equal(scene.getObjectByName('Skin_formal').visible, false)
    assert.equal(scene.getObjectByName('Outfit_formal').visible, false)
    const { position, detail } = face.geometry.attributes
    const point = i => new Vector3().fromBufferAttribute(position, i)
    const gap = () => point(13).distanceTo(point(14))
    run('idle', 2)
    const nose = point(1), wrist = hand()
    assert.ok(nose.z - point(234).z > .045)
    assert.ok(gap() < .001)
    run('speaking', 30, 7)
    assert.ok(gap() > .01)
    assert.ok(point(1).distanceTo(nose) > .002)
    assert.ok(hand().y - wrist.y > .2)
    assert.ok(detail.getZ(13) > .9)
    run('speaking', 2, 4)
    assert.ok(gap() < .001)
    run('speaking', 3, 6)
    assert.ok(gap() > .005)
    run('listening', 1)
    assert.ok(gap() < .001)
    assert.equal(detail.getZ(13), 0)
    run('listening', 17)
    assert.ok(detail.getZ(159) > .8, 'blink should use the measured eyelids')
    run('speaking', 1, 7, 'invite', true)
    assert.equal(detail.getZ(159), 0)
    assert.equal(detail.getZ(13), 0)
    assert.ok(position.array.every(Number.isFinite) && detail.array.every(Number.isFinite))
    assert.ok(face.geometry.index.array.every(i => i < position.count))
  } finally { actor.stop() }
  assert.equal(released, 3)
})

test('seated gesture keeps the leading hand above the supporting hand and both wrists inside their sleeves', async () => {
  const textures = [new Texture(), new Texture(), new Texture()]
  const { actor, run, scene } = await loadRig(textures)
  try {
    const geometry = name => scene.getObjectByName(name).geometry
    const right = geometry('RightPortraitHand'), left = geometry('LeftPortraitHand')
    assert.equal(scene.getObjectByName('PortraitBlazer').material.uniforms.cloth.value, textures[0])
    assert.equal(scene.getObjectByName('RightPortraitHand').material.uniforms.skin.value, textures[0])
    assert.equal(scene.getObjectByName('LeftPortraitHand').material.uniforms.skin.value, textures[2])
    const point = new Vector3()
    function inspect(side, hand) {
      const sleeve = geometry(side + 'Sleeve').attributes.position
      const wrist = new Vector3().fromBufferAttribute(sleeve, sleeve.count - 1)
      const pos = hand.attributes.position
      let distance = Infinity
      for (let i = 0; i < pos.count; i++) {
        point.fromBufferAttribute(pos,i)
        distance = Math.min(distance, point.distanceTo(wrist))
      }
      assert.ok(distance < 52, side + ' wrist should stay within the cuff')
      hand.computeBoundingBox()
      const bounds = hand.boundingBox
      assert.ok(bounds.max.z - bounds.min.z > 70)
      assert.ok(bounds.max.x - bounds.min.x > 160)
      return wrist
    }
    run('idle', 2)
    const rest = inspect('Right',right)
    const support = inspect('Left',left)
    assert.ok(rest.z - support.z > 64)
    const original = right.attributes.position.array.slice()
    for (const gesture of ['invite','explain','follow-up']) {
      let previous = rest
      let high = rest.y
      for (let i = 0; i < 115; i++) {
        run(i < 76 ? 'speaking' : 'listening', 1, 7, gesture)
        const current = inspect('Right',right)
        const still = inspect('Left',left)
        assert.ok(current.distanceTo(previous) < 46, 'avoid a snapped wrist')
        if (Math.abs(current.y - still.y) < 80) assert.ok(current.z - still.z > 60)
        high = Math.min(high, current.y)
        previous = current
      }
      assert.ok(high < rest.y - 100)
      assert.ok(previous.distanceTo(rest) < .001)
      assert.deepEqual(right.attributes.position.array, original)
    }
  } finally { actor.stop() }
})

test('the real interviewer rig carries speech, gestures and an interruption without a pose reset', async () => {
  const { actor, joint, hand, weight, run } = await loadRig()
  try {
    run('idle', 2)
    const rest = hand()
    const head = joint('Head').quaternion.clone()
    const neck = joint('Neck').quaternion.clone()
    run('speaking', 30, 7)
    const raised = hand()
    assert.ok(raised.y - rest.y > .2)
    assert.ok(weight('jawOpen') > .2)
    assert.ok(head.angleTo(joint('Head').quaternion) > .01)
    assert.ok(neck.angleTo(joint('Neck').quaternion) > .01)
    run('speaking', 3, 9)
    assert.ok(weight('mouthPucker') > .3)
    run('speaking', 2, 4)
    assert.ok(weight('jawOpen') < .035)
    run('listening', 1, 7)
    assert.equal(weight('jawOpen'), 0)
    assert.ok(hand().distanceTo(raised) < .13, 'the hand should settle instead of snapping')
    run('listening', 31)
    assert.ok(hand().distanceTo(rest) < .11)
    run('speaking', 25, 8, 'follow-up')
    assert.ok(weight('mouthFunnel') > .2)
    run('speaking', 1, 8, 'follow-up', true)
    assert.equal(weight('mouthFunnel'), 0)
    assert.equal(weight('eyeBlinkLeft'), 0)
    assert.ok(hand().distanceTo(rest) < .08)
  } finally { actor.stop() }
})
