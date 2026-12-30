import { VOICE_RATE, VOICE_MAX_SAMPLES } from '../../shared/voice';

/** In-memory microphone capture. No MediaRecorder files or remote endpoints. */
export class VoiceCapture {
  private stream?: MediaStream;
  private context?: AudioContext;
  private node?: AudioWorkletNode;
  private chunks: Int16Array[] = [];
  private count = 0;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  async start(onLimit: () => void, onLevel?: (rms: number) => void): Promise<void> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: 1, echoCancellation: true, noiseSuppression: true,
    }, video: false });
    if (this.closed) { stream.getTracks().forEach(track => track.stop()); return; }
    this.stream = stream;
    try {
      const context = this.context = new AudioContext({ sampleRate: VOICE_RATE });
      if (context.sampleRate !== VOICE_RATE) throw Error('The audio device does not support dictation capture.');
      await context.audioWorklet.addModule(new URL('./voice-worklet.js', location.href));
      if (this.closed) return;
      const node = this.node = new AudioWorkletNode(context, 'nabsun-voice-capture');
      node.port.onmessage = ({ data }) => {
        if (this.closed || !(data instanceof Float32Array)) return;
        if (onLevel && data.length) {
          let energy = 0;
          for (const sample of data) energy += sample * sample;
          onLevel(Math.sqrt(energy / data.length));
        }
        const length = Math.min(data.length, VOICE_MAX_SAMPLES - this.count);
        if (length) {
          const pcm = new Int16Array(length);
          for (let i = 0; i < length; i++) pcm[i] = Math.round(Math.max(-1, Math.min(1, data[i])) * 32767);
          this.chunks.push(pcm); this.count += length;
        }
        if (this.count >= VOICE_MAX_SAMPLES) onLimit();
      };
      context.createMediaStreamSource(stream).connect(node);
      // Worklet outputs zeros; connecting it keeps the capture graph running.
      node.connect(context.destination);
      await context.resume();
      if (!this.closed) this.timer = setTimeout(onLimit, 60_000);
    } catch (error) { this.cancel(); throw error; }
  }
  finish(): Int16Array {
    const pcm = new Int16Array(this.count);
    let offset = 0;
    for (const chunk of this.chunks) { pcm.set(chunk, offset); offset += chunk.length; }
    this.cancel();
    return pcm;
  }
  cancel() {
    this.closed = true; clearTimeout(this.timer);
    this.stream?.getTracks().forEach(track => track.stop());
    this.node?.disconnect(); this.node?.port.close();
    if (this.context && this.context.state !== 'closed') void this.context.close().catch(() => {});
    this.stream = undefined; this.context = undefined; this.node = undefined;
    this.chunks = []; this.count = 0;
  }
}
