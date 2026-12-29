/**
 * Refuses to package a release that is missing what it claims to ship.
 *
 * Source verification can require model weights for inference tests. Installer
 * builds use --engine-only and verify the engine and its notices. Released
 * installers offer the weights through a resumable download in setup.
 *
 * A skip is not a pass. This turns the claim into a build gate.
 *
 *   node scripts/check-release-payload.mjs
 *   node scripts/check-release-payload.mjs --engine-only
 *   node scripts/check-release-payload.mjs --allow-missing-model   (dev builds)
 *   node scripts/check-release-payload.mjs --resources release/win-unpacked/resources
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyEngineManifest, assertEngineStarts } from './engine-payload.mjs';
import whisperPayload from './whisper-payload.cjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const modelPins = ['localModel.json', 'graniteModel.json'].map(name =>
  JSON.parse(fs.readFileSync(path.join(root, 'src/shared', name), 'utf8')));
const allowMissing = process.argv.includes('--allow-missing-model');
const engineOnly = process.argv.includes('--engine-only');
const resourcesArg = process.argv.indexOf('--resources');
if (resourcesArg !== -1 && (!process.argv[resourcesArg + 1] || process.argv[resourcesArg + 1].startsWith('--'))) {
  console.error('--resources requires the packaged resources directory');
  process.exit(1);
}
const resources = resourcesArg === -1 ? null : path.resolve(process.argv[resourcesArg + 1]);
const fetchCommand = engineOnly || resources ? 'npm run fetch:model -- --engine-only' : 'npm run fetch:model -- --all-models';
// Application notices live inside app.asar; engine and model files are unpacked.
const asar = resources ? await import('@electron/asar') : null;

/** Things whose absence changes what the product is, not merely how it looks. */
const REQUIRED = [
  ...(process.platform === 'win32' ? [
  {
    // A ~9 KB launcher: this build splits the server into a stub plus a DLL,
    // so a size threshold here would only encode a wrong assumption. The
    // implementation below is the part with real weight to it.
    file: 'vendor/llama/llama-server.exe',
    why: 'the inference engine entry point for the default backend',
    minBytes: 1_000,
  },
  {
    file: 'vendor/llama/llama-server-impl.dll',
    why: 'the engine implementation — the .exe is only a launcher without it',
    minBytes: 1_000_000,
  },
  {
    file: 'vendor/llama/ggml-base.dll',
    why: 'the ggml runtime the engine loads',
    minBytes: 100_000,
  },
  ] : [
    { file: 'vendor/llama/llama-server', why: 'the native inference engine launcher', minBytes: 1_000 },
  ]),
  ...(process.platform === 'darwin' ? [
    { file: 'vendor/llama/libllama-server-impl.dylib', why: 'the native server implementation', minBytes: 1_000_000 },
    { file: 'vendor/llama/libggml-base.dylib', why: 'the native ggml runtime', minBytes: 100_000 },
  ] : []),
  ...(!resources && !engineOnly ? modelPins.map(pin => ({
    file: `vendor/models/${pin.file}`,
    why: `the pinned ${pin.name} weights`,
    exactBytes: pin.bytes,
  })) : []),
  {
    file: 'vendor/models/LICENSE-Apache-2.0.txt',
    why: 'the licence the weights are redistributed under (Apache-2.0 §4 requires the text)',
    minBytes: 5_000,
  },
  {
    file: 'vendor/llama/LICENSE-llama.cpp.txt',
    why: "the engine's MIT licence text",
    minBytes: 500,
  },
  {
    // Apache-2.0 wants the attribution to travel with the redistribution, not
    // only the licence text. This names the model, its revision and its source,
    // and it is generated beside the weights by `npm run fetch:model`.
    file: 'vendor/models/MODEL-LICENSE.txt',
    why: 'the attribution notice that must accompany the redistributed weights',
    minBytes: 200,
  },
  { file: 'THIRD-PARTY-NOTICES.md', why: 'the attribution notice for both', minBytes: 500 },
  { file: 'LICENSE', why: "Nabsun's own licence", minBytes: 500 },
];

const problems = [];
try { whisperPayload.verifyWhisperPayload(resources ?? root, { signed: !!resources }); }
catch (error) { problems.push(`Whisper speech payload: ${error.message}`); }
if (resources) {
  const modelDirectory = path.join(resources, 'vendor/models');
  const packagedWeights = fs.existsSync(modelDirectory)
    ? fs.readdirSync(modelDirectory).filter(file => /\.gguf(?:\.partial)?$/i.test(file))
    : [];
  if (packagedWeights.length) {
    problems.push(`packaged release contains optional model weights (${packagedWeights.join(', ')}); keep the distributable slim and use first-run download`);
  }
  const copilotTarget = `${process.platform}-${process.arch}`;
  const archive = path.join(resources, 'app.asar');
  if (process.platform === 'win32') {
    try {
      const windowIcon = asar.extractFile(archive, path.join('dist', 'window-icon.png'));
      if (!windowIcon.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
        problems.push('invalid packaged Windows window icon');
      }
    } catch {
      problems.push('missing packaged Windows window icon');
    }
  }
  const profileWorker = path.join('dist', 'main', 'browser-profile-worker.js');
  try {
    const workerFile = fs.statSync(path.join(resources, 'app.asar.unpacked', profileWorker));
    if (!asar.statFile(archive, profileWorker).unpacked || !workerFile.isFile() || !workerFile.size) {
      problems.push('browser profile import worker must be unpacked');
    }
  } catch {
    problems.push('missing browser profile import worker');
  }
  for (const pkg of [
    '@microsoft/copilot-sdk', `@microsoft/copilot-sdk-${copilotTarget}`,
    'koffi', `@koromix/koffi-${copilotTarget}`, 'lossless-json', 'vscode-jsonrpc', 'zod',
  ]) {
    try {
      const entry = path.join('node_modules', ...pkg.split('/'), 'package.json');
      const metadata = asar.statFile(archive, entry);
      if (!metadata.unpacked || !fs.existsSync(path.join(resources, 'app.asar.unpacked', entry))) {
        problems.push(`missing unpacked Copilot dependency: ${pkg}`);
      }
    } catch {
      problems.push(`missing packaged Copilot dependency: ${pkg}`);
    }
  }
  const runtime = `node_modules/@microsoft/copilot-sdk-${copilotTarget}/prebuilds/${copilotTarget}/runtime.node`;
  if (!fs.existsSync(path.join(resources, 'app.asar.unpacked', runtime))) {
    problems.push(`missing unpacked Copilot runtime: ${runtime}`);
  }
}
try {
  const manifest = JSON.parse(fs.readFileSync(path.join(resources ?? root, 'vendor/llama/.manifest.json'), 'utf8'));
  const engineDir = path.join(resources ?? root, 'vendor/llama');
  // Signing changes Mach-O bytes; check links here and probe the signed loader.
  problems.push(...await verifyEngineManifest(engineDir, manifest, { linksOnly: true }));
  if (manifest.target !== `${process.platform}-${process.arch}`) problems.push(`engine architecture does not match this build; run ${fetchCommand}`);
  if (process.platform !== 'win32') fs.accessSync(path.join(resources ?? root, 'vendor/llama/llama-server'), fs.constants.X_OK);
} catch {
  problems.push(`missing engine manifest or non-executable engine; run ${fetchCommand}`);
}
for (const item of REQUIRED) {
  const full = path.join(resources ?? root, item.file);
  let size = -1;
  try {
    if (resources && !item.file.startsWith('vendor/')) {
      size = asar.extractFile(path.join(resources, 'app.asar'), item.file).length;
    } else {
      const stat = fs.statSync(full);
      size = stat.isFile() ? stat.size : -1;
    }
  } catch {
    // Reported below.
  }
  if (size < 0) problems.push(`missing  ${item.file}  — ${item.why}`);
  else if (item.exactBytes !== undefined && size !== item.exactBytes) {
    problems.push(`wrong size ${item.file} (${size} bytes, expected ${item.exactBytes}) — ${item.why}`);
  } else if (size < item.minBytes) {
    problems.push(`too small ${item.file}  (${size} bytes) — ${item.why}`);
  }
}

if (!problems.length) {
  try {
    assertEngineStarts(path.join(resources ?? root, 'vendor/llama', process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'));
  } catch (err) {
    problems.push(`inference engine cannot start: ${err.message}`);
  }
}

if (!problems.length) {
  console.log(resources
    ? 'packaged payload: assistant engine, Whisper Base, licences, and Copilot runtime present; optional assistant weights excluded'
    : engineOnly ? 'release source payload: assistant engine, Whisper Base and licences present'
      : 'release source payload: assistant engine, assistant weights, Whisper Base and licences all present');
  process.exit(0);
}

console.error('\nRelease payload incomplete:\n');
for (const p of problems) console.error(`  ${p}`);
console.error(resources ? '\nRebuild after checking the source payload and packaging configuration.' : `\nRun \`${fetchCommand}\` first.`);

if (allowMissing) {
  console.error('\n--allow-missing-model given: continuing with a DEVELOPMENT build.');
  console.error('Do not publish this artifact as a release.\n');
  process.exit(0);
}
process.exit(1);
