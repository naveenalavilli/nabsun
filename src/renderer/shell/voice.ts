import { errorMessage } from './errorMessage';
import type { VoiceEvent } from '../../shared/voice';
import { VoiceCapture } from './voice-capture';

/** Dictation changes only the current draft; it never submits a prompt. */
export class VoiceInput {
  private requestId: string | null = null;
  private generation = 0;
  private capture?: VoiceCapture;
  private recording = false;
  private failed = false;
  private button = document.querySelector<HTMLButtonElement>('#voice-toggle')!;
  private panel = document.querySelector<HTMLElement>('#voice-controls')!;
  private status = document.querySelector<HTMLElement>('#voice-status')!;
  private waveform = document.querySelector<HTMLElement>('#voice-waveform')!;
  private levels = Array<number>(32).fill(0);
  private lastLevelAt = 0;
  constructor(private prompt: HTMLTextAreaElement, private session: () => string | null,
    private makeCapture = () => new VoiceCapture()) {
    this.waveform.replaceChildren(...this.levels.map(() => { const bar = document.createElement('span'); bar.style.height = '3px'; return bar; }));
    this.button.hidden = false; this.button.disabled = false;
    this.button.addEventListener('click', () => { void this.toggle(); });
    document.querySelector('#voice-close')!.addEventListener('click', () => { this.stop(); this.button.focus(); });
    window.nabsun.voice.onEvent(event => this.receive(event));
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.stop(); });
    window.addEventListener('pagehide', () => this.stop());
    const chat = document.querySelector('#view-chat');
    if (chat) new MutationObserver(() => {
      if (!chat.classList.contains('active') || chat.hasAttribute('hidden')) this.stop();
    }).observe(chat, { attributes: true, attributeFilter: ['class', 'hidden'] });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !this.panel.hidden) { this.stop(); this.button.focus(); event.preventDefault(); }
    });
  }
  stop() {
    this.generation++;
    const id = this.requestId; this.requestId = null;
    this.capture?.cancel(); this.capture = undefined; this.recording = false;
    if (id) window.nabsun.voice.stop(id);
    this.panel.hidden = true;
    this.button.setAttribute('aria-expanded', 'false'); this.render(false);
  }
  private render(active: boolean) {
    this.button.setAttribute('aria-pressed', String(active));
    const label = active ? (this.recording ? 'Stop recording and transcribe' : 'Cancel dictation') : 'Dictate a message';
    this.button.setAttribute('aria-label', label); this.button.title = label;
    this.button.classList.toggle('recording', this.recording);
    this.waveform.hidden = !this.recording;
    if (!this.recording) { this.levels.fill(0); this.lastLevelAt = 0; this.drawLevels(); }
  }
  private drawLevels() {
    Array.from(this.waveform.children).forEach((bar, index) => {
      (bar as HTMLElement).style.height = `${3 + this.levels[index] * 29}px`;
    });
  }
  private showLevel(level: number) {
    if (!this.recording || performance.now() - this.lastLevelAt < 50) return;
    this.lastLevelAt = performance.now();
    this.levels.shift(); this.levels.push(Math.min(1, Math.sqrt(Math.max(0, level)) * 2));
    this.drawLevels();
  }
  private async finish() {
    const id = this.requestId, capture = this.capture, generation = this.generation;
    if (!id || !capture || !this.recording) return;
    this.recording = false; this.capture = undefined; this.render(true);
    const pcm = capture.finish();
    this.status.textContent = 'Transcribing on this computer…';
    try { await window.nabsun.voice.transcribe(id, pcm); }
    catch (error) {
      if (generation !== this.generation) return;
      window.nabsun.voice.stop(id); this.requestId = null; this.render(false);
      this.status.textContent = errorMessage(error, 'Transcription failed. Your draft is safe.');
    }
  }
  private async toggle() {
    if (!this.panel.hidden) {
      if (this.recording) await this.finish(); else this.stop();
      return;
    }
    const sessionId = this.session(); if (!sessionId) return;
    this.panel.hidden = false; this.failed = false;
    this.button.setAttribute('aria-expanded', 'true');
    const generation = ++this.generation;
    this.status.textContent = 'Checking local Whisper…';
    try {
      const availability = await window.nabsun.voice.availability();
      if (generation !== this.generation) return;
      if (this.session() !== sessionId) { this.stop(); return; }
      this.status.textContent = availability.help;
      if (!availability.available) return;
      const id = crypto.randomUUID(); this.requestId = id; this.render(true);
      this.status.textContent = 'Opening microphone…';
      const granted = await window.nabsun.voice.start(sessionId, id, 'en');
      if (generation !== this.generation || this.requestId !== id) return;
      if (!granted) { this.stop(); return; }
      const capture = this.capture = this.makeCapture();
      await capture.start(() => { void this.finish(); }, level => { if (generation === this.generation && this.requestId === id) this.showLevel(level); });
      if (generation !== this.generation || this.requestId !== id) { capture.cancel(); return; }
      const ready = await window.nabsun.voice.recordingStarted(id);
      if (generation !== this.generation || this.requestId !== id) { capture.cancel(); return; }
      if (!ready) { capture.cancel(); this.stop(); return; }
      this.recording = true; this.render(true);
      this.status.textContent = 'Listening · English · Stop to transcribe (up to 60 seconds).';
    } catch (error) {
      if (generation !== this.generation) return;
      const id = this.requestId; this.requestId = null;
      this.capture?.cancel(); this.capture = undefined; this.recording = false;
      if (id) window.nabsun.voice.stop(id);
      this.render(false);
      this.status.textContent = errorMessage(error, 'Could not use the microphone. Check microphone permission in system settings.');
    }
  }
  private receive(event: VoiceEvent) {
    if (event.requestId !== this.requestId || event.sessionId !== this.session()) return;
    if (event.type === 'transcribing') this.status.textContent = 'Transcribing on this computer…';
    else if (event.type === 'text' && event.text) {
      const separator = this.prompt.value && !/\s$/.test(this.prompt.value) ? ' ' : '';
      this.prompt.value += separator + event.text;
      this.prompt.dispatchEvent(new Event('input', { bubbles: true }));
      this.status.textContent = 'Words added to your draft. Review them before sending.';
    } else if (event.type === 'error') {
      this.failed = true; this.status.textContent = event.text ?? 'Dictation failed. Your draft is safe.';
    } else if (event.type === 'ended') {
      this.capture?.cancel(); this.capture = undefined; this.recording = false;
      this.requestId = null; this.render(false);
      if (!this.failed) this.status.textContent = 'Dictation finished. Review your draft before sending.';
    }
  }
}
