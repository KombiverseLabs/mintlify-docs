#!/usr/bin/env node
// The locked validate-build.js content path, without its network-only updater.
import { createHash } from 'node:crypto';
import { constants as fsConstants, createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const command = process.argv[2];
if (!['prepare', 'validate', 'dev'].includes(command)) throw new Error('usage: mint-local.mjs prepare|validate|dev [--port N]');
const repo = resolve(fileURLToPath(new URL('..', import.meta.url)));
process.chdir(repo);
if (process.env.IS_MULTI_TENANT === 'true') throw new Error('mint-validation-skip-forbidden');
const pin = JSON.parse(await readFile(new URL('./mint-client-pin.json', import.meta.url)));
const lock = JSON.parse(await readFile(join(repo, 'package-lock.json')));
if (pin.schema_version !== 1 || pin.cli_version !== '4.2.684' || !/^0\.0\.[0-9]+$/.test(pin.client_version)) throw new Error('mint-pin-invalid');
for (const name of ['mint', '@mintlify/cli', '@mintlify/previewing', '@mintlify/prebuild']) {
  const installed = JSON.parse(await readFile(join(repo, 'node_modules', name, 'package.json')));
  if (installed.version !== lock.packages[`node_modules/${name}`]?.version || (name === 'mint' && installed.version !== pin.cli_version)) throw new Error(`mint-locked-package-mismatch: ${name}`);
}
const root = join(homedir(), '.mintlify');
const archive = join(root, 'mint.tar.gz');
const mapPath = join(root, 'mint-version-map.json');
const committedMapPath = join(repo, 'scripts/mint-version-map.json');
const versionPath = join(root, 'mint/mint-version.txt');
const verify = async (path, expected, code) => {
  if (!expected || !/^[a-f0-9]{64}$/.test(expected.sha256) || !Number.isSafeInteger(expected.bytes) || expected.bytes < 1 || expected.bytes > 192 * 1024 * 1024) throw new Error('mint-pin-invalid');
  let info;
  try { info = await stat(path); } catch { throw new Error(`${code}-missing: run mise run mint:prepare before offline work`); }
  if (!info.isFile() || info.size !== expected.bytes) throw new Error(`${code}-mismatch`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest('hex') !== expected.sha256) throw new Error(`${code}-mismatch`);
};
const verifyMap = async () => {
  await verify(mapPath, pin.version_map, 'mint-version-map');
  const range = JSON.parse(await readFile(mapPath))[pin.cli_version];
  const n = (value) => /^0\.0\.[0-9]+$/.test(value) ? Number(value.split('.')[2]) : NaN;
  if (!range || !(n(pin.client_version) >= n(range.min) && n(pin.client_version) <= n(range.max))) throw new Error('mint-version-out-of-range');
  if (pin.client_version !== range.max) throw new Error('mint-version-mismatch');
};
if (command === 'prepare') {
  // Explicit networked provisioning only. validate/dev never enter this path.
  await mkdir(root, { recursive: true });
  await verify(committedMapPath, pin.version_map, 'mint-version-map');
  try { await verify(mapPath, pin.version_map, 'mint-release'); }
  catch (error) {
    if (!error.message.startsWith('mint-release-missing:')) throw error;
    await copyFile(committedMapPath, mapPath, fsConstants.COPYFILE_EXCL);
  }
  for (const [path, name, bound] of [[archive, `mint-${pin.client_version}.tar.gz`, pin.client]]) {
    try { await verify(path, bound, 'mint-release'); }
    catch (error) {
      if (!error.message.startsWith('mint-release-missing:')) throw error;
      const response = await fetch(`https://releases.mintlify.com/${name}`, { redirect: 'error', signal: AbortSignal.timeout(120_000) });
      if (!response.ok) throw new Error(`mint-release-fetch-failed: ${response.status}`);
      if (Number(response.headers.get('content-length')) > bound.bytes) throw new Error('mint-release-size-mismatch');
      let size = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > bound.bytes) throw new Error('mint-release-size-mismatch');
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      if (bytes.length !== bound.bytes || createHash('sha256').update(bytes).digest('hex') !== bound.sha256) throw new Error('mint-release-content-mismatch');
      await writeFile(path, bytes, { flag: 'wx' });
    }
  }
  await verifyMap();
  await verify(archive, pin.client, 'mint-client');
  const tar = await import('tar');
  await rm(join(root, 'mint'), { recursive: true, force: true });
  let total = 0, count = 0;
  const seen = new Set();
  await tar.x({ file: archive, cwd: root, strict: true, filter: (path, entry) => {
    const clean = path.replace(/\/$/, '');
    const parts = clean.split('/');
    total += entry.size;
    if (parts[0] !== 'mint' || parts.some((part) => !part || part === '.' || part === '..') || path.includes('\\') ||
        !['File', 'Directory'].includes(entry.type) || seen.has(clean) || ++count > 20_000 || total > 512 * 1024 * 1024) throw new Error('mint-archive-invalid');
    seen.add(clean);
    return true;
  } });
  await writeFile(versionPath, pin.client_version);
  console.log(`mint_client_prepared: ${pin.client_version} sha256:${pin.client.sha256}`);
  process.exit(0);
}
await verifyMap();
await verify(archive, pin.client, 'mint-client');
if ((await readFile(versionPath, 'utf8')) !== pin.client_version) throw new Error('mint-restored-version-mismatch');
const constants = await import(new URL('./constants.js', import.meta.resolve('@mintlify/previewing')));
const { CLIENT_PATH, NEXT_PUBLIC_PATH, NEXT_PROPS_PATH } = constants;
const { prebuild } = await import('@mintlify/prebuild');
const empty = async (path) => { await rm(path, { recursive: true, force: true }); await mkdir(path, { recursive: true }); };
// Match locked CLI validate's OpenAPI preflight before switching directories.
const { getOpenApiFilenamesFromDocsConfig, checkOpenApiFile } = await import(new URL('./openApiCheck.js', import.meta.resolve('@mintlify/cli')));
const config = JSON.parse(await readFile(join(repo, 'docs.json')));
for (const file of getOpenApiFilenamesFromDocsConfig(config)) {
  if (!await checkOpenApiFile(file, false)) throw new Error('mint-openapi-validation-failed');
}
await empty(NEXT_PUBLIC_PATH);
await empty(NEXT_PROPS_PATH);
process.chdir(CLIENT_PATH);
if (command === 'validate') {
  // Exactly validate-build.js: prebuild(CMD_EXEC_PATH, defaults + strict:true).
  await prebuild(repo, { localSchema: false, groups: undefined, disableOpenApi: false, strict: true });
  console.log(`mint_validate: PASS (locked strict prebuild; client ${pin.client_version})`);
} else {
  // Exactly dev's content options + run(); only updater/online probe omitted.
  const result = await prebuild(repo, { localSchema: false, groups: undefined, disableOpenApi: false, allowSourceRefs: true, lazyPages: true });
  const { run } = await import(new URL('./local-preview/run.js', import.meta.resolve('@mintlify/previewing')));
  const portArg = process.argv.indexOf('--port');
  const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 3000;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('mint-port-invalid');
  await run({ port, open: false, packageName: 'mint', needsUpdate: false, fileImportsMap: result?.fileImportsMap });
}
