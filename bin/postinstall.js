'use strict';

// Runs only on `npm install -g tgthr` (never during `npx tgthr` or CI).
// Downloads and launches the TGTHR IDE desktop installer automatically so `npm i -g tgthr`
// installs the desktop IDE in one step in addition to adding `tgthr` to PATH.

const isGlobal = process.env.npm_config_global === 'true';
const isNpx = String(process.env.npm_command || '').toLowerCase() === 'exec' ||
  String(process.env.npm_lifecycle_script || '').includes('_npx') ||
  String(process.cwd()).includes('_npx');

if (!isGlobal || isNpx || process.env.CI || process.env.TGTHR_SKIP_POSTINSTALL) {
  process.exit(0);
}

const { runInstaller } = require('./install');
runInstaller().catch((err) => {
  console.error('Run `tgthr install` to finish installing TGTHR IDE:', err && err.message ? err.message : err);
});
