const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('yaml');

function verifyPackagedUpdateFeed(resources, publisher) {
  if (!publisher?.trim()) throw Error('Expected a signing publisher for production automatic updates.');
  const config = parse(fs.readFileSync(path.join(resources, 'app-update.yml'), 'utf8'), { maxAliasCount: 0 });
  if (!config || config.provider !== 'github' || config.owner !== 'naveenalavilli' || config.repo !== 'nabsun' ||
      config.host || config.protocol || config.private || config.token || !Array.isArray(config.publisherName) ||
      config.publisherName.length !== 1 || config.publisherName[0] !== publisher) {
    throw Error('The packaged update feed does not match the production repository and signing publisher.');
  }
}

if (require.main === module) {
  try {
    verifyPackagedUpdateFeed(process.argv[2], process.env.WINDOWS_SIGNING_PUBLISHER);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { verifyPackagedUpdateFeed };
