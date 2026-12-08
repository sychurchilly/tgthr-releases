#!/usr/bin/env node
'use strict';

// Official TGTHR CLI (`npx tgthr` and `npm i -g tgthr`).
// - `npx tgthr` or `tgthr install` / `tgthr update`: downloads the newest verified TGTHR IDE
//   release for this OS & CPU, verifies its SHA-256 checksum, and installs it.
// - When installed globally (`npm i -g tgthr`), `tgthr <folder>` (e.g. `tgthr .`) opens that
//   project in TGTHR IDE if TGTHR is already installed, or installs TGTHR first if not found.

const https = require('https');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync, spawn, spawnSync } = require('child_process');

const REPO = 'sychurchilly/tgthr-releases';
const args = process.argv.slice(2);
const DRY_RUN = Boolean(process.env.TGTHR_INSTALL_DRYRUN || args.includes('--dry-run'));

if (args.includes('--version') || args.includes('-v')) {
  console.log(require('../package.json').version);
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  console.log([
    'TGTHR IDE — https://tgthrapp.com',
    '',
    'Usage:',
    '  npx tgthr              Download, verify, and install TGTHR IDE',
    '  npm i -g tgthr         Install TGTHR IDE + add `tgthr` command to PATH',
    '  tgthr .                Open current folder in TGTHR IDE',
    '  tgthr install          Download and install the newest TGTHR release',
  ].join('\n'));
  process.exit(0);
}

function findInstalledApp() {
  if (process.platform === 'win32') {
    const candidates = [
      path.join(process.env.LOCALAPPDATA || '', 'Programs', 'TGTHR', 'TGTHR.exe'),
      path.join(process.env.ProgramFiles || '', 'TGTHR', 'TGTHR.exe'),
    ];
    for (const c of candidates) {
      if (c && fs.existsSync(c)) return c;
    }
  } else if (process.platform === 'darwin') {
    const candidates = [
      '/Applications/TGTHR.app/Contents/MacOS/TGTHR',
      path.join(os.homedir(), 'Applications', 'TGTHR.app', 'Contents', 'MacOS', 'TGTHR'),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
  } else if (process.platform === 'linux') {
    const p = path.join(os.homedir(), '.local', 'bin', 'TGTHR.AppImage');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function fail(msg) {
  console.error(`TGTHR was not installed: ${msg}`);
  process.exit(1);
}

function detectTargetSuffix() {
  const plat = process.env.TGTHR_INSTALL_OS || process.platform;
  let arch = process.env.TGTHR_INSTALL_ARCH || process.arch;

  if (plat === 'win32') {
    const nativeEnv = String(process.env.PROCESSOR_ARCHITEW6432 || process.env.PROCESSOR_ARCHITECTURE || '').toUpperCase();
    if (nativeEnv === 'ARM64') arch = 'arm64';
    if (arch === 'arm64') return '-win-arm64.exe';
    if (arch === 'x64') return '-win-x64.exe';
    fail(`TGTHR needs 64-bit Windows (reported architecture: ${arch}).`);
  }

  if (plat === 'darwin') {
    try {
      const armOpt = execFileSync('sysctl', ['-n', 'hw.optional.arm64'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (armOpt === '1' && !process.env.TGTHR_INSTALL_ARCH) arch = 'arm64';
    } catch {}
    if (arch === 'arm64') return '-mac-arm64.dmg';
    if (arch === 'x64') return '-mac-x64.dmg';
    fail(`Unsupported Mac architecture '${arch}'.`);
  }

  if (plat === 'linux') {
    if (arch === 'x64') return '-linux-x86_64.AppImage';
    fail(`There is no Linux build for '${arch}' yet (x86_64 supported).`);
  }

  fail(`Unsupported platform '${plat}'.`);
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    https
      .get(
        url,
        {
          headers: {
            'User-Agent': 'tgthr-cli',
            Accept: 'application/vnd.github+json',
          },
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return resolve(getJson(res.headers.location));
          }
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
            try {
              resolve(JSON.parse(raw));
            } catch (e) {
              reject(e);
            }
          });
        }
      )
      .on('error', reject);
  });
}

function downloadFile(url, dest, expectedSize) {
  return new Promise((resolve, reject) => {
    const request = (targetUrl) => {
      https
        .get(targetUrl, { headers: { 'User-Agent': 'tgthr-cli' } }, (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            return request(res.headers.location);
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`Download returned HTTP ${res.statusCode}`));
          }
          const total = Number(res.headers['content-length'] || expectedSize || 0);
          let received = 0;
          let lastPct = -1;
          const out = fs.createWriteStream(dest);
          res.on('data', (chunk) => {
            received += chunk.length;
            if (total > 0 && process.stdout.isTTY) {
              const pct = Math.min(100, Math.floor((received / total) * 100));
              if (pct !== lastPct) {
                lastPct = pct;
                process.stdout.write(`\rDownloading... ${pct}% (${Math.round(received / 1048576)} / ${Math.round(total / 1048576)} MB)`);
              }
            }
          });
          res.pipe(out);
          out.on('finish', () => {
            if (process.stdout.isTTY) process.stdout.write('\n');
            out.close(() => resolve());
          });
          out.on('error', reject);
        })
        .on('error', reject);
    };
    request(url);
  });
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const s = fs.createReadStream(filePath);
    s.on('data', (d) => hash.update(d));
    s.on('end', () => resolve(hash.digest('hex').toLowerCase()));
    s.on('error', reject);
  });
}

async function runInstaller() {
  const suffix = detectTargetSuffix();
  console.log('Looking for the newest TGTHR release...');
  let release;
  try {
    release = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`);
  } catch (e) {
    fail(`Could not reach the release server (${e.message}).`);
  }

  const asset = (release.assets || []).find((a) => String(a.name || '').endsWith(suffix));
  if (!asset || !asset.browser_download_url) {
    fail(`Release ${release.tag_name || 'latest'} has no installer matching ${suffix}.`);
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tgthr-cli-'));
  const filePath = path.join(workDir, asset.name);

  try {
    const mb = Math.max(1, Math.round((asset.size || 0) / 1048576));
    console.log(`Downloading ${asset.name} (${mb} MB)...`);
    await downloadFile(asset.browser_download_url, filePath, asset.size);

    const m = /^sha256:([0-9a-f]{64})$/i.exec(String(asset.digest || ''));
    if (m) {
      const actual = await sha256File(filePath);
      if (actual !== m[1].toLowerCase()) {
        fail('Downloaded file failed SHA-256 verification and was discarded.');
      }
      console.log('Verified SHA-256 checksum.');
    }

    if (DRY_RUN) {
      console.log(`Dry run: ${asset.name} downloaded and verified (${release.tag_name}).`);
      return;
    }

    if (process.platform === 'win32') {
      console.log(`Starting the TGTHR ${release.tag_name} installer...`);
      const r = spawnSync(filePath, [], { stdio: 'inherit' });
      if (r.status === 0) console.log('Done. TGTHR is in the Start menu.');
      else console.log('Installer closed before finishing.');
    } else if (process.platform === 'darwin') {
      const attach = execFileSync('hdiutil', ['attach', filePath, '-nobrowse', '-readonly'], { encoding: 'utf8' });
      const volLine = attach.split('\n').find((l) => l.includes('/Volumes/'));
      const mounted = volLine ? volLine.split('\t').pop().trim() : '';
      if (!mounted || !fs.existsSync(path.join(mounted, 'TGTHR.app'))) {
        fail('Could not open the downloaded disk image.');
      }
      try {
        let dest = '/Applications';
        try {
          fs.accessSync(dest, fs.constants.W_OK);
        } catch {
          dest = path.join(os.homedir(), 'Applications');
          fs.mkdirSync(dest, { recursive: true });
        }
        fs.rmSync(path.join(dest, 'TGTHR.app'), { recursive: true, force: true });
        execFileSync('cp', ['-R', path.join(mounted, 'TGTHR.app'), `${dest}/`]);
        try {
          execFileSync('xattr', ['-cr', path.join(dest, 'TGTHR.app')], { stdio: 'ignore' });
        } catch {}
        console.log(`Done. TGTHR is in ${dest}.`);
      } finally {
        try {
          execFileSync('hdiutil', ['detach', mounted, '-quiet'], { stdio: 'ignore' });
        } catch {}
      }
    } else {
      const binDir = path.join(os.homedir(), '.local', 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const targetBin = path.join(binDir, 'TGTHR.AppImage');
      fs.copyFileSync(filePath, targetBin);
      fs.chmodSync(targetBin, 0o755);
      console.log(`Done. Installed to ${targetBin}`);
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

module.exports = { runInstaller, findInstalledApp };

if (require.main === module) {
  const explicitInstall = args[0] === 'install' || args[0] === 'update' || DRY_RUN;
  const targetPathArg = !explicitInstall && args.find((a) => !a.startsWith('-'));

  // If user passed a folder path (e.g. `tgthr .`) and TGTHR is already installed, launch it!
  if (targetPathArg) {
    const exe = findInstalledApp();
    if (exe) {
      const resolved = path.resolve(targetPathArg);
      const child = spawn(exe, [resolved], { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
      process.exit(0);
    }
  }

  runInstaller().catch((err) => fail(err.message || String(err)));
}
