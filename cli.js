#!/usr/bin/env node
'use strict';

// Official TGTHR CLI (`npx -y tgthr@latest` and `npm i -g tgthr`).
// - `npx tgthr` or `tgthr install` / `tgthr update`: downloads the newest verified TGTHR IDE
//   release for this OS & CPU, verifies its SHA-256 checksum, installs it cleanly, and opens it.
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
const NO_LAUNCH = Boolean(process.env.CI || process.env.TGTHR_NO_LAUNCH || args.includes('--no-launch'));

if (args.includes('--version') || args.includes('-v')) {
  console.log(require('./package.json').version);
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  console.log([
    'TGTHR IDE — https://tgthrapp.com',
    '',
    'Usage:',
    '  npx -y tgthr@latest    Download, verify, install, and launch TGTHR IDE',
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
      '/Applications/TGTHR.app',
      path.join(os.homedir(), 'Applications', 'TGTHR.app'),
    ];
    for (const appBundle of candidates) {
      if (fs.existsSync(path.join(appBundle, 'Contents', 'MacOS', 'TGTHR'))) return appBundle;
    }
  } else if (process.platform === 'linux') {
    const p = path.join(os.homedir(), '.local', 'bin', 'TGTHR.AppImage');
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function launchInstalledApp(appPath, folderArg) {
  const extra = folderArg ? [path.resolve(folderArg)] : [];
  if (process.platform === 'darwin') {
    const openArgs = extra.length ? ['-a', appPath, '--args', ...extra] : ['-a', appPath];
    const child = spawn('/usr/bin/open', openArgs, { detached: true, stdio: 'ignore' });
    child.unref();
    return;
  }
  const child = spawn(appPath, extra, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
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

function resolveViaRedirect(suffix) {
  return new Promise((resolve, reject) => {
    https
      .get(
        `https://github.com/${REPO}/releases/latest`,
        { headers: { 'User-Agent': 'tgthr-cli' } },
        (res) => {
          res.resume();
          const loc = String(res.headers.location || '');
          const m = /\/releases\/tag\/(v?([0-9]+\.[0-9]+\.[0-9]+[^/?#]*))/.exec(loc);
          if (!m) return reject(new Error('Could not resolve latest release tag'));
          const tag = m[1];
          const ver = m[2];
          let assetName = '';
          if (suffix === '-win-arm64.exe' || suffix === '-win-x64.exe') {
            assetName = `TGTHR-Setup-${ver}${suffix}`;
          } else {
            assetName = `TGTHR-${ver}${suffix}`;
          }
          resolve({
            tag_name: tag,
            assets: [
              {
                name: assetName,
                size: 0,
                browser_download_url: `https://github.com/${REPO}/releases/download/${tag}/${assetName}`,
              },
            ],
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

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function quitRunningMacApp() {
  try {
    const running = spawnSync('/usr/bin/pgrep', ['-x', 'TGTHR'], { stdio: 'ignore' });
    if (running.status !== 0) return;
    console.log('Closing running TGTHR instance...');
    spawnSync('/usr/bin/osascript', ['-e', 'tell application id "local.spark.ide" to quit'], { stdio: 'ignore', timeout: 4000 });
    for (let i = 0; i < 10; i++) {
      if (spawnSync('/usr/bin/pgrep', ['-x', 'TGTHR'], { stdio: 'ignore' }).status !== 0) return;
      sleepSync(250);
    }
    spawnSync('/usr/bin/pkill', ['-x', 'TGTHR'], { stdio: 'ignore' });
    sleepSync(300);
  } catch {}
}

function tryInstallMacBundle(srcApp, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const destApp = path.join(destDir, 'TGTHR.app');

  if (fs.existsSync(destApp)) {
    try {
      fs.rmSync(destApp, { recursive: true, force: true });
    } catch {}
    // On macOS Ventura/Sonoma/Sequoia+, App Management TCC can block Terminal from unlinking an
    // existing .app inside /Applications (EPERM). Delegate moving the old bundle to Finder first.
    if (fs.existsSync(destApp)) {
      try {
        execFileSync('/usr/bin/osascript', [
          '-e',
          `tell application "Finder" to delete POSIX file ${JSON.stringify(destApp)}`,
        ], { stdio: 'ignore', timeout: 8000 });
      } catch {}
    }
    if (fs.existsSync(destApp)) {
      throw new Error(`macOS blocked replacing ${destApp}`);
    }
  }

  // Use /usr/bin/ditto (Apple's native bundle copier) so Electron Framework symlinks & signatures stay intact.
  execFileSync('/usr/bin/ditto', [srcApp, destApp], { stdio: 'ignore' });
  try { execFileSync('/usr/bin/xattr', ['-cr', destApp], { stdio: 'ignore' }); } catch {}
  try { execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', destApp], { stdio: 'ignore' }); } catch {}
  return destApp;
}

function installMacDmg(dmgPath, targetFolderArg) {
  quitRunningMacApp();
  const attach = execFileSync('/usr/bin/hdiutil', ['attach', dmgPath, '-nobrowse', '-readonly'], { encoding: 'utf8' });
  let mounted = '';
  for (const line of attach.split(/\r?\n/)) {
    const m = /(\/Volumes\/.+)$/.exec(line.trim());
    if (m) {
      mounted = m[1].trim();
      if (fs.existsSync(path.join(mounted, 'TGTHR.app'))) break;
    }
  }
  const srcApp = mounted ? path.join(mounted, 'TGTHR.app') : '';
  if (!srcApp || !fs.existsSync(srcApp)) {
    if (mounted) {
      try { execFileSync('/usr/bin/hdiutil', ['detach', mounted, '-quiet'], { stdio: 'ignore' }); } catch {}
    }
    fail('Could not open the downloaded disk image.');
  }

  try {
    let installedApp = '';
    try {
      installedApp = tryInstallMacBundle(srcApp, '/Applications');
    } catch {
      const userApps = path.join(os.homedir(), 'Applications');
      installedApp = tryInstallMacBundle(srcApp, userApps);
      if (fs.existsSync('/Applications/TGTHR.app')) {
        console.log('Note: macOS App Management protected /Applications/TGTHR.app, so the newest TGTHR was installed in ~/Applications/TGTHR.app.');
      }
    }
    console.log(`Done. TGTHR is installed at ${installedApp}.`);
    if (!NO_LAUNCH) {
      try { launchInstalledApp(installedApp, targetFolderArg); } catch {}
    }
  } finally {
    try {
      execFileSync('/usr/bin/hdiutil', ['detach', mounted, '-quiet'], { stdio: 'ignore' });
    } catch {
      try { execFileSync('/usr/bin/hdiutil', ['detach', mounted, '-force', '-quiet'], { stdio: 'ignore' }); } catch {}
    }
  }
}

async function runInstaller(targetFolderArg) {
  const suffix = detectTargetSuffix();
  console.log('Looking for the newest TGTHR release...');
  let release;
  try {
    release = await getJson(`https://api.github.com/repos/${REPO}/releases/latest`);
  } catch (e) {
    try {
      release = await resolveViaRedirect(suffix);
    } catch {
      fail(`Could not reach the release server (${e.message}).`);
    }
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
      installMacDmg(filePath, targetFolderArg);
    } else {
      const binDir = path.join(os.homedir(), '.local', 'bin');
      fs.mkdirSync(binDir, { recursive: true });
      const targetBin = path.join(binDir, 'TGTHR.AppImage');
      fs.copyFileSync(filePath, targetBin);
      fs.chmodSync(targetBin, 0o755);
      console.log(`Done. Installed to ${targetBin}`);
      if (!NO_LAUNCH) {
        try { launchInstalledApp(targetBin, targetFolderArg); } catch {}
      }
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
    const appPath = findInstalledApp();
    if (appPath) {
      launchInstalledApp(appPath, targetPathArg);
      process.exit(0);
    }
  }

  runInstaller(targetPathArg || '').catch((err) => fail(err.message || String(err)));
}
