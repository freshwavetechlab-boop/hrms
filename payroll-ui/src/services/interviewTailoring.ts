import * as T from 'three'
import { fitHands } from './interviewHands.ts'

const smooth = T.MathUtils.smoothstep
const lerp = T.MathUtils.lerp
const V = T.Vector3
const sides = 48
const turn = Math.PI * 2

// The seated camera portrait is the common calibration for the clavicles,
// sleeves, cuff openings and wrists. Coordinates here are in portrait pixels.
// +y points down and +z points towards the interviewer camera.
function surface(root: T.Group, name: string, material: T.Material, rows: number) {
  const geometry = new T.BufferGeometry()
  const count = (sides + 1) * rows
  const positions = new T.BufferAttribute(new Float32Array(count * 3), 3)
  const uv = new T.BufferAttribute(new Float32Array(count * 2), 2)
  const shade = new T.BufferAttribute(new Float32Array(count), 1)
  const index: number[] = []
  for (let r = 1; r < rows; r++) for (let k = 0; k < sides; k++) {
    const a = (r - 1) * (sides + 1) + k, b = a + sides + 1
    index.push(a, b, a + 1, a + 1, b, b + 1)
  }
  geometry.setIndex(index)
  geometry.setAttribute('position', positions)
  geometry.setAttribute('uv', uv)
  geometry.setAttribute('shade', shade)
  const mesh = new T.Mesh(geometry, material)
  mesh.name = name
  mesh.frustumCulled = false
  root.add(mesh)
  return { positions, uv, shade }
}

function jacket(root: T.Group, material: T.Material) {
  // Height, half-width, front depth and back depth of each tailored section.
  const seams = [
    [446, 121, -68, -151], [461, 177, -50, -188], [478, 231, -32, -214],
    [499, 286, -16, -226], [529, 292, -5, -231], [565, 280, 5, -231],
    [598, 266, 20, -233], [641, 261, 47, -241], [702, 263, 86, -241],
    [749, 262, 107, -247], [788, 261, 112, -248], [838, 255, 104, -250],
    [879, 253, 93, -254], [929, 262, 91, -259], [968, 276, 98, -260],
    [988, 275, 79, -263], [1006, 279, 73, -264], [1034, 286, 72, -268],
    [1100, 312, 93, -270], [1190, 347, 112, -270], [1350, 355, 114, -271],
  ]
  const { positions, uv, shade } = surface(root, 'PortraitBlazer', material, seams.length)
  for (const [j, [y, radius, front, back]] of seams.entries()) {
    for (let i = 0; i <= sides; i++) {
      const t = turn * i / sides
      const w = Math.sin(t), d = Math.cos(t)
      const idx = j * (sides + 1) + i
      const x = 635 + radius * w
      const depth = lerp(back, front, (d + 1) / 2)
      positions.setXYZ(idx, x, y, depth)
      // Fold the side seam under the arm. The original joined hands cover
      // part of the hem, so continue that fabric down behind the wrists.
      const limit = 275 - smooth(y, 501, 730) * 46 - smooth(y, 814, 950) * 21 - smooth(y, 923, 1004) * 33
      const sample = 635 + T.MathUtils.clamp(x - 635, -limit, limit)
      const v = y > 970 ? 970 - (y - 970) * .24 : y
      uv.setXY(idx, sample / 1254, v / 1254)
      shade.setX(idx, (1 - .14 * smooth(Math.abs(w), .69, 1)) * (1 - .18 * smooth(y, 860, 1050)))
    }
  }
  // The crossed knee hides the edge of the jacket while the arms rise.
  const lap = surface(root, 'SeatedLap', material, 19)
  for (let j = 0; j <= 18; j++) for (let k = 0; k <= sides; k++) {
    const i = j * (sides + 1) + k, a = turn * k / sides
    const d = Math.cos(a), w = Math.sin(a), y = 1005 + j * 24
    const spread = Math.sqrt(1 - Math.pow(1 - Math.min(j / 7, 1), 2))
    const x = 636 + 355 * w * spread
    lap.positions.setXYZ(i, x, y + w * w * 58 * spread * spread, 156 + 133 * spread * d)
    lap.uv.setXY(i, (618 + 222 * spread * w) / 1254, (1148 + Math.min(j, 10) * 9) / 1254)
    lap.shade.setX(i, .54 + .45 * smooth(j, 0, 6) * Math.max(0, d))
  }
}

function chair(base: T.Group, material: T.Material) {
  // Stationary chair. Use the exposed upholstery on the left edge of
  // the portrait to cover the areas normally hidden behind the shoulders.
  const back = surface(base, 'ChairBack', material, 14)
  for (let j = 0; j < 14; j++) for (let k = 0; k <= sides; k++) {
    const i = j * (sides + 1) + k, a = turn * k / sides
    const w = Math.sin(a), d = Math.cos(a)
    const scale = 1 - Math.pow(Math.max(0,1-j / 5),3) * .116
    const y = 431 + (j < 5 ? 1.9 * j * j : 48 + (j-5) * 101) + w * w * 7
    back.positions.setXYZ(i,633 + 329 * w * scale,y,-367 + d * 68)
    back.uv.setXY(i, (376 + 31 * w) / 1254,(445 + Math.min(19,j*2)) / 1254)
    back.shade.setX(i,.79 + .16 * Math.abs(w))
  }
  for (const side of [-1,1]) {
    const rest = surface(base, side < 0 ? 'LeftArmrest' : 'RightArmrest',material,17)
    for (let j = 0; j <= 16; j++) for (let k = 0; k <= sides; k++) {
      const i = j * (sides + 1) + k, a = turn * k / sides
      const arc = Math.min(1,j/9) * Math.PI/2
      const z = -201 + j * 27, w = Math.sin(a), d = Math.cos(a)
      const x = 629 + side * (300 + 119 * Math.sin(arc) + 24 * w)
      const y = 1019 + (1 - Math.cos(arc)) * 96 + Math.max(0,j-9)*42 + d * 28
      rest.positions.setXYZ(i,x,y,z)
      rest.uv.setXY(i,(222 - 16 * w) / 1254,(1110 + 30 * d) / 1254)
      rest.shade.setX(i,.7 + .25 * w)
    }
  }
}

function sleeve(root: T.Group, material: T.Material, side: number) {
  const name = side < 0 ? 'Right' : 'Left'
  const upper = [
    // Centre offset from midline, height, depth, radius across arm and towards camera.
    [282, 499, -121, 6, 9], [283, 506, -116, 16, 31], [285, 520, -108, 25, 55],
    [287, 542, -103, 32, 70], [288, 568, -99, 39, 79], [289, 616, -94, 48, 84],
    [291, 684, -83, 59, 89], [293, 724, -73, 64, 88], [294, 748, -68, 66, 89],
    [295, 766, -63, 65, 90], [296, 813, -39, 72, 90], [296, 843, -24, 74, 90],
    [296, 872, -7, 77, 92], [296, 892, 5, 77, 87],
  ]
  const steps = 18
  const { positions, uv, shade } = surface(root, name + 'Sleeve', material, upper.length + steps + 1)
  positions.setUsage(T.DynamicDrawUsage)
  const elbow = new V(), axis = new V(), radial = new V(), forward = new V(), mid = new V()
  const across = new V(side, 0, 0), down = new V(0, 1, 0), inward = new V(-side, 0, .34).normalize()
  const pt = new V(), arm = new V(), wrist = new V()
  const row = (j: number, r: number, depth: number, v: number, width: number, light = 1) => {
    for (let k = 0; k <= sides; k++) {
      const i = j * (sides + 1) + k, angle = turn * k / sides
      const w = Math.sin(angle), d = Math.cos(angle)
      pt.copy(mid).addScaledVector(radial, w * r).addScaledVector(forward, d * depth)
      positions.setXYZ(i, pt.x, pt.y, pt.z)
      if (baked) continue
      const forearm = smooth(j,upper.length,upper.length+steps-2)
      uv.setXY(i, (635 + side * (280 + smooth(v, 515, 744) * 13 - forearm * 52 + w * width)) / 1254,
        (v + forearm * (51 + w * 25)) / 1254)
      shade.setX(i, light * (.80 + .2 * Math.max(0, d)))
    }
  }
  let baked = false
  return (reach: number, raise: number, wave: number, spread: number) => {
    // Keep the elbow near the ribs and preserve the forearm's length on
    // its way up from the lap. Shoulder and cuff are in the same space.
    elbow.set(635 + side * (296 + 16 * reach), 892 - raise * 33, 5 + reach * 15)
    const x = 635 + side * (side < 0 ? 175 : 162) + side * spread * 60
    const y = (side < 0 ? 1048 : 1041) - raise * 180 + wave
    const length = side < 0 ? 444 : 352
    const z = elbow.z + Math.sqrt(length * length - (elbow.x - x) ** 2 - (elbow.y - y) ** 2)
    wrist.set(x, y, z)
    arm.subVectors(wrist, elbow).normalize()
    for (let j = 0; j < upper.length; j++) {
      const [distance, v, depth, radius, size] = upper[j]
      const progress = smooth(v, 535, 892)
      mid.set(635 + side * (distance + reach * 16 * progress), v - 33 * raise * progress, depth + 15 * reach * progress)
      axis.copy(down).lerp(arm, smooth(v, 770, 913) * .47).normalize()
      radial.copy(across).addScaledVector(axis, -axis.dot(across)).normalize()
      forward.crossVectors(radial, axis).multiplyScalar(side)
      row(j, radius, size, v, Math.max(1, radius - 11))
    }
    for (let j = 0; j <= steps; j++) {
      const t = Math.min(j / (steps - 2), 1)
      const fold = Math.sin(t * 27) * (1 - t) * 3
      const radius = 79 - 14 * t + fold
      mid.copy(elbow).lerp(wrist, t)
      axis.copy(down).lerp(arm, .46 + .54 * smooth(t, 0, .37)).normalize()
      axis.lerp(inward,.84 * smooth(t,.56,1)).normalize()
      radial.copy(across).addScaledVector(axis, -axis.dot(across)).normalize()
      forward.crossVectors(radial, axis).multiplyScalar(side)
      if (j === steps) mid.addScaledVector(arm, -8)
      const cuff = j > steps - 2
      const width = cuff ? j === steps ? 0 : radius - 5 : radius
      row(upper.length + j, width, width * .96, 892 + 62 * t, 43, cuff ? .38 : 1)
    }
    baked = true
    positions.needsUpdate = true
    return { wrist, arm }
  }
}

export function fitTailoring(root: T.Group, portrait: T.Texture, hands: T.Texture) {
  const suit = root.getObjectByName('Outfit_formal')!
  suit.visible = false
  const body = new T.Group()
  body.name = 'SeatedInterviewer'
  body.matrixAutoUpdate = false
  root.add(body)
  const reference = new T.Matrix4().makeScale(1 / 1640, -1 / 1640, 1 / 1640)
    .setPosition(-628 / 1640, 1.612 + 229 / 1640, 0)
  const chairBase = new T.Group()
  chairBase.matrixAutoUpdate = false
  chairBase.matrix.copy(reference)
  root.add(chairBase)
  const leading = new V(), supported = new V()
  const seat = new T.Matrix4()
  const cloth = new T.ShaderMaterial({
    uniforms: { cloth: { value: portrait }, aHand: { value: leading }, bHand: { value: supported }, seat: {value: seat} }, side: T.DoubleSide,
    vertexShader: `
      uniform mat4 seat;
      attribute float shade;
      varying vec3 location;
      varying vec3 fabric;
      void main() {
        location = position;
        fabric = vec3(uv,shade);
        vec4 p = vec4(position,1.);
        float support = smoothstep(590.,1050.,position.y);
        gl_Position = projectionMatrix * viewMatrix * mix(modelMatrix * p,seat * p,support);
      }`,
    fragmentShader: `
      uniform sampler2D cloth;
      uniform vec3 aHand, bHand;
      varying vec3 location;
      varying vec3 fabric;
      float shadow(vec3 p) {
        vec3 q = p - location;
        float near = 1. - smoothstep(65.,350.,q.z);
        vec2 spread = vec2(162.,76.) + max(0.,q.z) * .17;
        return .29 * near * smoothstep(-8.,42.,q.z) * (1. - smoothstep(.0,1.,length((q.xy + vec2(13.,24.))/spread)));
      }
      void main() {
        float ambient = 1. - shadow(aHand) - shadow(bHand);
        gl_FragColor = vec4(texture2D(cloth, fabric.xy).rgb * fabric.z * ambient, 1.);
      }`,
  })
  jacket(body, cloth)
  chair(chairBase, cloth)
  root.getObjectByName('Skin_formal')!.visible = false
  const renderHands = fitHands(body, portrait, hands, seat)
  const arms = [-1, 1].map(side => {
    const bone = root.getObjectByName('mixamorig' + (side < 0 ? 'Right' : 'Left') + 'Hand')!
    return { side, bone, sleeve: sleeve(body, cloth, side), point: new V() }
  })
  return (spine: T.Matrix4, lift: number, beat: number, energy: number) => {
    // Anchor the lap and resting wrists in the chair's space, even when
    // the captured standing performance shifts its weight between feet.
    seat.multiplyMatrices(root.matrixWorld, reference)
    body.matrix.multiplyMatrices(spine, reference)
    body.matrixWorldNeedsUpdate = true
    for (const { side, bone, sleeve, point } of arms) {
      point.setFromMatrixPosition(bone.matrixWorld)
      const reach = smooth(lift, 0, 1) * (side < 0 ? 1 : beat === 1 ? 0 : beat === 2 ? .53 : .08)
      const emphasis = .73 * smooth(point.y, 1.03, 1.29) + .27 * energy
      const raise = reach * (.65 + .37 * emphasis)
      const spread = reach * (.50 + .7 * smooth(Math.abs(point.x), .14, .34))
      const { wrist, arm } = sleeve(reach, raise, reach * T.MathUtils.clamp((1.18 - point.y) * 320, -50, 47), spread)
      renderHands(side, wrist, arm, reach, spread, emphasis)
      const shadow = side < 0 ? leading : supported
      shadow.copy(wrist)
      shadow.x -= side * 123
      shadow.y -= reach * 65
      shadow.z += 55
    }
  }
}
