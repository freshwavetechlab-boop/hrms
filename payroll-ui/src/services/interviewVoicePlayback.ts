export type InterviewVoicePublisher = (track: MediaStreamTrack) => Promise<() => Promise<void>>
export const interviewerVoiceTrackName = 'hrms-interviewer-voice'
export const isInterviewMicrophone = (publication: { source: string; trackName: string }) => publication.source === 'microphone' && publication.trackName !== interviewerVoiceTrackName

// One bounded local speech clip, heard locally and optionally shared in the existing room.
// No new provider, microphone permission, room grant or public media URL.
export class InterviewVoicePlayback {
  private readonly context: AudioContext
  private readonly output: MediaStreamAudioDestinationNode
  private source?: AudioBufferSourceNode
  private unpublish?: () => Promise<void>
  private disposed = false
  private started = false
  private speakerMuted = false

  constructor() {
    if (typeof AudioContext === 'undefined') throw new Error('Local voice playback is unavailable in this browser. Read the question on screen.')
    this.context = new AudioContext()
    this.output = this.context.createMediaStreamDestination()
  }
  resume() { return this.context.resume() } // call from the user gesture before awaiting synthesis
  setSpeakerMuted(muted: boolean) {
    if (this.disposed || muted === this.speakerMuted) return
    this.speakerMuted = muted
    if (muted) this.source?.disconnect(this.context.destination)
    else this.source?.connect(this.context.destination)
  }
  async play(blob: Blob, publish: InterviewVoicePublisher | undefined, onEnded: () => void, speakerId = ''): Promise<boolean> {
    if (this.started || this.disposed) return false
    this.started = true
    try {
      if (speakerId) {
        const sink = this.context as AudioContext & { setSinkId?: (id: string) => Promise<void> }
        if (!sink.setSinkId) throw new Error('Selected speaker is unavailable in this browser. Use System default.')
        await sink.setSinkId(speakerId)
      }
      if (this.disposed) return false
      const buffer = await this.context.decodeAudioData(await blob.arrayBuffer())
      if (this.disposed) return false
      if (publish) {
        const release = await publish(this.output.stream.getAudioTracks()[0])
        if (this.disposed) { await release(); return false }
        this.unpublish = release
      }
      this.source = this.context.createBufferSource()
      this.source.buffer = buffer
      if (!this.speakerMuted) this.source.connect(this.context.destination)
      this.source.connect(this.output) // panel + consented room recording, if joined
      this.source.onended = () => { this.stop(); onEnded() }
      this.source.start()
      return !!publish
    } catch (error) { this.stop(); throw error }
  }
  stop() {
    if (this.disposed) return
    this.disposed = true
    if (this.source) { this.source.onended = null; try { this.source.stop() } catch { /* not started */ }; this.source.disconnect() }
    this.output.stream.getTracks().forEach(track => track.stop())
    this.output.disconnect()
    const release = this.unpublish; this.unpublish = undefined
    if (release) void release().catch(() => {}) // disconnected room will also remove its tracks
    void this.context.close().catch(() => {})
  }
}
