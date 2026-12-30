import { FaceDetector } from '@mediapipe/tasks-vision'
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.js?url'
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_module_internal.wasm?url'
import modelAssetPath from '../assets/blaze_face_short_range.tflite?url'

// One short-lived worker per opt-in. The model, WASM and loader are same-origin
// Vite assets. Only a coarse count leaves this worker, never a frame or keypoint.
async function start() {
  const detector = await FaceDetector.createFromOptions({ wasmLoaderPath, wasmBinaryPath }, {
    baseOptions: { modelAssetPath, delegate: 'CPU' },
    runningMode: 'IMAGE',
    minDetectionConfidence: 0.65,
  })
  self.onmessage = ({ data }: MessageEvent<ImageBitmap>) => {
    try {
      self.postMessage(Math.min(2, detector.detect(data).detections.length))
    } catch {
      self.postMessage('failed')
    } finally {
      data.close()
    }
  }
  self.postMessage('ready')
}
void start().catch(() => self.postMessage('failed'))
