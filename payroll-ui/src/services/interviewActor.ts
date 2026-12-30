import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { blinkWeight, lipWeights } from './interviewMotion.ts'
import { createPortrait } from './interviewPortrait.ts'

export type Delivery = {
  phase: 'idle' | 'loading' | 'clarifying' | 'speaking' | 'listening' | 'transcribing'
  gesture?: 'invite' | 'explain' | 'follow-up'
  pose?: { current: number }
  level?: { current: number }
}

const damp = T.MathUtils.damp
const smooth = T.MathUtils.smoothstep

// Sections of the captured performance where the speaker stays in frame.
// Blend them over the standing idle take, never over an unrelated hand image.
const beats = [
  { name: 'Confident', start: .84, end: 7.7, speed: .83 },
  { name: 'Confident', start: 20.85, end: 27.1, speed: .86 },
  { name: 'Talk', start: 5.48, end: 9.55, speed: .9 },
  { name: 'Talk', start: 22, end: 25.9, speed: .88 },
]

export function setupActor(root: T.Group, clips: T.AnimationClip[], textures?: [T.Texture, T.Texture, T.Texture]) {
  const mixer = new T.AnimationMixer(root)
  const bone = (name: string) => root.getObjectByName('mixamorig' + name)!
  const head = bone('Head'), neck = bone('Neck'), hips = bone('Hips')
  const eyes = [bone('LeftEye'), bone('RightEye')]
  const arms = ['Left', 'Right'].map(side => ({
    upper: bone(side + 'Arm'), hand: bone(side + 'Hand'), inward: side === 'Left' ? -1 : 1,
  }))
  const wrist = new T.Vector3()
  const surfaces: T.Mesh[] = []
  root.traverse(node => {
    if (!(node instanceof T.Mesh)) return
    node.frustumCulled = false
    if (node.morphTargetInfluences) surfaces.push(node)
    const mat = node.material as T.MeshStandardMaterial
    mat.metalness = 0
    if (node.name === 'Hair') {
      mat.side = T.DoubleSide
      mat.transparent = true
      mat.alphaTest = .12
      mat.alphaToCoverage = false
      mat.roughness = .76
    } else if (node.name === 'Outfit_formal') {
      mat.color.set('#bcd3ff')
    } else {
      mat.roughness = .94
      mat.normalScale.multiplyScalar(.56)
    }
  })
  const portrait = textures && createPortrait(root, ...textures)
  const action = (name: string) => {
    const clip = T.AnimationClip.findByName(clips, name)
    if (!clip) throw new Error('Missing interviewer motion')
    return mixer.clipAction(clip)
  }
  const idle = action('Idle').play()
  idle.timeScale = .65
  const talk = action('Talk'), confident = action('Confident')
  const base = new T.Quaternion()
  const headRest = head.getWorldQuaternion(new T.Quaternion())
  const eyeRest = eyes.map(e => e.getWorldQuaternion(new T.Quaternion()))
  const tmp = new T.Quaternion(), parent = new T.Quaternion(), offset = new T.Euler()
  const worldTurn = (part: T.Object3D, target: T.Quaternion, weight: number) => {
    part.parent!.getWorldQuaternion(parent).invert()
    part.quaternion.slerp(parent.multiply(target), weight)
  }
  const morph = (shape: string, value: number, factor = 1) => {
    for (const mesh of surfaces) {
      const index = mesh.morphTargetDictionary![shape]
      if (index !== undefined) {
        const w = mesh.morphTargetInfluences!
        w[index] += (value - w[index]) * factor
      }
    }
  }
  let clock = 0, blink = 1.8, glance = 1, gazeX = 0, gazeY = 0
  let nod = -2, nextNod = 0, listening = false, engaged = 0
  let lastVoice = -5, beat = 0, lift = 0, energy = 0, expression = 0
  let speaking = false, active: T.AnimationAction | undefined
  let nextBeat = 0, alternate = 0
  const advance = (dt: number, delivery: Delivery, reduced: boolean) => {
    const { phase, gesture = 'invite' } = delivery
    const voice = !reduced && phase === 'speaking'
    const level = voice ? delivery.level?.current ?? 0 : 0
    const pose = voice ? delivery.pose?.current ?? 0 : 0
    clock += dt
    if (voice !== speaking) {
      speaking = voice
      lastVoice = -5
      nextBeat = clock
    }
    if (listening !== (phase === 'listening')) {
      listening = phase === 'listening'
      nextNod = clock + .85 + Math.random() * .45
    }
    if (voice && level > .04) lastVoice = clock
    const inPhrase = clock - lastVoice < .26
    if (inPhrase && clock >= nextBeat && !active) {
      beat = gesture === 'explain' ? 1 : gesture === 'follow-up' ? 2 : alternate++ % 2 ? 3 : 0
      const take = beats[beat]
      active = (take.name === 'Talk' ? talk : confident).reset().play()
      active.time = take.start
      nextBeat = clock + (take.end - take.start) / take.speed + .95
    }
    if (active) {
      // Follow a continuous arc in either direction, even for a mid-word interruption.
      const raising = inPhrase && active.time < beats[beat].end
      lift = reduced ? 0 : T.MathUtils.clamp(lift + dt * (raising ? 1.78 : -1.46), 0, 1)
      active.timeScale = beats[beat].speed * (.91 + .24 * energy)
      active.setEffectiveWeight(smooth(lift, 0, 1))
      if (!lift) { active.stop(); active = undefined }
    }
    idle.setEffectiveWeight(1 - smooth(lift, 0, 1))
    // Let the mixer restore the captured joints before applying additive
    // gaze and nods. Use the same neutral frame for reduced motion.
    if (reduced) mixer.setTime(0)
    else mixer.update(dt)
    hips.position.x *= .34
    // The source actor sometimes gestures to an audience off to one side.
    // Turn the whole arm inward at the shoulder for a one-on-one interview.
    if (lift > 0) for (const { upper, hand, inward } of arms) {
      const reach = Math.abs(hand.getWorldPosition(wrist).x)
      const angle = inward * .42 * lift * smooth(reach, .16, .37)
      tmp.setFromEuler(offset.set(0, angle, 0)).multiply(upper.getWorldQuaternion(base))
      worldTurn(upper, tmp, 1)
    }
    energy = damp(energy, level, 12, dt)
    engaged = damp(engaged, listening ? 1 : 0, 4, dt)
    expression = damp(expression, inPhrase ? 1 : 0, 5, dt)

    if (clock > blink + .26) blink = clock + 2.5 + Math.random() * 4.2
    if (clock > glance) {
      gazeX = (Math.random() - .5) * .054
      gazeY = (Math.random() - .5) * .032
      glance = clock + .6 + Math.random() * 2
    }
    if (listening && clock > nextNod) {
      nod = clock
      nextNod = clock + 4.5 + Math.random() * 4
    }
    const nodTime = clock - nod
    const dip = reduced ? 0 : engaged * (smooth(nodTime, 0, .24) - smooth(nodTime, .24, .72))
    const tilt = reduced ? 0 : .035 * engaged + (gesture === 'follow-up' ? -.032 : .014) * expression
    // In this rig neck Z is local pitch. Pull the captured head rotation
    // toward the listener, leaving slight turns and shoulder follow-through.
    neck.rotateZ(dip * .042)
    offset.set(.038 + dip * .094 + energy * .046, 0, tilt)
    base.setFromEuler(offset).multiply(headRest)
    worldTurn(head, base, .8)
    for (const [index, eye] of eyes.entries()) {
      offset.set(reduced ? 0 : gazeY, (index ? .016 : -.016) + (reduced ? 0 : gazeX), 0)
      worldTurn(eye, tmp.setFromEuler(offset).multiply(eyeRest[index]), .92)
    }

    const transition = !voice ? 1 : 1 - Math.exp(-dt * (pose === 4 ? 95 : 35))
    const closure = reduced ? 0 : blinkWeight((clock - blink) * 1000)
    const smile = reduced ? .27 : .31 + .10 * engaged + .03 * Math.sin(clock * 1.65) - expression * .19
    if (portrait) {
      portrait.update({ pose, level, closure, smile, transition, lift, beat, energy: reduced ? 0 : energy,
        expression: reduced ? 0 : expression, gazeX: reduced ? 0 : gazeX, gazeY: reduced ? 0 : gazeY })
      return
    }
    const lips = lipWeights(pose, level)
    // This rig has a small resting lip gap and a shallow jaw target.
    lips.jawOpen *= 1.18
    for (const key in lips) morph(key, lips[key], transition)
    morph('browInnerUp', reduced ? 0 : .06 + energy * .18 + expression * (gesture === 'explain' ? .16 : .03))
    for (const side of ['Left', 'Right']) {
      morph('eyeBlink' + side, closure)
      morph('cheekSquint' + side, smile * .47)
      morph('mouthSmile' + side, smile)
      morph('browOuterUp' + side, reduced ? 0 : (side === 'Left' ? .14 : .09) * expression + energy * .1)
    }
  }
  return { advance, stop: () => { portrait?.dispose(); mixer.stopAllAction(); mixer.uncacheRoot(root) } }
}

function disposeModel(root: T.Group) {
  const textures = new Set<T.Texture>()
  root.traverse(node => {
    if (!(node instanceof T.Mesh)) return
    node.geometry.dispose()
    if (node instanceof T.SkinnedMesh) node.skeleton.dispose()
    for (const value of Object.values(node.material)) if (value instanceof T.Texture) textures.add(value)
    node.material.dispose()
  })
  textures.forEach(t => { t.dispose(); (t.image as ImageBitmap | null)?.close?.() })
}

export async function mountInterviewer(canvas: HTMLCanvasElement, url: string,
  read: () => Delivery & { wide: boolean }, signal: AbortSignal, failed: () => void,
  portraitUrl = '/assets/frevopilot-camera.webp', expressionsUrl = '/assets/frevopilot-face.webp',
  handUrl = '/assets/frevopilot-hands.webp') {
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const context = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' })
  if (!context) throw new Error('WebGL unavailable')
  const loader = new T.TextureLoader()
  const [response, portrait, expressions, hands] = await Promise.all([
    fetch(url, { signal }), loader.loadAsync(portraitUrl), loader.loadAsync(expressionsUrl), loader.loadAsync(handUrl),
  ])
  if (!response.ok) throw new Error('Avatar unavailable')
  const model = await new GLTFLoader().parseAsync(await response.arrayBuffer(), '')
  if (signal.aborted) { portrait.dispose(); expressions.dispose(); hands.dispose(); disposeModel(model.scene); return }
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(23, 1, .1, 10)
  const renderer = new T.WebGLRenderer({ canvas, context, alpha: true, antialias: true })
  renderer.toneMapping = T.NeutralToneMapping
  const key = new T.DirectionalLight(0xfff6ee, 2.2)
  key.position.set(-2, 2.6, 3)
  const rim = new T.DirectionalLight(0xfff5de, 2.15)
  rim.position.set(1.5, 2, -2)
  const fill = new T.HemisphereLight(0xedf4ff, 0xffefec, 1.75)
  scene.add(model.scene, key, fill, rim)
  const actor = setupActor(model.scene, model.animations, [portrait, expressions, hands])
  let frame = 0, last = 0, width = 0, height = 0
  const observer = new ResizeObserver(() => { width = 0; invalidate() })
  const dispose = () => {
    cancelAnimationFrame(frame)
    observer.disconnect()
    motion.removeEventListener('change', invalidate)
    canvas.removeEventListener('webglcontextlost', failed)
    actor.stop()
    disposeModel(model.scene)
    renderer.dispose()
  }
  const draw = (now: number) => {
    const data = read()
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (!w || !h) return
    if (w !== width || h !== height) {
      width = w; height = h
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2, 1280 / Math.max(w,h)))
      renderer.setSize(w, h, false)
      camera.aspect = w / h
    }
    const span = data.wide ? T.MathUtils.clamp(.57 / camera.aspect, .815, .87) : T.MathUtils.clamp(.4 / camera.aspect, .46, .63)
    camera.position.set(0, 1.47, 4)
    camera.lookAt(0, 1.755 - span * .46, .02)
    camera.fov = T.MathUtils.radToDeg(2 * Math.atan(span / 8))
    camera.updateProjectionMatrix()
    actor.advance(last ? T.MathUtils.clamp((now - last) / 1000, 0, .1) : 1/60, data, motion.matches)
    renderer.render(scene, camera)
    last = now
  }
  function tick(now: number) {
    frame = 0
    if (signal.aborted) return
    try {
      if (!last || now - last >= 1000 / (read().phase === 'speaking' ? 60 : 30) - 1) draw(now)
      if (!motion.matches && width) wake()
    } catch { failed() }
  }
  function wake() {
    if (!frame && !signal.aborted) frame = requestAnimationFrame(tick)
  }
  function invalidate() {
    last = 0
    wake()
  }
  signal.addEventListener('abort', dispose, { once: true })
  motion.addEventListener('change', invalidate)
  canvas.addEventListener('webglcontextlost', failed)
  observer.observe(canvas)
  draw(performance.now())
  wake()
  return invalidate
}
