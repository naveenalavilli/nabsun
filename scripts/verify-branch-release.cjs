const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const yaml = require('js-yaml');
const { prepareBranchRelease } = require('./prepare-branch-release.cjs');
const spec = { event:'workflow_dispatch', ref:'refs/heads/pre-release', optIn:'true', version:'1.0.1-rc.1', notes:'## 1.0.1-rc.1 - Branch preview\n\n- New chat screen.\n\n## 1.0.0 - Prior release\n\nOlder changes.' };

test('branch publication requires explicit opt-in and cannot run from main, a tag, or a PR', () => {
  for (const patch of [{event:'push'}, {event:'pull_request'}, {optIn:'false'}, {ref:'refs/heads/main'}, {ref:'refs/heads/master'}, {ref:'refs/tags/v1.0.1-rc.1'}])
    assert.throws(() => prepareBranchRelease({...spec,...patch}), /explicit manual/);
  assert.throws(() => prepareBranchRelease({...spec,version:'1.0.1'}), /prerelease version/);
  assert.throws(() => prepareBranchRelease({...spec,ref:'refs/heads/feature'}), /requires the pre-release branch/);
});
test('notes and filenames match the exact prerelease and omit older version entries', () => {
  const release = prepareBranchRelease(spec);
  assert.equal(release.tag,'v1.0.1-rc.1');
  assert.match(release.body,/New chat screen/);
  assert.doesNotMatch(release.body,/Older changes/);
  assert.match(release.body,/unsigned/);
  assert.deepEqual(release.files, [
    'Nabsun-1.0.1-rc.1-x64-setup.exe', 'Nabsun-1.0.1-rc.1-arm64.zip', 'Nabsun-1.0.1-rc.1-x64.zip',
    'Nabsun-1.0.1-rc.1-linux-amd64.deb', 'Nabsun-1.0.1-rc.1-linux-x86_64.AppImage', 'SHA256SUMS.txt',
  ]);
  assert.doesNotMatch(release.body,/portable/);
  assert.throws(() => prepareBranchRelease({...spec,notes:'## 1.0.0 - Prior release'}), /RELEASE_NOTES/);
});
test('the actual workflow publishes only the verified commit and keeps prereleases away from latest stable', () => {
  const workflow=yaml.load(fs.readFileSync('.github/workflows/verify.yml','utf8'));
  assert.equal(workflow.on.workflow_dispatch.inputs.branch_prerelease.default,false);
  const steps=workflow.jobs.package.steps;
  const gate=steps.find(step=>step.id==='branch_release');
  assert.match(gate.if,/inputs.branch_prerelease/);
  assert.match(gate.if,/workflow_dispatch/);
  assert.match(gate.if,/github.ref == 'refs\/heads\/pre-release'/);
  assert.match(gate.run,/git ls-remote --tags/);
  const productionStatus = workflow.jobs['release-status'].steps.find(step => step.id === 'release');
  assert.match(productionStatus.run, /if \(\$version -match '\^\\d\+\\\.\\d\+\\\.\\d\+\$'\) \{\s+\$tag = "v\$version"\s+\$existing = git ls-remote/);
  const publish=steps.find(step=>step.name==='Publish branch prerelease');
  const build=steps.find(step=>step.name==='Build installers');
  assert.match(build.run,/if \(\$version -match[^\n]+\n\s+\.\/scripts\/ci-run\.ps1 dist:win:ci:setup/);
  assert.match(require('../package.json').scripts['dist:win:ci:setup'],/--win nsis --x64/);
  assert.doesNotMatch(publish.with.files,/portable/);
  assert.match(publish.with.files,/-x64\.zip/);
  assert.match(publish.with.files,/-linux-amd64\.deb/);
  assert.match(publish.with.files,/-linux-x86_64\.AppImage/);
  assert.match(workflow.jobs['package-linux'].if,/inputs.branch_prerelease.*refs\/heads\/pre-release/);
  assert.match(workflow.jobs.package.if,/needs.package-linux.result == 'success'/);
  assert.deepEqual(workflow.jobs['package-macos'].strategy.matrix.include, [
    { runner: 'macos-latest', arch: 'arm64' }, { runner: 'macos-15-intel', arch: 'x64' },
  ]);
  assert.equal(publish.with.prerelease,true);
  assert.equal(publish.with.make_latest,false);
  assert.equal(publish.with.target_commitish,'${{ github.sha }}');
  assert.match(publish.if,/branch_release.outputs.tag/);
  assert.deepEqual(workflow.jobs.package.needs,['release-status','verify','verify-macos','package-macos','package-macos-signed','package-windows-signed','verify-connections','verify-action-workflows','package-linux']);
});

test('Windows-only test release has one installer plus checksum and does not claim Mac assets',()=>{
  const release=prepareBranchRelease({...spec,ref:'refs/heads/feature',windowsOnly:true});
  assert.deepEqual(release.files,['Nabsun-1.0.1-rc.1-x64-setup.exe','SHA256SUMS.txt']);
  assert.match(release.body,/Windows-only test preview/);
  assert.doesNotMatch(release.body,/-portable\.exe|-arm64\.zip/);
  for(const patch of [{event:'push'},{optIn:'false'},{ref:'refs/heads/main'}])assert.throws(()=>prepareBranchRelease({...spec,...patch,windowsOnly:true}),/explicit manual/);
});
test('Windows-only workflow is opt-in, verifies before NSIS build, and publishes the exact tested commit',()=>{
  const workflow=yaml.load(fs.readFileSync('.github/workflows/verify.yml','utf8'));
  assert.equal(workflow.on.workflow_dispatch.inputs.windows_test_installer.default,false);
  for(const[name,job]of Object.entries(workflow.jobs)){
    if(name==='windows-test')continue;
    if(name==='package'){
      assert.match(job.if,/!inputs.windows_test_installer/);
      assert.match(job.if,/package-windows-signed\.result == 'success'/);
      continue;
    }
    assert.match(job.if,/!inputs.windows_test_installer/);
  }
  const job=workflow.jobs['windows-test'];assert.equal(job['runs-on'],'windows-2022');
  assert.match(job.if,/inputs.windows_test_installer/);assert.match(job.if,/workflow_dispatch/);assert.match(job.if,/github.ref != 'refs\/heads\/main'/);
  const build=job.steps.findIndex(step=>step.name==='Build Windows installer only');
  assert.match(job.steps[build].run,/--win nsis --x64/);
  assert.ok(job.steps.findIndex(step=>step.name==='Windows regression checks')<build);
  assert.match(job.steps.find(step=>step.name==='Windows regression checks').run,/verify:delegation/);
  assert.equal(job.steps.find(step=>step.id==='release').env.RELEASE_OPT_IN,'${{ inputs.windows_test_installer }}');
  const publish=job.steps.find(step=>step.name==='Publish Windows test installer');
  assert.equal(publish.with.target_commitish,'${{ github.sha }}');assert.equal(publish.with.prerelease,true);assert.equal(publish.with.make_latest,false);
  assert.equal(publish.with.files.trim().split(/\r?\n/).length,2);assert.doesNotMatch(publish.with.files,/portable|arm64/);
});

