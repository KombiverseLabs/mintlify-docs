#!/usr/bin/env node
// Locked Mintlify CLI wrapper: pinned offline client preparation plus mint's own validate/dev commands.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const command = process.argv[2];
if (!['prepare', 'validate', 'openapi', 'dev'].includes(command)) throw new Error('usage: mint-local.mjs prepare|validate|openapi <file>|dev [--port N]');
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
process.chdir(repo);
if (process.env.IS_MULTI_TENANT === 'true') throw new Error('mint-validation-skip-forbidden');

const pin = JSON.parse(await readFile(new URL('./mint-client-pin.json', import.meta.url)));
const lock = JSON.parse(await readFile(join(repo, 'package-lock.json')));
if (pin.schema_version !== 1 || pin.cli_version !== lock.packages['node_modules/mint']?.version || pin.client_channel !== 'v2' || !/^0\.0\.[0-9]+$/.test(pin.client_version)) {
  throw new Error('mint-pin-invalid');
}
for (const name of ['mint', '@mintlify/cli']) {
  const installed = JSON.parse(await readFile(join(repo, 'node_modules', name, 'package.json')));
  if (installed.version !== lock.packages[`node_modules/${name}`]?.version) {
    throw new Error(`mint-locked-package-mismatch: ${name}`);
  }
}

const root = join(homedir(), '.mintlify');
const archive = join(root, `mint-${pin.client_channel}-${pin.client_version}.tar.gz`);
const sharedMintDir = join(root, 'previews', 'shared-beta', 'mint');
const sharedVersionPath = join(sharedMintDir, 'mint-version.txt');
const committedMapPath = join(repo, 'scripts', 'mint-version-map.json');
const mintEntry = join(repo, 'node_modules', 'mint', 'index.js');

const verifyFile = async (path, expected, code) => {
  if (!expected || !/^[a-f0-9]{64}$/.test(expected.sha256) || !Number.isSafeInteger(expected.bytes) || expected.bytes < 1 || expected.bytes > 192 * 1024 * 1024) {
    throw new Error('mint-pin-invalid');
  }
  let info;
  try { info = await stat(path); } catch { throw new Error(`${code}-missing: run mise run mint:prepare before offline work`); }
  if (!info.isFile() || info.size !== expected.bytes) throw new Error(`${code}-mismatch`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest('hex') !== expected.sha256) throw new Error(`${code}-mismatch`);
};

const verifyCommittedMap = async () => {
  const expected = pin.version_map;
  if (!expected || !/^[a-f0-9]{64}$/.test(expected.sha256) || !Number.isSafeInteger(expected.bytes) || expected.bytes < 1 || expected.bytes > 16 * 1024 * 1024) {
    throw new Error('mint-pin-invalid');
  }
  const normalized = (await readFile(committedMapPath, 'utf8')).replace(/\r\n/g, '\n');
  const bytes = Buffer.from(normalized, 'utf8');
  if (bytes.length !== expected.bytes || createHash('sha256').update(bytes).digest('hex') !== expected.sha256) {
    throw new Error('mint-version-map-mismatch');
  }
  const range = JSON.parse(normalized)[pin.cli_version];
  const n = (value) => /^0\.0\.[0-9]+$/.test(value) ? Number(value.split('.')[2]) : NaN;
  // Mint uses an empty maximum for the latest client. In that case the
  // archive pin fixes the release that was current when the map was captured.
  if (!range || (range.max !== '' && pin.client_version !== range.max)) throw new Error('mint-version-mismatch');
  if (range.min !== '' && !(n(pin.client_version) >= n(range.min))) {
    throw new Error('mint-version-out-of-range');
  }
};

const parsePax = (text) => {
  const fields = {};
  let i = 0;
  while (i < text.length) {
    const sp = text.indexOf(' ', i);
    if (sp < 0) break;
    const len = Number(text.slice(i, sp));
    if (!Number.isSafeInteger(len) || len <= 0 || i + len > text.length) throw new Error('mint-archive-invalid');
    const record = text.slice(sp + 1, i + len - 1);
    const eq = record.indexOf('=');
    if (eq > 0) fields[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return fields;
};

const extractVerifiedTarGz = async (tarGzPath, destParent) => {
  const tarBuf = gunzipSync(await readFile(tarGzPath));
  await rm(join(destParent, 'mint'), { recursive: true, force: true });
  await mkdir(destParent, { recursive: true });
  const seen = new Set();
  let off = 0, count = 0, total = 0;
  let nextLongName = null;
  let nextPax = null;
  while (off + 512 <= tarBuf.length) {
    const hdr = tarBuf.subarray(off, off + 512);
    if (hdr.every((b) => b === 0)) break;
    const rawName = hdr.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = hdr.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const modeStr = hdr.subarray(100, 108).toString('utf8').replace(/\0.*$/, '').trim();
    const sizeStr = hdr.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const type = String.fromCharCode(hdr[156]);
    const rawSize = sizeStr ? parseInt(sizeStr, 8) : 0;
    if (!Number.isSafeInteger(rawSize) || rawSize < 0) throw new Error('mint-archive-invalid');
    const dataStart = off + 512;
    const dataEnd = dataStart + rawSize;
    if (dataEnd > tarBuf.length) throw new Error('mint-archive-invalid');
    off = dataStart + Math.ceil(rawSize / 512) * 512;

    if (type === 'L') {
      nextLongName = tarBuf.subarray(dataStart, dataEnd).toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (type === 'x') {
      nextPax = parsePax(tarBuf.subarray(dataStart, dataEnd).toString('utf8'));
      continue;
    }
    if (type === 'g') continue;

    const entryPath = nextPax?.path ?? nextLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
    const entrySize = nextPax?.size !== undefined ? Number(nextPax.size) : rawSize;
    nextLongName = null;
    nextPax = null;
    if (!Number.isSafeInteger(entrySize) || entrySize < 0 || dataStart + entrySize > tarBuf.length) {
      throw new Error('mint-archive-invalid');
    }

    const clean = entryPath.replace(/\/$/, '');
    const parts = clean.split('/');
    total += entrySize;
    if (parts[0] !== 'mint' || parts.some((part) => !part || part === '.' || part === '..') || entryPath.includes('\\') ||
        !['0', '\0', '5'].includes(type) || seen.has(clean) || ++count > 20_000 || total > 512 * 1024 * 1024) {
      throw new Error('mint-archive-invalid');
    }
    seen.add(clean);
    const outPath = join(destParent, ...parts);
    if (type === '5') {
      await mkdir(outPath, { recursive: true });
    } else {
      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, tarBuf.subarray(dataStart, dataStart + entrySize));
      if (process.platform !== 'win32' && modeStr) {
        const mode = parseInt(modeStr, 8) & 0o777;
        if (mode) await chmod(outPath, mode);
      }
    }
  }
};

const runMint = (args) => new Promise((resolveExit, reject) => {
  // The CLI's auto-update switch does not cover its preview client. With an
  // open upper bound, dev would replace the verified archive on the next
  // upstream release. Keep its HTTP(S) requests local, even on a connected
  // host. Port zero cannot host a proxy. Only prepare fetches the archive.
  const offline = 'http://127.0.0.1:0';
  const local = 'localhost,127.0.0.1,::1,[::1]';
  const child = spawn(process.execPath, [mintEntry, ...args], {
    cwd: repo,
    stdio: 'inherit',
    env: {
      ...process.env,
      CI: 'true',
      DO_NOT_TRACK: '1',
      MINTLIFY_TELEMETRY_DISABLED: '1',
      MINTLIFY_DISABLE_AUTOUPDATE: '1',
      ...(command === 'dev' && {
        // Mint starts another Node process, so the setting must be inherited.
        NODE_USE_ENV_PROXY: '1',
        HTTP_PROXY: offline, http_proxy: offline,
        HTTPS_PROXY: offline, https_proxy: offline,
        NO_PROXY: local, no_proxy: local,
      }),
    },
  });
  const forward = (signal) => { if (!child.killed) child.kill(signal); };
  process.on('SIGINT', forward);
  process.on('SIGTERM', forward);
  child.on('error', reject);
  child.on('exit', (code, signal) => {
    process.off('SIGINT', forward);
    process.off('SIGTERM', forward);
    if (signal) process.kill(process.pid, signal);
    resolveExit(code ?? 1);
  });
});

await verifyCommittedMap();

if (command === 'prepare') {
  // Explicit networked provisioning only. validate/dev never fetch release inputs.
  await mkdir(root, { recursive: true });
  try {
    await verifyFile(archive, pin.client, 'mint-release');
  } catch (error) {
    if (!error.message.startsWith('mint-release-missing:')) throw error;
    const url = `https://releases.mintlify.com/${pin.client_channel}/mint-${pin.client_version}.tar.gz`;
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`mint-release-fetch-failed: ${response.status}`);
    if (Number(response.headers.get('content-length')) > pin.client.bytes) throw new Error('mint-release-size-mismatch');
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > pin.client.bytes) throw new Error('mint-release-size-mismatch');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length !== pin.client.bytes || createHash('sha256').update(bytes).digest('hex') !== pin.client.sha256) {
      throw new Error('mint-release-content-mismatch');
    }
    await writeFile(archive, bytes, { flag: 'wx' });
  }
  await verifyFile(archive, pin.client, 'mint-client');
  await extractVerifiedTarGz(archive, join(root, 'previews', 'shared-beta'));
  await writeFile(sharedVersionPath, pin.client_version);
  console.log(`mint_client_prepared: ${pin.client_version} sha256:${pin.client.sha256}`);
  process.exit(0);
}

if (command === 'validate') {
  // Mint 4.3.x `mint validate` runs content, nav, config, OpenAPI checks and the strict MDX build offline.
  const code = await runMint(['validate', ...process.argv.slice(3)]);
  if (code === 0) console.log(`mint_validate: PASS (mint ${pin.cli_version}; strict build)`);
  process.exit(code);
}

if (command === 'openapi') {
  // The OpenAPI half of `mint validate` for one file; the full command only takes the whole site.
  if (process.argv.length !== 4) throw new Error('usage: mint-local.mjs openapi <file inside the repository>');
  process.exit(await runMint(['openapi-check', process.argv[3]]));
}

// command === 'dev'
await verifyFile(archive, pin.client, 'mint-client');
let preparedVersion = '';
try { preparedVersion = (await readFile(sharedVersionPath, 'utf8')).trim(); } catch {}
if (preparedVersion !== pin.client_version) {
  throw new Error('mint-restored-version-mismatch: run mise run mint:prepare before offline work');
}
const extraArgs = process.argv.slice(3);
const portIdx = extraArgs.indexOf('--port');
const portEq = extraArgs.find((arg) => arg.startsWith('--port='));
const port = portIdx >= 0 ? Number(extraArgs[portIdx + 1]) : portEq ? Number(portEq.slice('--port='.length)) : 3000;
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('mint-port-invalid');

const portMintDir = join(root, 'previews', `${port}-beta`, 'mint');
const portVersionPath = join(portMintDir, 'mint-version.txt');
let portVersion = '';
try { portVersion = (await readFile(portVersionPath, 'utf8')).trim(); } catch {}
if (portVersion !== pin.client_version) {
  await rm(portMintDir, { recursive: true, force: true });
  await mkdir(dirname(portMintDir), { recursive: true });
  await cp(sharedMintDir, portMintDir, { recursive: true });
}

const devArgs = ['dev', '--no-open'];
if (portIdx < 0 && !portEq) devArgs.push('--port', String(port));
devArgs.push(...extraArgs);
process.exit(await runMint(devArgs));
