const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const yaml = require('js-yaml');

const workflow = yaml.load(fs.readFileSync(path.join(__dirname, '../.github/workflows/verify.yml'), 'utf8'));
const job = workflow.jobs.package;
const installers = job.steps.find(step => step.id === 'installers');
const upload = job.steps.find(step => step.id === 'upload-installers');
const summary = job.steps.find(step => step.name === 'Show package download');

test('releases wait for real native connection checks on all supported operating systems', () => {
  const connections = workflow.jobs['verify-connections'];
  assert.deepEqual(connections.strategy.matrix.os, ['windows-2022', 'macos-latest', 'ubuntu-latest']);
  assert(connections.steps.some(step => step.run === 'npm run verify:connections:native'));
  assert(connections.steps.some(step => step.run?.includes('connection-harness.js')));
  assert(connections.steps.some(step => step.run?.includes('xvfb-run')));
  for (const name of ['package', 'package-macos']) assert([workflow.jobs[name].needs].flat().includes('verify-connections'));
});

function fixture(t, version = '0.0.0') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nabsun-artifact-test-'));
  t.after(() => {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dir, 'release'));
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(path.join(__dirname, 'write-update-manifests.cjs'), path.join(dir, 'scripts', 'write-update-manifests.cjs'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));
  return dir;
}

function runStep(dir, step, env = {}) {
  const script = path.join(dir, 'step.ps1');
  fs.writeFileSync(script, "$ErrorActionPreference = 'Stop'\n$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'\n" + step.run);
  const shell = process.env.NABSUN_TEST_PWSH || (process.env.CI ? 'pwsh' : 'powershell.exe');
  return spawnSync(shell, ['-NoProfile', '-File', script], {
    cwd: dir, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, ...env, GITHUB_OUTPUT: path.join(dir, 'outputs.txt'), GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md') },
  });
}

test('stable rebuilds require explicit main-branch opt-in, an existing stable tag, and signing', t => {
  const gate = workflow.jobs['release-status'].steps.find(step => step.id === 'release');
  assert.equal(workflow.on.workflow_dispatch.inputs.rebuild_stable_release.default, false);
  const stubGit = "function git { $global:LASTEXITCODE = 0; if ($env:FIXTURE_EXISTING_TAG -eq 'true') { 'fixture-sha' } }\n";
  const cases = [
    { name: 'existing main push', event: 'push', optIn: 'false', expected: false },
    { name: 'new main push', event: 'push', optIn: 'false', existing: 'false', expected: true },
    { name: 'ordinary manual run', optIn: 'false', expected: false },
    { name: 'passkey candidate stays private', optIn: 'false', passkeys: 'true', validMode: 'true', other: 'true', expected: false },
    { name: 'passkeys without candidate', optIn: 'false', passkeys: 'true', error: true },
    { name: 'passkeys without signing', optIn: 'false', passkeys: 'true', validMode: 'true', signing: 'false', error: true },
    { name: 'explicit stable rebuild', expected: true },
    { name: 'missing tag', existing: 'false', error: true },
    { name: 'branch rebuild', ref: 'refs/heads/feature', error: true },
    { name: 'unsigned rebuild', signing: 'false', error: true },
    { name: 'conflicting modes', other: 'true', error: true },
    { name: 'prerelease rebuild', version: '2.0.0-rc.1', error: true },
    { name: 'non-manual opt-in', event: 'pull_request', error: true },
  ];
  for (const scenario of cases) {
    const dir = fixture(t, scenario.version ?? '2.0.0');
    const result = runStep(dir, { run: stubGit + gate.run }, {
      GITHUB_EVENT_NAME: scenario.event ?? 'workflow_dispatch',
      GITHUB_REF: scenario.ref ?? 'refs/heads/main',
      STABLE_REBUILD: scenario.optIn ?? 'true',
      PASSKEYS: scenario.passkeys ?? 'false',
      PASSKEY_MODE_VALID: scenario.validMode ?? 'false',
      OTHER_RELEASE_MODE: scenario.other ?? 'false',
      MAC_SIGNING_ENABLED: scenario.signing ?? 'true',
      FIXTURE_EXISTING_TAG: scenario.existing ?? 'true',
    });
    assert.equal(result.status, scenario.error ? 1 : 0, `${scenario.name}: ${result.error ?? result.stderr}`);
    if (!scenario.error) assert.match(fs.readFileSync(path.join(dir, 'outputs.txt'), 'utf8'),
      new RegExp(`production-release=${scenario.expected}`), scenario.name);
  }
  // Rebuild dispatches create artifacts, never replace public assets or tags.
  assert.equal(job.steps.find(step => step.id === 'gate').if,
    "github.event_name == 'push' && github.ref == 'refs/heads/main'");
  assert.match(upload.with.path, /release\/latest\.yml/);
  assert.match(upload.with.path, /release\/latest-mac\.yml/);
});

test('successful package jobs must upload both installers and checksums on every trigger', () => {
  // `needs` is a bare string with one dependency and a list with several, so
  // adding a platform to the gate changed its type and failed a test that is
  // really about uploads. What matters is that packaging waits for the
  // verification jobs, not how many there are.
  const needs = [job.needs].flat();
  assert.ok(
    needs.includes('verify'),
    `package must wait for the verify job; needs = ${JSON.stringify(job.needs)}`,
  );
  assert.equal(upload.if, undefined);
  assert.notEqual(upload['continue-on-error'], true);
  assert.equal(upload.with['if-no-files-found'], 'error');
  assert.match(upload.with.path, /-x64-setup\.exe/);
  assert.match(upload.with.path, /steps\.installers\.outputs\.portable/);
  assert.match(upload.with.path, /-arm64\.dmg/);
  assert.match(upload.with.path, /SHA256SUMS\.txt/);
  assert.ok(job.steps.indexOf(installers) < job.steps.indexOf(upload));
});

/** Everything a release ships, as the checksum step expects to find it. */
const ARTIFACTS = [
  'Nabsun-0.0.0-x64-setup.exe',
  'Nabsun-0.0.0-portable.exe',
  // Built on the macOS runner and downloaded into release/ before this step.
  'Nabsun-0.0.0-arm64.zip',
  'Nabsun-0.0.0-x64.zip',
];

test('the workflow generates correct checksums for every artifact it ships', t => {
  const dir = fixture(t);
  for (const name of ARTIFACTS) fs.writeFileSync(path.join(dir, 'release', name), name);
  const result = runStep(dir, installers);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const hashes = fs.readFileSync(path.join(dir, 'release/SHA256SUMS.txt'), 'utf8');
  for (const name of ARTIFACTS) {
    assert.ok(
      hashes.includes(`${createHash('sha256').update(name).digest('hex')}  ${name}`),
      `no checksum for ${name} in:\n${hashes}`,
    );
  }
  assert.match(fs.readFileSync(path.join(dir, 'outputs.txt'), 'utf8'), /version=0\.0\.0/);
});

test('a missing or empty portable installer fails even if setup exists', t => {
  const dir = fixture(t);
  fs.writeFileSync(path.join(dir, 'release/Nabsun-0.0.0-x64-setup.exe'), 'setup');
  fs.writeFileSync(path.join(dir, 'release/Nabsun-0.0.0-arm64.zip'), 'mac archive');
  fs.writeFileSync(path.join(dir, 'release/Nabsun-0.0.0-x64.zip'), 'intel archive');
  for (const empty of [false, true]) {
    if (empty) fs.writeFileSync(path.join(dir, 'release/Nabsun-0.0.0-portable.exe'), '');
    const result = runStep(dir, installers);
    assert.equal(result.status, 1, String(result.error));
    assert.match(result.stderr, empty ? /Installer is empty/ : /Expected installer missing/);
    assert.equal(fs.existsSync(path.join(dir, 'outputs.txt')), false);
  }
});

test('candidate checksums exclude portable builds even if a stale copy exists', t => {
  const version = '0.0.0-rc.1';
  const dir = fixture(t, version);
  for (const name of ARTIFACTS) {
    fs.writeFileSync(path.join(dir, 'release', name.replace('0.0.0', version)), name);
  }
  const result = runStep(dir, installers);
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const hashes = fs.readFileSync(path.join(dir, 'release/SHA256SUMS.txt'), 'utf8').trim().split(/\r?\n/);
  assert.equal(hashes.length, 3);
  assert.equal(fs.existsSync(path.join(dir, 'release/latest.yml')), false);
  assert.equal(fs.existsSync(path.join(dir, 'release/latest-mac.yml')), false);
  assert.ok(hashes.some(line => line.endsWith('-x64-setup.exe')));
  assert.ok(hashes.some(line => line.endsWith('-arm64.zip')));
  assert.ok(hashes.some(line => line.endsWith('-x64.zip')));
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'outputs.txt'), 'utf8'), /portable=/);
});

test('a missing macOS archive fails the release, like a missing installer', t => {
  // The archive is built on another runner and downloaded in. If that job is
  // removed or its upload silently stops matching, the release must fail rather
  // than quietly go out Windows-only.
  const dir = fixture(t);
  for (const name of ARTIFACTS.filter(n => n.endsWith('.exe'))) {
    fs.writeFileSync(path.join(dir, 'release', name), name);
  }
  const result = runStep(dir, installers);
  assert.equal(result.status, 1, String(result.error));
  assert.match(result.stderr, /Expected installer missing/);
  assert.match(result.stderr, /arm64\.zip/);
});

test('a public prerelease requires both Linux downloads and includes their hashes', t => {
  const version = '0.0.0-rc.2';
  const dir = fixture(t, version);
  const linux = [`Nabsun-${version}-linux-amd64.deb`, `Nabsun-${version}-linux-x86_64.AppImage`];
  for (const name of ARTIFACTS) {
    fs.writeFileSync(path.join(dir, 'release', name.replace('0.0.0', version)), name);
  }
  const releaseEnv = { BRANCH_RELEASE: 'true' };
  for (const name of linux) {
    const missing = runStep(dir, installers, releaseEnv);
    assert.equal(missing.status, 1);
    assert.ok(missing.stderr.includes(name));
    fs.writeFileSync(path.join(dir, 'release', name), name);
  }
  const present = runStep(dir, installers, releaseEnv);
  assert.equal(present.status, 0, present.stderr);
  const hashes = fs.readFileSync(path.join(dir, 'release/SHA256SUMS.txt'), 'utf8').trim().split(/\r?\n/);
  assert.equal(hashes.length, 5);
  for (const name of linux) {
    assert.ok(hashes.includes(`${createHash('sha256').update(name).digest('hex')}  ${name}`));
  }
  assert.ok(hashes.every(line => !line.endsWith('-portable.exe')));
});

test('a production release requires both Linux packages and the verified signing markers', t => {
  const dir = fixture(t);
  for (const name of ARTIFACTS) fs.writeFileSync(path.join(dir, 'release', name), name);
  const noDmg = runStep(dir, installers, { PRODUCTION_RELEASE: 'true' });
  assert.equal(noDmg.status, 1, noDmg.stderr || String(noDmg.error));
  assert.match(noDmg.stderr, /arm64\.dmg/);
  fs.writeFileSync(path.join(dir, 'release/Nabsun-0.0.0-arm64.dmg'), 'signed dmg');
  fs.writeFileSync(path.join(dir, 'release/Nabsun-0.0.0-x64.dmg'), 'signed Intel dmg');
  const linux = ['Nabsun-0.0.0-linux-amd64.deb', 'Nabsun-0.0.0-linux-x86_64.AppImage'];
  for (const name of linux) {
    const missingPackage = runStep(dir, installers, { PRODUCTION_RELEASE: 'true' });
    assert.equal(missingPackage.status, 1, missingPackage.stderr || String(missingPackage.error));
    assert.ok(missingPackage.stderr.includes(name));
    fs.writeFileSync(path.join(dir, 'release', name), name);
  }
  const missing = runStep(dir, installers, { PRODUCTION_RELEASE: 'true' });
  assert.equal(missing.status, 1, missing.stderr || String(missing.error));
  assert.match(missing.stderr, /missing the verified macOS signing marker/);
  fs.writeFileSync(path.join(dir, 'release/MACOS-SIGNING-arm64.txt'), 'verified');
  fs.writeFileSync(path.join(dir, 'release/MACOS-SIGNING-x64.txt'), 'verified');
  const noWindowsMarker = runStep(dir, installers, { PRODUCTION_RELEASE: 'true' });
  assert.equal(noWindowsMarker.status, 1, noWindowsMarker.stderr || String(noWindowsMarker.error));
  assert.match(noWindowsMarker.stderr, /verified Windows signing marker/);
  fs.writeFileSync(path.join(dir, 'release/WINDOWS-SIGNING.txt'), 'verified');
  const present = runStep(dir, installers, { PRODUCTION_RELEASE: 'true' });
  assert.equal(present.status, 0, present.stderr || String(present.error));
  assert.match(fs.readFileSync(path.join(dir, 'outputs.txt'), 'utf8'), /mac-signed=true/);
  const hashes = fs.readFileSync(path.join(dir, 'release/SHA256SUMS.txt'), 'utf8').trim().split(/\r?\n/);
  assert.equal(hashes.length, 8);
  assert.match(workflow.jobs['package-linux'].if, /needs.release-status.outputs.production-release == 'true'/);
  const publish = job.steps.find(step => step.name === 'Publish the release');
  for (const name of linux) {
    assert.ok(hashes.includes(`${createHash('sha256').update(name).digest('hex')}  ${name}`));
    assert.ok(publish.with.files.includes(name.slice('Nabsun-0.0.0'.length)));
  }
  for (const [name, assets] of [
    ['latest.yml', ['Nabsun-0.0.0-x64-setup.exe']],
    ['latest-mac.yml', ['Nabsun-0.0.0-arm64.zip', 'Nabsun-0.0.0-x64.zip']],
  ]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'release', name), 'utf8'));
    assert.equal(manifest.version, '0.0.0');
    assert.deepEqual(manifest.files.map(file => file.url), assets);
    for (const asset of manifest.files) {
      assert.equal(asset.sha512, createHash('sha512').update(asset.url).digest('base64'));
      assert.equal(asset.size, Buffer.byteLength(asset.url));
    }
  }
});

test('the summary links successful uploads and reports failed uploads honestly', t => {
  for (const outcome of ['success', 'failure']) {
    const dir = fixture(t);
    const url = 'https://github.com/example/test/actions/runs/1/artifacts/2';
    const result = runStep(dir, summary, { UPLOAD_OUTCOME: outcome, INSTALLER_URL: url, PACKAGE_VERSION: '0.0.0' });
    assert.equal(result.status, 0, result.stderr || String(result.error));
    const markdown = fs.readFileSync(path.join(dir, 'summary.md'), 'utf8');
    if (outcome === 'success') assert.ok(markdown.includes(`](${url})`));
    else {
      assert.match(markdown, /No downloadable package was uploaded/);
      assert.equal(markdown.includes(url), false);
    }
  }
});
