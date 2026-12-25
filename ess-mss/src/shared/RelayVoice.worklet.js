/* Generated from shared/RelayVoice.worklet.js by sync-support-call.mjs */
// One 20 ms frame of signed 16-bit mono PCM per binary WebSocket message.
// The small playback queue absorbs jitter without allowing latency to grow indefinitely.
const samples = 320
class RelayVoiceProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.capture = new Int16Array(samples)
    this.offset = 0
    this.queue = []
    this.read = 0
    this.buffering = true
    this.port.onmessage = ({ data }) => {
      if (!(data instanceof ArrayBuffer) || data.byteLength !== samples * 2) return
      if (this.queue.length >= 10) {
        this.queue.shift()
        this.read = 0
      }
      this.queue.push(new Int16Array(data))
      if (this.queue.length >= 2) this.buffering = false
    }
  }
  process(inputs, outputs) {
    const input = inputs[0]?.[0]
    const output = outputs[0][0]
    for (let i = 0; i < output.length; i++) {
      if (input) {
        this.capture[this.offset++] = Math.round(Math.max(-1, Math.min(1, input[i])) * 32767)
        if (this.offset === samples) {
          this.port.postMessage(this.capture.buffer, [this.capture.buffer])
          this.capture = new Int16Array(samples)
          this.offset = 0
        }
      }
      if (this.buffering) continue
      output[i] = this.queue[0][this.read++] / 32768
      if (this.read === samples) {
        this.read = 0
        this.queue.shift()
        this.buffering = this.queue.length === 0
      }
    }
    return true
  }
}
registerProcessor('frevdesk-voice', RelayVoiceProcessor)
