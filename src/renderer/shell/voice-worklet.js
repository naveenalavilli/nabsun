/* Local PCM only. Outputs remain silent so microphone audio is not played back. */
class NabsunVoiceCapture extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) this.port.postMessage(channel.slice());
    return true;
  }
}
registerProcessor('nabsun-voice-capture', NabsunVoiceCapture);
