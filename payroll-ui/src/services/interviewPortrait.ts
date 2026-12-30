import * as T from 'three'
import { fitTailoring } from './interviewTailoring.ts'
import { indices, targets, vertices } from './interviewPortraitData.ts'

// The photographs and the measured expression shapes share landmark indices.
// The first tile is the reference for both sets. Never apply a motion to the
// camera image itself. The office stays outside the WebGL scene.
const portraitWidth = 1254
const cell = 362
const pxPerMetre = 1640
const smooth = T.MathUtils.smoothstep
const samples = new Map(targets.map(row => [row[0], row]))
const bridge = samples.get(6)!
const tip = samples.get(1)!
const fit = vertices.map(([x, y, z, opacity = 1], i) => {
  const eyes = y < 275
  const dx = eyes ? x - (x < 628 ? 576 : 677) : x - 634
  const dy = eyes ? y - (x < 628 ? 232 : 227) : y - 331
  const distance = eyes ? Math.hypot(dx / 43, dy / 26) : Math.hypot(dx / 78, dy / 38)
  const row = samples.get(i)
  return {
    x, y, z, opacity, row, eyes, origin: eyes ? bridge : tip,
    paint: row ? 1 - smooth(distance, .63, 1) : 0,
    brow: eyes ? Math.max(0, 1 - Math.hypot(dx / 52, (dy + 30) / 20)) : 0,
    cheek: Math.max(0, 1 - Math.hypot((Math.abs(x - 632) - 60) / 36, (y - 306) / 60)),
    // The lower hair rests against the jacket as the neck turns.
    shoulder: smooth(y, 354, 547),
    region: row ? (eyes ? 1 - smooth(distance, .6, 1.4) : smooth(y, 284, 320)) : 0,
  }
})

type Expression = {
  pose: number; level: number; closure: number; smile: number; energy: number
  expression: number; gazeX: number; gazeY: number; transition: number; lift: number; beat: number
}

function bindJoint(root: T.Group, name: string) {
  const joint = root.getObjectByName('mixamorig' + name)!
  const inverseBind = joint.matrixWorld.clone().invert()
  const transform = new T.Matrix4()
  return () => transform.multiplyMatrices(joint.matrixWorld, inverseBind)
}

export function createPortrait(root: T.Group, portrait: T.Texture, expressions: T.Texture, hands: T.Texture) {
  root.updateMatrixWorld(true)
  root.getObjectByName('Hair')!.visible = false
  root.getObjectByName('Body')!.visible = false
  const head = bindJoint(root, 'Head'), shoulders = bindJoint(root, 'Spine2')
  const tailor = fitTailoring(root, portrait, hands)
  const geometry = new T.BufferGeometry()
  const position = new T.Float32BufferAttribute(new Float32Array(fit.length * 3), 3).setUsage(T.DynamicDrawUsage)
  const detail = new T.Float32BufferAttribute(new Float32Array(fit.length * 3), 3).setUsage(T.DynamicDrawUsage)
  const previous = new T.Float32BufferAttribute(new Float32Array(fit.length * 4), 4).setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('position', position)
  geometry.setAttribute('detail', detail)
  geometry.setAttribute('previous', previous)
  geometry.setAttribute('uv', new T.Float32BufferAttribute(fit.flatMap(v => [v.x / portraitWidth, v.y / portraitWidth]), 2))
  geometry.setAttribute('edge', new T.Float32BufferAttribute(fit.map(v => v.opacity), 1))
  geometry.setIndex(indices)
  portrait.flipY = expressions.flipY = false
  const material = new T.ShaderMaterial({
    uniforms: { portrait: { value: portrait }, expressions: { value: expressions } },
    transparent: true, side: T.DoubleSide, forceSinglePass: true,
    vertexShader: `
      attribute vec3 detail;
      attribute vec4 previous;
      attribute float edge;
      varying vec3 surface;
      varying vec3 patchUV;
      varying vec4 lastUV;
      void main(){
        surface = vec3(uv, edge);
        patchUV = detail;
        lastUV = previous;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
      }`,
    fragmentShader: `
      uniform sampler2D portrait;
      uniform sampler2D expressions;
      varying vec3 surface;
      varying vec3 patchUV;
      varying vec4 lastUV;
      void main(){
        vec3 base = texture2D(portrait, surface.xy).rgb;
        vec3 warmth = vec3(1.08,1.035,1.);
        vec3 accent = texture2D(expressions, patchUV.xy).rgb * warmth;
        vec3 previousColor = texture2D(expressions, lastUV.xy).rgb * warmth;
        float alpha = smoothstep(.05, .89, surface.z);
        float strands = (1. - smoothstep(.28, .77, base.g)) * smoothstep(.015, .34, surface.z);
        alpha = mix(alpha, strands, (1. - smoothstep(.325, .36, surface.y)) * (1. - smoothstep(.84, .99, surface.z)));
        alpha *= 1. - smoothstep(.302, .341, surface.y) * (1. - smoothstep(.09, .55, surface.z)) * smoothstep(.131, .15, abs(surface.x - .501));
        alpha *= 1. - smoothstep(.492, .511, surface.y);
        if(alpha < .01) discard;
        vec3 current = mix(base, accent, patchUV.z);
        gl_FragColor = vec4(mix(current, mix(base, previousColor, lastUV.z), lastUV.w), alpha);
      }`,
  })
  const face = new T.Mesh(geometry, material)
  face.name = 'InterviewerPortrait'
  face.frustumCulled = false
  root.add(face)
  const local = new T.Vector3(), moved = new T.Vector3()
  const displacement = new Float32Array(fit.length * 3)
  const rootInverse = new T.Matrix4()
  let lastMouth = 0, fromMouth = 0, remaining = 0
  const update = (state: Expression) => {
    root.updateMatrixWorld()
    rootInverse.copy(root.matrixWorld).invert()
    const cranial = head().premultiply(rootInverse), thoracic = shoulders().premultiply(rootInverse)
    tailor(thoracic, state.lift, state.beat, state.energy)
    const lid = 3 * state.closure
    const blink = Math.ceil(lid)
    const mouth = Number.isInteger(state.pose) && state.pose >= 4 && state.pose <= 11 ? state.pose : 0
    if (mouth !== lastMouth) {
      fromMouth = lastMouth
      lastMouth = mouth
      remaining = 1
    }
    remaining *= 1 - state.transition
    const force = .68 + .32 * Math.sqrt(T.MathUtils.clamp(state.level, 0, 1))
    for (let i = 0; i < fit.length; i++) {
      const { x, y, z, eyes, row, shoulder, region, paint, cheek, brow, origin } = fit[i]
      const tile = eyes ? blink : mouth
      const j = i * 3
      if (row) {
        const from = eyes ? Math.floor(lid) : fromMouth
        const before = 1 + (eyes || !from ? from : from - 3) * 3
        const index = 1 + (eyes || !tile ? tile : tile - 3) * 3
        const amount = region * (eyes || tile === 4 ? 1 : force)
        // Anchor the upper and lower face independently. Displace the jaw
        // in 3D, changing the tooth and lip material at the same rate.
        for (let k = 0; k < 3; k++) {
          let diff = row[index + k] - row[1 + k] - (origin[index + k] - origin[1 + k])
          if (eyes && blink !== from) {
            const prior = row[before + k] - row[1 + k] - (origin[before + k] - origin[1 + k])
            diff += (prior - diff) * (blink - lid)
          }
          const target = diff * amount * (k === 0 ? .99 : 1.14)
          displacement[j + k] += (target - displacement[j + k]) * (eyes ? 1 : state.transition)
        }
        detail.setXYZ(i, (tile % 4 + row[index] / cell) / 4, (Math.floor(tile / 4) + row[index + 1] / cell) / 3,
          tile ? paint : 0)
        previous.setXYZW(i, (from % 4 + row[before] / cell) / 4, (Math.floor(from / 4) + row[before + 1] / cell) / 3,
          from ? paint : 0, eyes ? blink - lid : remaining)
      }
      const gaze = eyes && !blink ? paint * 27 : 0
      const lift = brow * (state.expression * 1.45 + state.energy * 2.4) + cheek * (state.smile - .26) * 6
      local.set((x - 628 + displacement[j] + gaze * state.gazeX) / pxPerMetre,
        1.612 - (y - 229 + displacement[j + 1] - lift + gaze * state.gazeY) / pxPerMetre,
        .041 - (z + displacement[j + 2]) / pxPerMetre)
      moved.copy(local).applyMatrix4(cranial)
      if (shoulder) moved.lerp(local.applyMatrix4(thoracic), shoulder)
      position.setXYZ(i, moved.x, moved.y, moved.z)
    }
    position.needsUpdate = detail.needsUpdate = previous.needsUpdate = true
  }
  return { update, dispose: () => { portrait.dispose(); expressions.dispose(); hands.dispose() } }
}
