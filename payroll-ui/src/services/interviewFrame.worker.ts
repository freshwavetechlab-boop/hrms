import { FaceDetector } from '@mediapipe/tasks-vision'
import { frameReading, mergeFrameFaces, type FaceBox } from './interviewFrameCheck'
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url'
import modelAssetPath from '../assets/blaze_face_short_range.tflite?url'

// One short-lived worker per active check. Only a coarse status leaves
// the worker, never a frame, bounding box or keypoint.
async function start() {
  const detector = await FaceDetector.createFromOptions({ wasmLoaderPath, wasmBinaryPath }, {
    baseOptions: { modelAssetPath, delegate: 'CPU' },
    runningMode: 'IMAGE',
    minDetectionConfidence: 0.65,
  })
  let crop: OffscreenCanvas | undefined
  self.onmessage = ({ data }: MessageEvent<ImageBitmap>) => {
    try {
      const { width, height } = data
      const faces: FaceBox[] = []
      mergeFrameFaces(faces, detector.detect(data).detections, 0, 0)
      const side = Math.min(width, height)
      if (faces.length < 2 && Math.max(width, height) > side * 1.1 && typeof OffscreenCanvas !== 'undefined') {
        if (crop?.width !== side) crop = new OffscreenCanvas(side, side)
        const ctx = crop.getContext('2d', { alpha: false })
        if (ctx) {
          for (const [x, y] of [[0, 0], [width - side, height - side]]) {
            ctx.drawImage(data, x, y, side, side, 0, 0, side, side)
            mergeFrameFaces(faces, detector.detect(crop).detections, x, y)
            if (faces.length >= 2) break
          }
          ctx.clearRect(0, 0, side, side)
        }
      }
      self.postMessage(frameReading(width, height, faces.map(boundingBox => ({ boundingBox }))))
    } catch {
      self.postMessage('failed')
    } finally {
      data.close()
    }
  }
  self.postMessage('ready')
}
void start().catch(() => self.postMessage('failed'))
