const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, 'fetch-whisper.mjs'), 'utf8');
test('portable Whisper builds explicitly disable optional x86 instruction sets', () => {
  for (const option of ['NATIVE', 'SSE42', 'BMI2', 'AVX', 'AVX2', 'FMA', 'F16C']) {
    assert.ok(source.includes(`'-DGGML_${option}=OFF'`), `Missing portable CPU override: ${option}`);
  }
  assert.ok(require('../src/shared/whisperModel.json').buildRevision >= 2, 'old native binaries must be rebuilt');
});
test('Windows speech builds select native System32 tar rather than Git Bash tar', () => {
  assert.match(source, /execFileSync\(process\.platform === 'win32' \? path\.join\(process\.env\.SystemRoot[^\n]+'System32', 'tar\.exe'\)/);
});
