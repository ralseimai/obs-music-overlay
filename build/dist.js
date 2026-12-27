'use strict';
// Starts electron-builder with the same Bun executable that runs this file, so no separate Node install is needed.
//   bun run dist       -> Windows installer: dist/OBS-Music-Overlay-Setup-<version>.exe
//   bun run pack       -> unpacked app folder only: dist/win-unpacked (quick check)
const { spawnSync } = require('child_process');
const cli = require.resolve('electron-builder/cli.js');
const args = [cli, '--win', ...(process.argv.includes('--dir') ? ['--dir'] : ['nsis'])];
const res = spawnSync(process.execPath, args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    // No code signing certificate is configured; skip the search for one.
    CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY || 'false',
  },
});
process.exit(res.status == null ? 1 : res.status);
