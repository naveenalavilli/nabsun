import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { VoiceManager, WhisperVoiceBackend, voiceWave, type VoiceBackend } from '../main/voice';
import { VOICE_MAX_SAMPLES, type VoiceEvent } from '../shared/voice';

async function main() {
  let calls = 0, resolveText: ((text: string) => void) | undefined, signal: AbortSignal | undefined;
  const backend: VoiceBackend = {
    availability: async () => ({ available: true, languages: [{ code: 'en', name: 'English' }, { code: 'te', name: 'Telugu' }], help: 'Fixture' }),
    transcribe: async (_pcm, _language, abort) => { calls++; signal = abort; return new Promise(resolve => { resolveText = resolve; }); },
  };
  const voice = new VoiceManager(backend), events: VoiceEvent[] = [];
  let allow!: (value: boolean) => void;
  const id = randomUUID();
  const pending = voice.start(1, 'chat-a', id, 'te', event => events.push(event), () => new Promise(resolve => { allow = resolve; }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(voice.canCapture(1), false);
  await assert.rejects(voice.start(2, 'chat-b', randomUUID(), 'en', () => {}, async () => true), /already/);
  await assert.rejects(voice.transcribe(1, id, new Int16Array(1000)), /matching/);
  voice.stop(2, id); assert.equal(events.length, 0);
  voice.stop(1, id); allow(true); assert.equal(await pending, false);
  assert.equal(calls, 0); assert.equal(voice.canCapture(1), false);
  const next = randomUUID();
  assert.equal(await voice.start(1, 'chat-a', next, 'te', event => events.push(event), async () => true), true);
  assert.equal(voice.canCapture(1), true); assert.equal(voice.canCapture(2), false);
  await assert.rejects(voice.transcribe(2, next, new Int16Array(1000)), /matching/);
  await assert.rejects(voice.transcribe(1, next, new Int16Array(VOICE_MAX_SAMPLES + 1)), /minute/);
  const work = voice.transcribe(1, next, new Int16Array(1000));
  assert.equal(voice.canCapture(1), false);
  await assert.rejects(voice.transcribe(1, next, new Int16Array(1000)), /matching/);
  resolveText!('నమస్కారం, ప్రపంచం!'); await work;
  assert.equal(events.at(-2)?.text, 'నమస్కారం, ప్రపంచం!'); assert.equal(events.at(-2)?.sessionId, 'chat-a');
  const cancelled = randomUUID();
  await voice.start(1, 'chat-a', cancelled, 'en', event => events.push(event), async () => true);
  const stale = voice.transcribe(1, cancelled, new Int16Array(1000));
  voice.stopSession('chat-a'); assert.equal(signal!.aborted, true);
  const count = events.length; resolveText!('late output'); await stale; assert.equal(events.length, count);
  await assert.rejects(voice.start(1, 'chat-a', randomUUID(), '--bad', () => {}, async () => true), /languages/);
  assert.equal(await voice.start(1, 'chat-a', randomUUID(), 'en', () => {}, async () => false), false);
  assert.equal(voice.canCapture(1), false);
  const wave = voiceWave(new Int16Array([-32768, 0, 32767]));
  assert.equal(wave.readUInt32LE(24), 16000); assert.equal(wave.readInt16LE(44), -32768);
  assert.throws(() => voiceWave(new Uint8Array(10) as unknown as Int16Array));
  const missing = await new WhisperVoiceBackend('/missing-nabsun-whisper').availability(); assert.equal(missing.available, false);
  console.log('PASS consent, owner/chat isolation, PCM limits, cancellation, duplicate submissions, Unicode, stale output, and missing payload');

  const directory = path.resolve('vendor/whisper');
  const native = new WhisperVoiceBackend(directory);
  if (!(await native.availability()).available) {
    if (process.env.NABSUN_REQUIRE_VOICE === '1') throw Error('Whisper payload is required for this regression.');
    console.log('SKIP real Whisper inference: run npm run fetch:voice first'); return;
  }
  // Parse the WAV data chunk instead of assuming a fixed 44-byte sample header.
  const audio = fs.readFileSync(path.resolve('scripts/fixtures/voice/jfk.wav'));
  let pcm: Int16Array | undefined;
  for (let offset = 12; offset + 8 <= audio.length;) {
    const size = audio.readUInt32LE(offset + 4);
    if (audio.toString('ascii', offset, offset + 4) === 'data') {
      pcm = new Int16Array(size / 2);
      for (let i = 0; i < pcm.length; i++) pcm[i] = audio.readInt16LE(offset + 8 + i * 2);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  assert.ok(pcm);
  const text = await native.transcribe(pcm, 'en', new AbortController().signal);
  assert.match(text.toLowerCase(), /ask not what your country can do for you/);
  assert.match(text.toLowerCase(), /ask what you can do for your country/);
  assert.equal(await native.transcribe(new Int16Array(16000), 'en', new AbortController().signal), '');
  const abort = new AbortController(); abort.abort();
  await assert.rejects(native.transcribe(pcm, 'en', abort.signal));
  const during = new AbortController();
  const running = native.transcribe(pcm, 'en', during.signal);
  setImmediate(() => during.abort());
  await assert.rejects(running, /cancelled/);
  console.log('PASS actual bundled Whisper Base inference over stdin, silence suppression, and cancellation before/during inference');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
