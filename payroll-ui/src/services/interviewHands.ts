import * as T from 'three'

const { smoothstep } = T.MathUtils
const V = T.Vector3

// Hand sections measured from the interviewer's two reference poses.
// Source x, upper/lower contour, centre depth and thickness radius.
// Fingers in the supported hand are curled around the knee. The other
// hand is free to articulate from the knuckles during a speech beat.
type Section = [number, number, number, number, number]
const leading: Section[][] = [
  [[399,1041,1080,-63,23],[416,1031,1097,-47,29],[435,1026,1105,-29,32],
    [458,1023,1110,-12,36],[479,1021,1112,0,38],[510,1027,1110,7,38],
    [534,1028,1115,12,43],[549,1022,1113,17,46],[561,1012,1109,17,49],
    [573,1002,1101,16,50],[587,998,1094,14,49],[601,988,1091,11,46],
    [617,986,1083,4,36],[641,1009,1072,-6,22],[658,1049,1051,-16,1]],
  // Thumb
  [[536,1033,1050,-5,7],[578,1009,1054,-24,18],[627,993,1035,-29,22],
    [662,984,1014,-19,16],[674,984,1010,-19,14],[685,990,1009,-20,12],
    [697,993,1008,-20,9],[701,996,1006,-20,6],[702,999,1001,-20,1]],
  // Index, middle, ring, little finger
  [[574,1003,1033,10,14],[591,993,1024,18,18],[609,982,1019,18,22],
    [624,983,1015,18,20],[650,990,1023,17,18],[672,999,1034,14,17],
    [697,1013,1048,9,16],[716,1030,1061,2,14],[726,1042,1070,0,13],
    [733,1051,1071,-2,11],[738,1058,1069,-4,6],[739,1063,1065,-5,1]],
  [[549,1025,1067,20,16],[570,1007,1041,25,20],[585,999,1035,30,22],
    [611,1005,1039,32,20],[638,1014,1045,31,19],[659,1021,1054,29,18],
    [684,1036,1070,24,17],[707,1053,1083,18,15],[721,1062,1089,14,12],
    [730,1071,1088,11,9],[734,1076,1084,9,5],[735,1079,1081,8,1]],
  [[545,1047,1081,20,14],[572,1031,1064,26,21],[608,1034,1065,29,19],
    [636,1041,1075,29,18],[665,1052,1084,25,18],[689,1063,1091,20,15],
    [708,1072,1095,14,11],[715,1078,1093,12,8],[718,1084,1088,10,1]],
  [[545,1071,1102,14,14],[567,1062,1095,21,18],[595,1062,1089,23,15],
    [620,1067,1092,21,14],[644,1075,1095,17,12],[662,1080,1095,14,8],[667,1083,1093,13,6],[669,1087,1089,12,1]],
]

const supported: Section[][] = [
  [[995,252,268,-54,24],[988,248,272,-32,27],[983,245,272,-15,31],
    [973,241,271,0,33],[961,241,275,9,36],[946,242,270,14,38],
    [930,242,267,17,35],[923,240,268,18,34],[915,242,270,17,32],
    [902,249,269,11,29],[891,257,276,3,23],[882,267,281,-4,16],
    [879,272,281,-7,12],[877,275,280,-9,7],[876,277,278,-10,1]],
  [[915,251,265,18,9],[903,257,271,24,13],[891,267,280,18,14],
    [888,271,284,16,12],[884,275,285,14,10],[882,277,284,12,8],
    [880,279,283,10,6],[879.5,280,281,9,1]],
  [[923,250,264,18,15],[915,255,268,23,14],[904,264,277,15,13],
    [898,269,279,9,10],[895,271,278,7,7],[893,273,276,6,4],[892.6,274,275,5,1]],
]

function modelHand(body: T.Group, side: number, texture: T.Texture, portrait: T.Texture, seat: T.Matrix4) {
  const right = side < 0
  const sections = right ? leading : supported
  const points: number[] = [], uv: number[] = [], shade: number[] = [], index: number[] = []
  const wristUV: number[] = [], bend: number[] = []
  const scale = right ? 1 : 2.36
  const rings = 24
  for (const [part, rows] of sections.entries()) {
    const curve = new T.CatmullRomCurve3(rows.map(([x,top,bottom,z]) =>
      new V(x,(top + bottom) / 2,z)),false,'catmullrom',.32)
    const radii = new T.CatmullRomCurve3(rows.map(([,top,bottom,,r]) =>
      new V((bottom-top) / 2,r,0)),false,'catmullrom',.32)
    const steps = (rows.length - 1) * 3
    for (let i = 0; i <= steps; i++) {
      const c = curve.getPoint(i/steps), r = radii.getPoint(i/steps)
      for (let j = 0; j < rings; j++) {
        const a = j * Math.PI * 2 / rings, elevation = Math.sin(a), depth = Math.cos(a)
        const d = j === rings - 1 ? 1 - rings : 1
        const k = points.length / 3
        const x = right ? c.x - 465 : (974 - c.x) * scale
        const y = (c.y - (right ? 1065 : 256) + elevation * r.x) * scale + (right && part === 1 ? 10 : 0)
        const band = !right && part === 0 ? 1 - smoothstep(x,30,74) : 0
        const z = c.z + (r.y + band * 5) * depth
        points.push(x,y,z)
        wristUV.push((851 - x) / 1254,(1064 + y) / 1254,band)
        // Follow the curve of flexion from the index to the little finger.
        // Keep the fingertips clear of each other on the return stroke.
        bend.push(right && part > 1 ? smoothstep(x,139,242) * (part - 2) / 3 : 0)
        let sourceY = c.y + r.x * elevation * (part ? .86 : .94)
        // The other hand touches the lower edge of the palm in the
        // reference. Keep its nail and shadow off the raised hand.
        if (right && part === 0) sourceY = Math.min(sourceY, 1109 - 23 * smoothstep(c.x,535,599))
        uv.push(c.x / (right ? 1254 : 1448), sourceY / (right ? 1254 : 1086))
        const shadow = .70 + .30 * smoothstep(x,-16,56)
        shade.push((.64 + .36 * smoothstep(depth,-.3,.71)) * (right ? 1 : .98) * shadow)
        if (i) index.push(k-rings,k,k+d,k-rings,k+d,k+d-rings)
      }
    }
  }
  const geometry = new T.BufferGeometry()
  const position = new T.Float32BufferAttribute(points,3).setUsage(T.DynamicDrawUsage)
  geometry.setIndex(index)
  geometry.setAttribute('position',position)
  geometry.setAttribute('uv',new T.Float32BufferAttribute(uv,2))
  geometry.setAttribute('wristUV',new T.Float32BufferAttribute(wristUV,3))
  geometry.setAttribute('shade',new T.Float32BufferAttribute(shade,1))
  const material = new T.ShaderMaterial({
    side: T.DoubleSide, uniforms: { skin: {value: texture}, portrait: {value: portrait}, seat: {value: seat}, support: {value: 1} },
    vertexShader: `
      uniform mat4 seat;
      uniform float support;
      attribute float shade;
      attribute vec3 wristUV;
      varying vec3 cuff;
      varying vec3 samplePoint;
      void main() {
        samplePoint = vec3(uv,shade);
        cuff = wristUV;
        vec4 p = vec4(position,1.);
        gl_Position = projectionMatrix * viewMatrix * mix(modelMatrix * p,seat * p,support);
      }`,
    fragmentShader: `
      uniform sampler2D skin;
      uniform sampler2D portrait;
      varying vec3 cuff;
      varying vec3 samplePoint;
      void main() {
        vec3 color = mix(texture2D(skin,samplePoint.xy,-.65).rgb, texture2D(portrait,cuff.xy).rgb, cuff.z);
        gl_FragColor = vec4(color * samplePoint.z,1.);
      }`,
  })
  const mesh = new T.Mesh(geometry,material)
  mesh.name = (right ? 'Right' : 'Left') + 'PortraitHand'
  mesh.frustumCulled = false
  body.add(mesh)

  const tip = new V(), palm = new V(), across = new V(), q = new V()
  return (wrist: T.Vector3, arm: T.Vector3, reach: number, spread: number, emphasis: number) => {
    material.uniforms.support.value = smoothstep(wrist.y,590,1050)
    const lift = reach * (right ? .32 + .31 * emphasis : .32)
    const yaw = .07 + .38 * spread
    tip.set(-side * Math.cos(yaw) * Math.cos(lift),-Math.sin(lift),Math.sin(yaw) * Math.cos(lift))
    palm.set(side * Math.sin(yaw),0,Math.cos(yaw)).applyAxisAngle(tip,side * (.08 + .25 * emphasis) * reach)
    across.crossVectors(tip,palm).multiplyScalar(side)
    for (let i = 0; i < points.length; i += 3) {
      const x = points[i], y = points[i+1], z = points[i+2]
      const sleeve = 1 - smoothstep(x,-100,15)
      const curl = bend[i/3] * reach * (1.25 - emphasis)
      q.copy(wrist).addScaledVector(tip,x * (1 - sleeve) - 10 * curl)
        .addScaledVector(arm, x * sleeve).addScaledVector(across,y)
        .addScaledVector(palm,z - 15 * curl)
      position.setXYZ(i/3,q.x,q.y,q.z)
    }
    position.needsUpdate = true
  }
}

export function fitHands(body: T.Group, portrait: T.Texture, hands: T.Texture, seat: T.Matrix4) {
  hands.flipY = false
  const right = modelHand(body,-1,portrait,portrait,seat)
  const left = modelHand(body,1,hands,portrait,seat)
  return (side: number, wrist: T.Vector3, arm: T.Vector3, reach: number, spread: number, emphasis: number) =>
    (side < 0 ? right : left)(wrist,arm,reach,spread,emphasis)
}
