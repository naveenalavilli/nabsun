// The stock Electron npm binary cannot present cross-site macOS browser passkeys.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const plist = require('plist');

const version = '44.10.2';
const patch = path.resolve(__dirname, '../build/electron-' + version + '-macos-passkeys.patch');
const capability = 'com.apple.developer.web-browser.public-key-credential';
const appID = 'com.apple.application-identifier';
const teamID = 'com.apple.developer.team-identifier';
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function validateProfile(profile, team) {
  const grants = profile.Entitlements;
  if (!/^[A-Z0-9]{10}$/.test(team) || !profile.TeamIdentifier?.includes(team) || grants?.[teamID] !== team ||
      grants[appID] !== team + '.com.nabsun.app' || grants[capability] !== true ||
      grants['com.apple.security.get-task-allow'] || profile.ProvisionsAllDevices !== true ||
      !(profile.ExpirationDate instanceof Date && profile.ExpirationDate.getTime() > Date.now())) {
    throw Error('Expected an unexpired Developer ID profile for this team and com.nabsun.app with browser passkeys.');
  }
  return { [appID]: grants[appID], [teamID]: team, [capability]: true };
}

function readProfile(file, team) {
  const xml = execFileSync('/usr/bin/security', ['cms', '-D', '-i', file], { encoding: 'utf8' });
  return validateProfile(plist.parse(xml), team);
}

function runtimeArch(file) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-runtime-'));
  try {
    const binary = path.join(temp, 'Electron');
    execFileSync('/usr/bin/unzip', ['-qj', file, 'Electron.app/Contents/MacOS/Electron', '-d', temp]);
    const arch = execFileSync('/usr/bin/lipo', ['-archs', binary], { encoding: 'utf8' }).trim();
    if (arch === 'arm64') return 'arm64';
    if (arch === 'x86_64') return 'x64';
    throw Error('Expected a single-architecture Mac Electron runtime.');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function buildJobs(value = '3') {
  if (!/^[1-9][0-9]?$/.test(value)) throw Error('NABSUN_PASSKEY_JOBS must be an integer from 1 to 99.');
  return value;
}

function buildRuntime(src, out) {
  const jobs = buildJobs(process.env.NABSUN_PASSKEY_JOBS);
  const electron = path.join(src, 'electron');
  const git = (...args) => execFileSync('git', ['-C', electron, ...args], { encoding: 'utf8' }).trim();
  if (git('rev-parse', 'HEAD') !== git('rev-parse', 'v' + version + '^{commit}') ||
      git('status', '--porcelain', '--untracked-files=no')) throw Error('Expected a clean Electron v' + version + ' checkout.');
  if (!fs.existsSync(path.join(out, 'args.gn'))) throw Error('Generate a release GN output directory first.');
  git('apply', '--check', patch);
  git('apply', patch);
  try {
    execFileSync('autoninja', ['-C', out, '-j', jobs, 'electron:electron_dist_zip'], { cwd: src, stdio: 'inherit' });
    const zip = path.join(out, 'dist.zip');
    fs.writeFileSync(zip + '.passkeys.json', JSON.stringify({ version, arch: runtimeArch(zip), patch: digest(patch), archive: digest(zip) }));
    console.log('NABSUN_PASSKEY_ELECTRON_ZIP=' + zip);
  } finally {
    git('apply', '--reverse', patch);
  }
}

function passkeyConfig(env, team) {
  const zip = env.NABSUN_PASSKEY_ELECTRON_ZIP;
  const profile = env.NABSUN_PASSKEY_PROFILE;
  if (!zip && !profile) return null;
  if (!zip?.endsWith('.zip') || !profile) throw Error('Browser passkeys require both a patched Electron ZIP and a provisioning profile.');
  const manifest = JSON.parse(fs.readFileSync(zip + '.passkeys.json', 'utf8'));
  if (manifest.version !== version || require('electron/package.json').version !== version ||
      manifest.patch !== digest(patch) || manifest.archive !== digest(zip)) {
    throw Error('Rebuild the macOS passkey runtime for this Electron version and patch.');
  }
  if (manifest.arch !== (env.NABSUN_MAC_ARCH || process.arch) || manifest.arch !== runtimeArch(zip)) {
    throw Error('Passkey runtime architecture does not match this build.');
  }
  const grants = readProfile(path.resolve(profile), team);
  return signingOptions(path.resolve(zip), path.resolve(profile), grants);
}

function signingOptions(zip, profile, grants) {
  const base = path.resolve(__dirname, '../build/entitlements.mac.plist');
  const entitlements = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-sign-')), 'app.plist');
  fs.writeFileSync(entitlements, plist.build({ ...plist.parse(fs.readFileSync(base, 'utf8')), ...grants }));
  return { electronDist: zip, mac: { provisioningProfile: profile, entitlements, entitlementsInherit: base } };
}

function verifyBundle(app, team) {
  const embedded = path.join(app, 'Contents/embedded.provisionprofile');
  if (process.env.NABSUN_PASSKEY_PROFILE && digest(embedded) !== digest(process.env.NABSUN_PASSKEY_PROFILE)) {
    throw Error('The signed application contains a different provisioning profile.');
  }
  const grants = readProfile(embedded, team);
  const xml = execFileSync('/usr/bin/codesign', ['-d', '--entitlements', '-', '--xml', app], { encoding: 'utf8' });
  const signed = plist.parse(xml);
  for (const [name, expected] of Object.entries(grants)) {
    if (signed[name] !== expected) throw Error('Missing or invalid signed entitlement: ' + name);
  }
}

if (require.main === module) {
  const [, , command, input, output] = process.argv;
  if (command === 'build' && input && output) buildRuntime(path.resolve(input), path.resolve(output));
  else if (command === 'check') {
    const options = passkeyConfig(process.env, process.env.APPLE_TEAM_ID);
    if (!options) throw Error('Missing passkey runtime and profile.');
    fs.rmSync(path.dirname(options.mac.entitlements), { recursive: true, force: true });
  }
  else if (command === 'verify' && input) verifyBundle(path.resolve(input), process.env.APPLE_TEAM_ID);
  else throw Error('Use build <chromium-src> <gn-output> or check or verify <Nabsun.app>');
}
module.exports = { buildJobs, passkeyConfig, validateProfile, signingOptions };
