const assert = require('node:assert/strict');
const { test } = require('node:test');
const { macSigningConfig } = require('./macos-signing-config.cjs');
const settings = { APPLE_TEAM_ID: 'ABC1234567', MAC_SIGNING_IDENTITY: 'Developer ID Application: Example LLC (ABC1234567)',
  CSC_LINK:'test-encrypted-p12',CSC_KEY_PASSWORD:'test-password',APPLE_API_KEY:'/temporary/test.p8',APPLE_API_KEY_ID:'TESTKEY123',APPLE_API_ISSUER:'test-issuer' };
test('macOS release configuration rejects missing credentials and ad-hoc/mismatched identities', () => {
  for(const name of Object.keys(settings)) { const env={...settings}; delete env[name]; assert.throws(()=>macSigningConfig(env)); }
  for(const identity of ['-', 'Apple Development: Example LLC (ABC1234567)', 'Developer ID Application: Example LLC (ZZZ1234567)']) {
    assert.throws(()=>macSigningConfig({...settings,MAC_SIGNING_IDENTITY:identity}));
  }
});
test('macOS signed configuration overrides the ad-hoc identity and requires notarization', async () => {
  const { getConfig, validateConfiguration } = require('app-builder-lib/out/util/config/config');
  const { DebugLogger } = require('builder-util');
  const path = require('node:path'), previous = {};
  let config;
  try {
    for(const [name,value] of Object.entries({...settings, NABSUN_PRODUCTION_UPDATE_FEED: 'true'})){previous[name]=process.env[name];process.env[name]=value;}
    config=await getConfig(path.resolve(__dirname,'..'),'electron-builder.macos-signed.cjs',null);
  }finally{for(const [name,value] of Object.entries(previous)){if(value===undefined)delete process.env[name];else process.env[name]=value;}}
  await validateConfiguration(config,new DebugLogger(false));
  assert.equal(config.mac.identity,'Example LLC (ABC1234567)');
  // Exercise the installed builder's identity selector: a prefixed name throws
  // before keychain discovery, while this qualifier is accepted.
  const signer = require('app-builder-lib/out/codeSign/macCodeSign');
  const previousIdentities = signer.findIdentityRawResult;
  try {
    signer.findIdentityRawResult = Promise.resolve([]);
    assert.throws(() => signer.findIdentity('Developer ID Application', settings.MAC_SIGNING_IDENTITY), /Please remove prefix/);
    assert.equal(await signer.findIdentity('Developer ID Application', config.mac.identity), null);
  } finally {
    signer.findIdentityRawResult = previousIdentities;
  }
  assert.equal(config.mac.notarize,true); assert.equal(config.mac.hardenedRuntime,true); assert.equal(config.forceCodeSigning,true);
  assert.deepEqual(config.publish, { provider: 'github', owner: 'naveenalavilli', repo: 'nabsun' });
  assert.equal(macSigningConfig(settings).publish, null);
  const development=await getConfig(path.resolve(__dirname,'..'),'electron-builder.ci.yml',null);
  assert.equal(development.mac.identity,'-');
});
test('production releases and manual candidates use the protected signed macOS job', () => {
  const fs = require('node:fs'), path = require('node:path'), yaml = require('js-yaml');
  const workflow = yaml.load(fs.readFileSync(path.join(__dirname,'../.github/workflows/verify.yml'),'utf8'));
  const job = workflow.jobs['package-macos-signed'];
  assert.match(job.if,/workflow_dispatch/); assert.match(job.if,/MAC_SIGNING_ENABLED/);
  assert.match(job.if,/inputs.mac_signed_candidate/);
  assert.match(job.if,/release-status\.outputs\.production-release/);
  assert.match(workflow.jobs.package.if,/!inputs.mac_signed_candidate/);
  assert.match(workflow.jobs.package.if,/package-macos-signed\.result == 'success'/);
  assert.match(workflow.jobs['package-macos'].if,/!inputs.mac_signed_candidate/);
  assert.match(workflow.jobs['package-macos'].if,/production-release != 'true'/);
  assert.equal(job.environment,'mac-signing');
  assert(job.needs.includes('release-status') && job.needs.includes('verify-macos') && job.needs.includes('verify-action-workflows'));
  const build=job.steps.findIndex(step=>step.name==='Build and notarize Developer ID application');
  const verify=job.steps.findIndex(step=>step.name==='Verify distributed notarized installers');
  const releaseUpload=job.steps.findIndex(step=>step.name==='Upload verified notarized macOS release archive');
  const candidateUpload=job.steps.findIndex(step=>step.name==='Upload verified notarized macOS candidate');
  assert(build>=0 && build<verify && verify<releaseUpload && releaseUpload<candidateUpload);
  assert.deepEqual(job.strategy.matrix.include.map(entry => entry.arch), ['arm64', 'x64']);
  assert.match(job.steps[build].run,/--mac dmg zip "--\$NABSUN_MAC_ARCH"/);
  assert.match(job.steps[verify].run,/ditto -x -k/);
  assert.match(job.steps[verify].run,/hdiutil attach -readonly -nobrowse/);
  assert.match(job.steps[verify].run,/notarytool submit "\$archive".*--wait/);
  assert.match(job.steps[verify].run,/notarytool submit "\$installer".*--wait/);
  assert.match(job.steps[verify].run,/stapler staple "\$installer"/);
  assert.match(job.steps[verify].run,/stapler validate "\$installer"/);
  assert.match(job.steps[verify].run,/Nabsun-\$version-\$NABSUN_MAC_ARCH\.dmg/);
  assert.match(job.steps[verify].run,/shasum -a 256.*\.dmg.*\.zip/);
  assert.match(job.steps[verify].run,/verify-macos-signatures.sh/);
  assert.match(job.steps[verify].run,/lipo -archs.*= "\$expected_arch"/);
  assert.match(job.steps[verify].run,/smoke-macos-app.sh/);
  assert.match(job.steps[verify].run,/MACOS-SIGNING-\$NABSUN_MAC_ARCH\.txt/);
  assert.match(job.steps[releaseUpload].if,/production-release == 'true'/);
  assert.match(job.steps[releaseUpload].with.name,/^nabsun-macos-/);
  assert.match(job.steps[releaseUpload].with.path,/outputs\.installer/);
  assert.match(job.steps[candidateUpload].if,/inputs.mac_signed_candidate/);
  assert.match(job.steps[candidateUpload].with.name,/^nabsun-notarized-macos-/);
  assert.match(job.steps[candidateUpload].with.path,/outputs\.installer/);
  assert(!job.steps.some(step=>step.uses?.includes('action-gh-release')));
  assert(job.steps.some(step=>step.if==='always()' && step.run.includes('nabsun-notarization.p8')));
});

test('a new main version requires Mac signing before the release job can publish', () => {
  const fs = require('node:fs'), path = require('node:path'), yaml = require('js-yaml');
  const workflow = yaml.load(fs.readFileSync(path.join(__dirname,'../.github/workflows/verify.yml'),'utf8'));
  const status = workflow.jobs['release-status'];
  assert.equal(status.outputs['production-release'],'${{ steps.release.outputs.production-release }}');
  const gate = status.steps.find(step=>step.id==='release');
  assert.match(gate.run,/refs\/heads\/main/);
  assert.match(gate.run,/git ls-remote --tags/);
  assert.match(gate.run,/requires MAC_SIGNING_ENABLED=true/);
  const installers = workflow.jobs.package.steps.find(step=>step.id==='installers');
  assert.equal(installers.env.PRODUCTION_RELEASE,'${{ needs.release-status.outputs.production-release }}');
  assert.match(installers.run,/Production release is missing the verified macOS signing marker/);
  assert.match(installers.run,/arm64\.dmg/);
  const publish = workflow.jobs.package.steps.find(step=>step.name==='Publish the release');
  assert.match(publish.with.body,/macOS is Developer ID signed and Apple-notarized/);
  assert.match(publish.with.files,/arm64\.dmg/);
  assert.match(publish.with.files,/x64\.dmg/);
  assert.doesNotMatch(publish.with.body,/xattr|Nothing here is code-signed/);
});

test('browser passkeys require the paired runtime and approved Developer ID profile', () => {
  const { validateProfile } = require('./macos-passkeys.cjs');
  assert.equal(macSigningConfig(settings).electronDist, undefined);
  for (const name of ['NABSUN_PASSKEY_PROFILE', 'NABSUN_PASSKEY_ELECTRON_ZIP']) {
    assert.throws(() => macSigningConfig({ ...settings, [name]: 'fixture.zip' }), /require both/);
  }
  const team = settings.APPLE_TEAM_ID;
  const profile = {
    TeamIdentifier: [team], ProvisionsAllDevices: true, ExpirationDate: new Date(Date.now() + 86400000),
    Entitlements: {
      'com.apple.developer.team-identifier': team,
      'com.apple.application-identifier': team + '.com.nabsun.app',
      'com.apple.developer.web-browser.public-key-credential': true,
      'unrelated': true,
    },
  };
  const grants = validateProfile(profile, team);
  assert.equal(grants.unrelated, undefined);
  for (const change of [{ ExpirationDate: new Date(0) }, { TeamIdentifier: ['OTHER'] }, { ProvisionsAllDevices: false }]) {
    assert.throws(() => validateProfile({ ...profile, ...change }, team));
  }
  for (const key of Object.keys(grants)) {
    assert.throws(() => validateProfile({ ...profile, Entitlements: { ...profile.Entitlements, [key]: false } }, team));
  }
});

test('only the main browser receives the managed passkey entitlement', async () => {
  const { signingOptions } = require('./macos-passkeys.cjs');
  const { validateConfiguration } = require('app-builder-lib/out/util/config/config');
  const { DebugLogger } = require('builder-util');
  const fs = require('node:fs'), path = require('node:path'), plist = require('plist');
  const key = 'com.apple.developer.web-browser.public-key-credential';
  const options = signingOptions('/fixture/dist.zip', '/fixture/app.provisionprofile', { [key]: true });
  try {
    await validateConfiguration(options, new DebugLogger(false));
    const read = file => plist.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(read(options.mac.entitlements)[key], true);
    assert.equal(read(options.mac.entitlements)['com.apple.security.cs.allow-jit'], true);
    assert.equal(read(options.mac.entitlementsInherit)[key], undefined);
  } finally {
    fs.unlinkSync(options.mac.entitlements);
    fs.rmdirSync(path.dirname(options.mac.entitlements));
  }
});

test('native browser passkeys are restricted to explicit signed candidate builds', () => {
  const fs = require('node:fs'), path = require('node:path'), yaml = require('js-yaml');
  const workflow = yaml.load(fs.readFileSync(path.join(__dirname, '../.github/workflows/verify.yml'), 'utf8'));
  assert.equal(workflow.on.workflow_dispatch.inputs.mac_browser_passkeys.default, false);
  const steps = workflow.jobs['package-macos-signed'].steps;
  const prepare = steps.find(step => step.name === 'Prepare approved browser passkey candidate');
  assert.equal(prepare.if, "github.event_name == 'workflow_dispatch' && inputs.mac_signed_candidate && inputs.mac_browser_passkeys");
  assert.match(prepare.env.PROFILE_BASE64, /secrets.MAC_PASSKEY_PROFILE_BASE64/);
  assert.match(prepare.env.RUNTIME_MANIFEST, /vars.*MANIFEST.*matrix.arch/);
  assert.match(prepare.run, /macos-passkeys.cjs check/);
  assert(steps.indexOf(prepare) < steps.findIndex(step => step.env?.CSC_LINK));
  assert(steps.some(step => step.run?.includes('smoke-macos-passkeys.cjs')));
  assert(steps.some(step => step.if === 'always()' && step.run.includes('nabsun-passkeys.provisionprofile')));
  for (const step of steps.filter(step => step.uses?.startsWith('actions/upload-artifact'))) {
    assert.doesNotMatch(step.with.path, /provisionprofile|nabsun-electron/);
  }
});

test('runtime pin verification rejects a modified archive before reading signing material', () => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
  const { createHash } = require('node:crypto');
  const { passkeyConfig } = require('./macos-passkeys.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'passkey-test-'));
  try {
    const zip = path.join(dir, 'dist.zip');
    const version = require('electron/package.json').version;
    const patch = fs.readFileSync(path.join(__dirname, '../build/electron-' + version + '-macos-passkeys.patch'));
    fs.writeFileSync(zip, 'modified');
    fs.writeFileSync(zip + '.passkeys.json', JSON.stringify({
      version, arch: 'arm64', patch: createHash('sha256').update(patch).digest('hex'),
      archive: createHash('sha256').update('approved').digest('hex'),
    }));
    assert.throws(() => passkeyConfig({
      NABSUN_PASSKEY_ELECTRON_ZIP: zip, NABSUN_PASSKEY_PROFILE: 'missing.provisionprofile',
    }, settings.APPLE_TEAM_ID), /Rebuild the macOS passkey runtime/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('native compilation uses bounded concurrency even without an explicit job count', () => {
  const { buildJobs } = require('./macos-passkeys.cjs');
  assert.equal(buildJobs(), '3');
  assert.equal(buildJobs('1'), '1');
  for (const value of ['0', '-1', '100', '1.5', 'auto', '']) assert.throws(() => buildJobs(value));
});
