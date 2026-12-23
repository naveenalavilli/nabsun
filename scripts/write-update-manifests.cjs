const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { pipeline } = require('node:stream/promises');

async function writeUpdateManifests(directory, version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Automatic updates require a stable release version.');
  const manifest = async (name, assets) => {
    const files = await Promise.all(assets.map(async url => {
      const filename = path.join(directory, url);
      const stat = await fs.promises.stat(filename);
      if (!stat.isFile() || !stat.size) throw Error(`Missing update asset: ${url}`);
      const hash = createHash('sha512');
      await pipeline(fs.createReadStream(filename), hash);
      return { url, size: stat.size, sha512: hash.digest('base64') };
    }));
    const [first] = files;
    // JSON is a subset of YAML. Keep ordering stable for reproducible manifests.
    const payload = { version, files, path: first.url, sha512: first.sha512, releaseDate: new Date().toISOString() };
    await fs.promises.writeFile(path.join(directory, name), JSON.stringify(payload, null, 2) + '\n');
  };
  await Promise.all([
    manifest('latest.yml', [`Nabsun-${version}-x64-setup.exe`]),
    manifest('latest-mac.yml', [`Nabsun-${version}-arm64.zip`, `Nabsun-${version}-x64.zip`]),
  ]);
}

if (require.main === module) {
  const root = path.join(__dirname, '..');
  writeUpdateManifests(path.join(root, 'release'), require('../package.json').version)
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { writeUpdateManifests };
