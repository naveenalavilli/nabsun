const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const pin = require('../src/shared/whisperModel.json');

function verifyWhisperPayload(root, { target = `${process.platform}-${process.arch}`, signed = false, probe = true } = {}) {
  const directory = path.join(root, 'vendor/whisper');
  const manifest = JSON.parse(fs.readFileSync(path.join(directory, '.manifest.json'), 'utf8'));
  if (manifest.target !== target || manifest.version !== pin.engineVersion || manifest.buildRevision !== pin.buildRevision || manifest.sourceSha256 !== pin.sourceSha256)
    throw Error('Whisper engine target/version mismatch. Run npm run fetch:voice on the build host.');
  const executable = path.join(directory, target.startsWith('win32-') ? 'whisper-cli.exe' : 'whisper-cli');
  const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (!signed && digest(executable) !== manifest.sha256) throw Error('Whisper engine checksum mismatch.');
  const model = path.join(directory, pin.file);
  if (fs.statSync(model).size !== pin.bytes || digest(model) !== pin.sha256) throw Error('Whisper Base model checksum mismatch.');
  for (const name of ['LICENSE-Whisper.txt', 'LICENSE-whisper.cpp.txt', 'miniaudio.h', 'stb_vorbis.c']) {
    if (fs.statSync(path.join(directory, name)).size < 500) throw Error(`Missing Whisper attribution: ${name}`);
  }
  if (probe) execFileSync(executable, ['--help'], { timeout: 15000, stdio: 'ignore' });
}
module.exports = { verifyWhisperPayload };
