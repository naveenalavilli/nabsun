/** Build a pinned, CPU-portable speech engine and bundle verified Base weights.
 * Requires CMake and a C++ compiler on the build host, never on users' machines.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const pin = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/whisperModel.json')));
const dest = path.join(root, 'vendor/whisper');
const target = `${process.platform}-${process.arch}`;
const exe = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function download(url, file, sha256) {
  if (fs.existsSync(file) && hash(file) === sha256) return;
  const partial = file + '.partial';
  execFileSync('curl', ['--fail', '--location', '--retry', '3', '--connect-timeout', '30', '--max-time', '600', '--output', partial, url], { stdio: 'inherit' });
  if (hash(partial) !== sha256) { fs.rmSync(partial); throw Error('Whisper download checksum mismatch'); }
  fs.renameSync(partial, file);
}
fs.mkdirSync(dest, { recursive: true });
let validEngine = false;
try {
  const manifest = JSON.parse(fs.readFileSync(path.join(dest, '.manifest.json')));
  validEngine = manifest.target === target && manifest.version === pin.engineVersion && manifest.buildRevision === pin.buildRevision &&
    manifest.sourceSha256 === pin.sourceSha256 && manifest.sha256 === hash(path.join(dest, exe));
} catch { /* Build missing or changed engine. */ }
if (!validEngine) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-whisper-build-'));
  try {
    const archive = path.join(work, 'source.tar.gz');
    download(`https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v${pin.engineVersion}.tar.gz`, archive, pin.sourceSha256);
    execFileSync(process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xzf', archive, '-C', work]);
    const source = path.join(work, `whisper.cpp-${pin.engineVersion}`);
    const build = path.join(work, 'build');
    const cmake = process.env.NABSUN_CMAKE || 'cmake';
    execFileSync(cmake, ['-S', source, '-B', build,
      '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_POLICY_VERSION_MINIMUM=3.5', '-DCMAKE_POLICY_DEFAULT_CMP0091=NEW',
      '-DBUILD_SHARED_LIBS=OFF', '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF',
      '-DGGML_METAL=OFF', '-DGGML_ACCELERATE=OFF', '-DGGML_CUDA=OFF',
      '-DGGML_BMI2=OFF', '-DGGML_SSE42=OFF', '-DGGML_AVX=OFF', '-DGGML_AVX2=OFF', '-DGGML_FMA=OFF', '-DGGML_F16C=OFF',
      '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_SERVER=OFF', '-DWHISPER_BUILD_IS_DEV=OFF',
      ...(process.platform === 'darwin' ? [`-DCMAKE_OSX_DEPLOYMENT_TARGET=${pin.minimumMacOS}`] : []),
      ...(process.platform === 'win32' ? ['-A', process.arch === 'arm64' ? 'ARM64' : 'x64', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded'] : []),
    ], { stdio: 'inherit' });
    execFileSync(cmake, ['--build', build, '--config', 'Release', '--target', 'whisper-cli', '--parallel', '4'], { stdio: 'inherit' });
    const binary = path.join(build, 'bin', ...(process.platform === 'win32' ? ['Release'] : []), exe);
    fs.copyFileSync(binary, path.join(dest, exe));
    if (process.platform !== 'win32') fs.chmodSync(path.join(dest, exe), 0o755);
    // The CLI incorporates these upstream third-party components statically.
    for (const [from, to] of [['LICENSE', 'LICENSE-whisper.cpp.txt'], ['examples/miniaudio.h', 'miniaudio.h'], ['examples/stb_vorbis.c', 'stb_vorbis.c']]) {
      fs.copyFileSync(path.join(source, from), path.join(dest, to));
    }
    fs.writeFileSync(path.join(dest, '.manifest.json'), JSON.stringify({ target, version: pin.engineVersion, buildRevision: pin.buildRevision, sourceSha256: pin.sourceSha256, sha256: hash(path.join(dest, exe)) }, null, 2));
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}
download(`https://huggingface.co/ggerganov/whisper.cpp/resolve/${pin.revision}/${pin.file}`, path.join(dest, pin.file), pin.sha256);
fs.copyFileSync(path.join(root, 'licenses/Whisper-MIT.txt'), path.join(dest, 'LICENSE-Whisper.txt'));
execFileSync(path.join(dest, exe), ['--help'], { stdio: 'ignore', timeout: 15000 });
console.log(`Whisper Base ready: ${target}, ${pin.bytes} model bytes; offline dictation is bundled.`);
