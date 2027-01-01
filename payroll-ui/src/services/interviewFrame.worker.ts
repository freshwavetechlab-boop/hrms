import { FaceDetector } from '@mediapipe/tasks-vision'
import { frameReading } from './interviewFrameCheck'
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
  self.onmessage = ({ data }: MessageEvent<ImageBitmap>) => {
    try {
      self.postMessage(frameReading(data.width, data.height, detector.detect(data).detections))
    } catch {
      self.postMessage('failed')
    } finally {
      data.close()
    }
  }
  self.postMessage('ready')
}
void start().catch(() => self.postMessage('failed'))
