const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

async function main() {
  const install = require.resolve('electron/install.js');
  const attempts = process.env.CI ? 3 : 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const result = spawnSync(process.execPath, [install], {
      stdio: 'inherit',
      timeout: 120_000,
      windowsHide: true,
    });
    if (result.status === 0) return;
    if (result.error) console.error(result.error.message);
    if (attempt === attempts) {
      process.exitCode = result.status ?? 1;
      return;
    }
    console.warn(`Electron setup failed (attempt ${attempt}/${attempts}). Retrying.`);
    await delay(attempt * 5_000);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
