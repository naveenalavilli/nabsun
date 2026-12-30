import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { stopCliProcess } from './integrations/nativeCli';
import pin from '../shared/whisperModel.json';
import { VOICE_RATE, VOICE_MAX_SAMPLES, type VoiceAvailability, type VoiceEvent } from '../shared/voice';

export interface VoiceBackend {
  availability(): Promise<VoiceAvailability>;
  transcribe(pcm: Int16Array, language: string, signal: AbortSignal): Promise<string>;
}

/** Only fixed-format PCM crosses IPC; callers cannot supply file paths or CLI flags. */
export function voiceWave(pcm: Int16Array): Buffer {
  if (!(pcm instanceof Int16Array) || !pcm.length || pcm.length > VOICE_MAX_SAMPLES)
    throw Error('Record between a fraction of a second and one minute of audio.');
  const wave = Buffer.alloc(44 + pcm.byteLength);
  wave.write('RIFF'); wave.writeUInt32LE(wave.length - 8, 4); wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(VOICE_RATE, 24); wave.writeUInt32LE(VOICE_RATE * 2, 28);
  wave.writeUInt16LE(2, 32); wave.writeUInt16LE(16, 34); wave.write('data', 36);
  wave.writeUInt32LE(pcm.byteLength, 40);
  for (let i = 0; i < pcm.length; i++) wave.writeInt16LE(pcm[i], 44 + 2 * i);
  return wave;
}

/** Remove decoder metadata, never ordinary bracketed words dictated by the user. */
export function cleanVoiceTranscript(text: string): string {
  return text.replace(/\[(?:BLANK_AUDIO|SILENCE|NO_SPEECH)\]|<\|[^|<>]*\|>/gi, '').replace(/\s+/g, ' ').trim();
}
/** Require sustained energy above the quiet floor; an isolated click is not speech. */
export function hasVoiceEnergy(pcm: Int16Array): boolean {
  let consecutive = 0;
  for (let offset = 0; offset + 320 <= pcm.length; offset += 320) {
    let sum = 0, mean = 0;
    for (let i = offset; i < offset + 320; i++) { sum += pcm[i] * pcm[i]; mean += pcm[i]; }
    const variance = sum / 320 - (mean / 320) ** 2;
    consecutive = variance >= 100 ** 2 ? consecutive + 1 : 0;
    if (consecutive >= 5) return true;
  }
  return false;
}

export class WhisperVoiceBackend implements VoiceBackend {
  private verified?: Promise<boolean>;
  constructor(private directory = path.join(process.resourcesPath || path.resolve(__dirname, '../..'), 'vendor/whisper')) {}
  private executable() { return path.join(this.directory, process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli'); }
  async availability(): Promise<VoiceAvailability> {
    const available = await (this.verified ??= (async () => {
      try {
        await fs.access(this.executable());
        const model = await fs.readFile(path.join(this.directory, pin.file));
        return model.length === pin.bytes && createHash('sha256').update(model).digest('hex') === pin.sha256;
      } catch { return false; }
    })());
    if (!available) this.verified = undefined; // A repaired development payload can be retried.
    return {
      available,
      languages: available ? [
        { code: 'auto', name: 'Detect language' }, { code: 'en', name: 'English' },
        { code: 'es', name: 'Spanish' }, { code: 'fr', name: 'French' },
        { code: 'de', name: 'German' }, { code: 'hi', name: 'Hindi' },
        { code: 'te', name: 'Telugu' }, { code: 'ta', name: 'Tamil' },
        { code: 'zh', name: 'Chinese' }, { code: 'ja', name: 'Japanese' },
        { code: 'ko', name: 'Korean' }, { code: 'pt', name: 'Portuguese' },
        { code: 'ar', name: 'Arabic' }, { code: 'it', name: 'Italian' },
      ] : [],
      help: available ? 'Whisper Base runs on this computer. Record, transcribe, then review before sending.'
        : 'The bundled Whisper speech files are missing or damaged. Reinstall Nabsun, or run npm run fetch:voice in a source checkout.',
    };
  }
  async transcribe(pcm: Int16Array, language: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const availability = await this.availability();
    if (!availability.available || !availability.languages.some(item => item.code === language)) throw Error('Whisper or the selected language is unavailable.');
    signal.throwIfAborted();
    const wave = voiceWave(pcm);
    // Reject digital silence before invoking a recognizer that may hallucinate text.
    if (!hasVoiceEnergy(pcm)) return '';
    return new Promise((resolve, reject) => {
      const child = spawn(this.executable(), ['-m', path.join(this.directory, pin.file), '-l', language,
        '-f', '-', '-otxt', '-of', '-', '-nt', '-np', '-ng', '-t', '4'], {
        windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
      });
      let text = '', settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true; clearTimeout(timer); signal.removeEventListener('abort', abort);
        if (error) { stopCliProcess(child); reject(error); } else resolve(cleanVoiceTranscript(text));
      };
      const abort = () => finish(Error('Dictation cancelled.'));
      const timer = setTimeout(() => finish(Error('Transcription took too long. Try a shorter recording.')), 120_000);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) { abort(); return; }
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        text += chunk;
        if (text.length > 16000) finish(Error('Transcription output exceeded its limit.'));
      });
      child.stderr.resume(); // Do not log audio, transcripts, or native diagnostics.
      child.once('error', () => finish(Error('Could not start the bundled Whisper engine.')));
      child.stdin.on('error', () => finish(Error('Could not pass audio to Whisper.')));
      child.once('close', code => finish(code === 0 ? undefined : Error('Whisper could not transcribe this recording.')));
      child.stdin.end(wave); // Audio is never written to a recording file.
    });
  }
}

/** One microphone lease, bound to the UI, chat, consent, and cancellation. */
export class VoiceManager {
  private active?: {
    owner: number; sessionId: string; requestId: string; language: string;
    granted: boolean; recording: boolean; processing: boolean; controller: AbortController;
    timer?: ReturnType<typeof setTimeout>; emit: (event: VoiceEvent) => void;
  };
  constructor(private backend: VoiceBackend = new WhisperVoiceBackend(), private deadlines = { startup: 120_000, recording: 75_000 }) {}
  availability() { return this.backend.availability(); }
  canCapture(owner: number) { return !!this.active && this.active.owner === owner && this.active.granted && !this.active.processing; }
  async start(owner: number, sessionId: string, requestId: string, language: string,
    emit: (event: VoiceEvent) => void, consent: () => Promise<boolean>): Promise<boolean> {
    if (this.active) throw Error('Dictation is already starting or listening. Stop it first.');
    if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(requestId)) throw Error('Invalid dictation request.');
    const active = { owner, sessionId, requestId, language, emit, granted: false, recording: false, processing: false,
      controller: new AbortController(), timer: undefined as ReturnType<typeof setTimeout> | undefined };
    this.active = active;
    try {
      const availability = await this.availability();
      if (this.active !== active) return false;
      if (!availability.available) throw Error(availability.help);
      if (!availability.languages.some(item => item.code === language)) throw Error('Choose one of the available speech languages.');
      const allowed = await consent();
      if (this.active !== active) return false;
      if (!allowed) { this.stop(owner, requestId); return false; }
      active.granted = true;
      active.timer = setTimeout(() => this.expire(owner, requestId, 'Microphone approval took too long. Please try dictation again.'), this.deadlines.startup);
      return true;
    } catch (error) {
      if (this.active === active) this.stop(owner, requestId);
      throw error;
    }
  }
  recordingStarted(owner: number, requestId: string): boolean {
    const active = this.active;
    if (!active || active.owner !== owner || active.requestId !== requestId || !active.granted || active.processing || active.recording) return false;
    active.recording = true;
    clearTimeout(active.timer);
    active.timer = setTimeout(() => this.expire(owner, requestId, 'Recording timed out before transcription. Please try again.'), this.deadlines.recording);
    return true;
  }
  private expire(owner: number, requestId: string, message: string) {
    const active = this.active;
    if (!active || active.owner !== owner || active.requestId !== requestId) return;
    active.emit({ type: 'error', text: message, sessionId: active.sessionId, requestId });
    this.stop(owner, requestId);
  }
  async transcribe(owner: number, requestId: string, pcm: Int16Array): Promise<void> {
    const active = this.active;
    if (!active || active.owner !== owner || active.requestId !== requestId || !active.granted || !active.recording || active.processing)
      throw Error('No matching dictation recording.');
    voiceWave(pcm); // Validate before marking the single submission as consumed.
    active.processing = true;
    clearTimeout(active.timer);
    const emit = (type: VoiceEvent['type'], text?: string) => {
      if (this.active === active) active.emit({ requestId, sessionId: active.sessionId, type, text });
    };
    emit('transcribing');
    try {
      const text = await this.backend.transcribe(pcm, active.language, active.controller.signal);
      if (text) emit('text', text);
      else emit('error', 'No speech was detected. Try again closer to the microphone.');
    } catch (error) {
      emit('error', error instanceof Error ? error.message : 'Transcription failed. Your draft is safe.');
    } finally { if (this.active === active) this.stop(owner, requestId); }
  }
  stop(owner?: number, requestId?: string) {
    const active = this.active;
    if (!active || (owner !== undefined && active.owner !== owner) || (requestId !== undefined && active.requestId !== requestId)) return;
    this.active = undefined;
    clearTimeout(active.timer); active.controller.abort();
    active.emit({ type: 'ended', sessionId: active.sessionId, requestId: active.requestId });
  }
  stopSession(sessionId: string) { if (this.active?.sessionId === sessionId) this.stop(); }
}
