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
