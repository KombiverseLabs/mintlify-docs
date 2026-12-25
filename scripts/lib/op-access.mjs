// 1Password access for every kombify host (SECRETS-ACCESS-STANDARD.md §2).
//
// A host reaches 1Password as a service account whose token never depends on
// another secret manager. Routes, in order:
//   env     OP_SERVICE_ACCOUNT_TOKEN already set (CI secret, a parent command)
//   device  the OS credential store: Windows Credential Manager, Linux Secret
//           Service, a 0600 file where neither answers and on macOS
// A Claude cloud session has neither unless its environment sets the first.
// Nothing here prints a token; it reaches the store through stdin and `op`
// through the child environment, never an argument.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { Agent, get } from 'node:http';
import { homedir, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';

export const OP_RESOURCE = 'kombify-op-service-account';
// One vault holds everything kombify keeps in 1Password. The service account tokens themselves sit
// in the owner's private vault, which no service account can be granted.
export const OP_VAULT = 'kombify';
export const OP_TOKEN_VAULT = 'Personal';
// Fleet hosts read the vault; staff devices also write it.
export const OP_ACCOUNTS = Object.freeze({ fleet: 'kombify-fleet', staff: 'kombify-staff' });
const FILE = join(homedir(), '.kombify', 'op-service-account.json');
const quiet = { encoding: 'utf8', windowsHide: true, timeout: 20_000 };
const POWERSHELL = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const VAULT = "$ErrorActionPreference='Stop'; [void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime]; $vault = New-Object Windows.Security.Credentials.PasswordVault;";
const powershell = (run, script, input) => run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `${VAULT} ${script}`], { ...quiet, input });
// One entry per resource in this user's Credential Manager; the value travels through stdin and stdout, never an argument.
const credentialRead = (run, resource) => {
  const result = powershell(run, `$c = $vault.FindAllByResource('${resource}') | Select-Object -First 1; $c.RetrievePassword(); [Console]::Out.Write($c.Password)`);
  return result.status === 0 ? result.stdout : null;
};
const credentialClear = (resource) => `foreach ($c in @($vault.RetrieveAll() | Where-Object { $_.Resource -eq '${resource}' })) { $vault.Remove($c) }`;
function credentialWrite(run, resource, name, value) {
  const result = powershell(run, `$secret = [Console]::In.ReadToEnd(); ${credentialClear(resource)}; $vault.Add((New-Object Windows.Security.Credentials.PasswordCredential('${resource}', '${name.replace(/[^A-Za-z0-9._-]/g, '')}', $secret)))`, value);
  if (result.status !== 0) throw new Error(`Windows Credential Manager refused the 1Password token (${String(result.stderr).trim().split('\n')[0]})`);
}
const isToken = (value) => typeof value === 'string' && value.startsWith('ops_');
// A fresh 0600 file every time: `mode` applies only on creation, so an existing file or symlink is removed first.
function writePrivate(file, text) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  rmSync(file, { force: true });
  writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
}

function parseStored(text, store) {
  try {
    const value = JSON.parse(text);
    if (isToken(value?.token) && value?.name) return { token: value.token, name: value.name, store };
  } catch { /* unreadable entry */ }
  return { store, missing: true };
}

export function readStoredToken({ platform = process.platform, run = spawnSync } = {}) {
  if (platform === 'win32') {
    const text = credentialRead(run, OP_RESOURCE);
    return text === null ? { store: 'windows-credential-manager', missing: true } : parseStored(text, 'windows-credential-manager');
  }
  if (platform !== 'darwin') {
    const result = run('secret-tool', ['lookup', 'service', OP_RESOURCE], quiet);
    if (result.status === 0 && result.stdout.trim()) return parseStored(result.stdout.trim(), 'secret-service');
  }
  return existsSync(FILE) ? parseStored(readFileSync(FILE, 'utf8'), 'file') : { store: 'file', missing: true };
}

export function writeStoredToken({ name, token }, { platform = process.platform, run = spawnSync } = {}) {
  if (!isToken(token) || !name) throw new Error('a 1Password service account token (ops_...) and its account name are required');
  const secret = JSON.stringify({ name, token });
  if (platform === 'win32') {
    credentialWrite(run, OP_RESOURCE, name, secret);
    return 'windows-credential-manager';
  }
  const result = platform === 'darwin' ? { status: 1 } : run('secret-tool', ['store', '--label=kombify 1Password service account', 'service', OP_RESOURCE], { ...quiet, input: secret });
  if (!result.error && result.status === 0) {
    rmSync(FILE, { force: true });
    return 'secret-service';
  }
  writePrivate(FILE, secret);
  return 'file';
}

// { token, source, name } or { token: '', reason, noRoute }. `noRoute`: this cloud session has nothing to read
// 1Password with; a token that is there but unusable is not that.
export async function resolveOpToken({ env = process.env, platform = process.platform, run = spawnSync } = {}) {
  if (isToken(env.OP_SERVICE_ACCOUNT_TOKEN)) return { token: env.OP_SERVICE_ACCOUNT_TOKEN, source: 'env', name: env.OP_SERVICE_ACCOUNT_NAME ?? '' };
  const stored = readStoredToken({ platform, run });
  if (!stored.missing) return { token: stored.token, source: stored.store, name: stored.name };
  if (env.CLAUDE_CODE_REMOTE !== 'true') {
    return { token: '', reason: `no 1Password service account token in ${stored.store}; a staff device stores it with: node scripts/op.mjs enroll` };
  }
  if (env.OP_SERVICE_ACCOUNT_TOKEN) return { token: '', reason: 'OP_SERVICE_ACCOUNT_TOKEN of this cloud session is not a service account token (ops_...)', noRoute: false };
  return { token: '', reason: 'a cloud session holds no 1Password token (SECRETS-ACCESS-STANDARD.md §8); run this step on a kombify device or through its Actions workflow', noRoute: stored.store === 'file' && !existsSync(FILE) };
}

// The child environment for `op`: the service account token and no desktop-app or Connect route beside it.
export function opEnv(token, env = process.env) {
  const child = { ...env, OP_SERVICE_ACCOUNT_TOKEN: token };
  delete child.OP_CONNECT_HOST;
  delete child.OP_CONNECT_TOKEN;
  return child;
}

// Rate-limit circuit breaker. The account allows 1,000 requests a day; a rate-limited answer means every further
// request this process makes is wasted and counts against the next window. The first failed `op` result whose
// output says so opens the breaker for the whole process: every later `op()` call returns a synthetic failure
// without spawning (fail closed), and `assertNotRateLimited` turns either into one OpRateLimitError. No retry
// anywhere. The diagnostic names the first two arguments only (no item names beyond them, never a value).
//
// Per-run item-get ceiling, kept by the same breaker: one process spends at most OP_ITEM_GET_CEILING `op item get`
// requests (the per-item value read, the request a burst is made of). The (ceiling+1)th throws
// OpRequestCeilingError from `op()` before it spawns; the rate-limit breaker stays closed (no rate limit was
// seen), lists and other commands still run, and every later item get throws the same error. Only an attended
// operator flag raises it for one process (`op.mjs status --fields --max-reads N`);
// SECRETS-ACCESS-STANDARD.md §2.
//
// A lane that must classify a whole vault carries its own budget instead: `openItemGetBudget(n)` takes the ceiling
// of one scan, derived from the item count that scan listed, and `admit` spends from it until the lane closes it.
// The shared ceiling above and every other lane's behaviour stay what they were — a process that opens no budget
// spends the shared ceiling exactly as before, and a lane scan leaves the shared counter untouched, so the ceiling
// this process still holds afterwards is the same one (scripts/pg-connect-privileges.md).
export const OP_ITEM_GET_CEILING = 25;
const RATE_LIMITED = /too many requests|(?:\(|http\s+|status\s+)429\b|rate.?limit(?:ed)?\b.*(?:exceed|reach|hit)|(?:exceed|reach)\w*.*\blimit\b|quota\s+exceeded/i;
const commandOf = (args) => (args ?? []).slice(0, 2).map((arg) => (/^[A-Za-z][A-Za-z-]{0,39}$/.test(String(arg)) ? String(arg) : '?')).join('-') || '?';
// `item get` after any leading global options (`op --account x --vault y item get ...`); `--flag=value` is one token.
const VALUE_FLAGS = new Set(['--account', '--config', '--encoding', '--format', '--session', '--vault']);
const isItemGet = (args) => {
  const list = (args ?? []).map(String);
  let index = 0;
  while (index < list.length && list[index].startsWith('-')) index += VALUE_FLAGS.has(list[index]) ? 2 : 1;
  return list[index] === 'item' && list[index + 1] === 'get';
};
export class OpRateLimitError extends Error {
  constructor(command) {
    // A device-share/account-reserve stop can clear at the next ask (after its kept hour), not at a daily reset.
    const tail = command === 'device-share' || command === 'account-reserve' ? 'until_next_check' : 'resets_daily';
    super(`OP_RATE_LIMITED command=${command} action=stopped no_retry=true ${tail}`);
    this.name = 'OpRateLimitError';
    this.command = command;
  }
}
export class OpRequestCeilingError extends Error {
  constructor(ceiling) {
    super(`OP_REQUEST_CEILING command=item-get ceiling=${ceiling} action=stopped no_retry=true per_run hint=narrow_with_--item_or_raise_attended_with_--max-reads_N`);
    this.name = 'OpRequestCeilingError';
    this.code = 'OP_REQUEST_CEILING';
    this.ceiling = ceiling;
  }
}
// Either stop of the shared wrapper: a caller that collects per-item failures rethrows these instead.
export const isOpStop = (error) => error instanceof OpRateLimitError || error instanceof OpRequestCeilingError;
// A successful command is never rate-limited, whatever its output carries (a field could hold "429").
export const isRateLimited = (result) => Boolean(result?.rateLimited)
  || (Boolean(result) && result.status !== 0 && (RATE_LIMITED.test(String(result.stderr ?? '')) || RATE_LIMITED.test(String(result.stdout ?? ''))));
// Why a read failed, in the terms a lane can act on: the daily rate limit (a quota that resets, never a retry), an
// auth failure (the token or its scope), a document the caller could not read, or anything else. Only the class
// leaves the process — the CLI's own stderr is what an outer catch used to swallow or leak, and neither is right,
// so a caller names the reason without ever printing the tool's text. Accepts either what `op()` threw or the
// spawnSync-shaped answer itself, because a call that returns a non-zero status never reaches a catch.
const AUTH_FAILED = /\b(?:401|403)\b|unauthori[sz]ed|forbidden|not\s+(?:currently\s+)?signed\s+in\b|not authenticated|authentication (?:failed|required|refused)|invalid (?:token|credential)s?\b|session (?:has )?expired|permission denied|OP_SERVICE_ACCOUNT_TOKEN/i;
export function opFailureClass(failure) {
  if (failure instanceof OpRateLimitError) return 'rate-limit';
  if (failure instanceof OpRequestCeilingError) return 'ceiling';
  // A document the CLI answered but the caller could not parse: the transfer worked, the read did not.
  if (failure instanceof SyntaxError) return 'shape';
  if (failure?.rateLimited === true) return 'rate-limit';
  const message = String(failure?.message ?? `${failure?.stderr ?? ''}\n${failure?.stdout ?? ''}`);
  if (RATE_LIMITED.test(message)) return 'rate-limit';
  if (AUTH_FAILED.test(message)) return 'auth';
  if (/not JSON|not a list/i.test(message)) return 'shape';
  return 'failed';
}
export class RateLimitBreaker {
  constructor() { this.command = null; this.itemGets = 0; this.itemGetCeiling = OP_ITEM_GET_CEILING; this.itemGetBudget = null; this.attended = false; this.deviceShareExtended = false; }
  get open() { return this.command !== null; }
  trip(args) { if (!this.open) this.command = commandOf(args); }
  // Counts one item get before it spawns; throws once the budget in force is spent (fail closed, nothing spawned).
  // The two budgets never mix: a lane spends its own counter and leaves the shared one exactly where it was, so the
  // shared ceiling still carries its full allowance after a lane scan closes.
  admit(args) {
    if (!isItemGet(args)) return;
    const lane = this.itemGetBudget;
    if (lane) {
      if (lane.spent >= lane.budget) throw new OpRequestCeilingError(lane.budget);
      lane.spent += 1;
      return;
    }
    if (this.itemGets >= this.itemGetCeiling) throw new OpRequestCeilingError(this.itemGetCeiling);
    this.itemGets += 1;
  }
  // One lane's own ceiling for one scan, opened before its first item get and closed when the scan ends. A second
  // open while one is live and a budget that is not a whole number of at least one throw; the shared ceiling stays
  // untouched.
  openItemGetBudget(budget) {
    if (this.itemGetBudget) throw new Error('an item-get budget is already open for this process');
    if (!Number.isInteger(budget) || budget < 1) throw new Error('an item-get budget is a whole number of at least one');
    this.itemGetBudget = { budget, spent: 0 };
  }
  closeItemGetBudget() { const lane = this.itemGetBudget; this.itemGetBudget = null; return lane; }
  // An attended operator flag only: raises (never lowers below the default) the item-get ceiling of this process.
  raiseItemGetCeiling(ceiling) {
    if (!Number.isInteger(ceiling) || ceiling < 0) throw new Error('the item-get ceiling is a whole number');
    this.itemGetCeiling = Math.max(OP_ITEM_GET_CEILING, ceiling);
  }
  // The answer `op()` returns while the breaker is open: a failure object of the spawnSync shape, never spawned.
  synthetic() {
    return { status: 1, signal: null, stdout: '', stderr: `OP_RATE_LIMITED command=${this.command} circuit open: not spawned`, rateLimited: true, skipped: true };
  }
  // Tests only: a fresh process state.
  reset() { this.command = null; this.itemGets = 0; this.itemGetCeiling = OP_ITEM_GET_CEILING; this.itemGetBudget = null; this.attended = false; this.deviceShareExtended = false; }
}
export const opBreaker = new RateLimitBreaker();
export function assertNotRateLimited(result) {
  if (isRateLimited(result) || (result?.skipped && opBreaker.open)) throw new OpRateLimitError(opBreaker.command ?? '?');
  return result;
}

// The share of the account's 1,000 requests a day that one device may spend (a read or item get by name costs 3, an item get by id 1),
// so sessions can never use up what the custody workflows and the other devices need. Appending keeps the count right
// with many processes at once. A spent share asks the account once what is left (`command=device-share` when no usable
// number comes back, so the kept value serves and nothing is spawned; `command=account-reserve` when the number is at
// or below the reserve). The named commands of op.mjs count and are not stopped: a rotation finishes.
export const OP_DEVICE_DAILY_REQUESTS = 200;
// What 300 remaining does and does not protect. It bounds ONE extending host: that host reads on only while its own
// subtracted view stays above 300, leaving 300 for custody (a plan+apply cycle is about 25 requests expanded:
// 4 + 6-8 invocations, internal/development/op-custody.md "Request budget"; an item get by name is 3 reads and an
// edit 5 reads + 1 write, 1Password's CLI page) and for the other devices. It does NOT bound all hosts together:
// extending hosts decide from the same kept number, hosts under their share never look at it, and at 00:00Z every
// device counter restarts while the account's 24-hour window rolls on. The ask itself counts as one request:
// 1Password's CLI page says commands make one request unless noted and lists no exemption for it
// (https://www.1password.dev/service-accounts/use-with-1password-cli), registryStatus already counts it, so the kept
// answer is reduced by one for its own ask and the ask is counted in the device counter before it is sent.
export const OP_ACCOUNT_RESERVE_REQUESTS = 300;
// How long a ratelimit answer is trusted. Above the reserve: five minutes (the silent window of the Connect tailnet
// route below; at about a request a minute the view is only a few requests stale, and this host's own spend since the
// ask is subtracted from the counter anyway). Below the reserve: up to one hour, sooner when the account row's own
// `reset` (seconds) is shorter. No usable number: fifteen minutes — a timeout or a changed answer shape must not stop
// the host for an hour, and a stopped host still asks at most about 24 times a day below the reserve (96 with no
// number). An ask that never started (no token, `op` not found) writes no hold and counts nothing.
export const OP_ACCOUNT_CACHE_MS = 5 * 60_000;
export const OP_ACCOUNT_STOPPED_MS = 3_600_000;
export const OP_ACCOUNT_NONUMBER_MS = 15 * 60_000;
export const ACCOUNT_ASK_TIMEOUT_MS = 5_000; // shorter than the claim's life, so a timed-out ask is still claimed
export const ACCOUNT_CLAIM_MS = 10_000; // an ask in flight blocks others from asking; older is stale (its process died)
const ACCOUNT_WAIT_MS = 2_500; // a process that finds an ask in flight waits this long for the kept answer, then stops
const ITEM_ID = /^[a-z0-9]{26}$/;
function shareCost(args) {
  const list = (args ?? []).map(String);
  if (list[0] === 'read') return '...';
  if (isItemGet(list)) return list.some((arg) => ITEM_ID.test(arg)) ? '.' : '...';
  let index = 0;
  while (index < list.length && list[index].startsWith('-')) index += VALUE_FLAGS.has(list[index]) ? 2 : 1;
  // Weights follow 1Password's multi-request table where it exceeds one: an item list is at least 2, a create 2,
  // an edit or delete 6 (5 reads + 1 write). One counter byte per request keeps the size a request estimate.
  if (list[index] === 'item' && list[index + 1] === 'list') return '..';
  if (list[index] === 'item' && list[index + 1] === 'create') return '..';
  if (list[index] === 'item' && (list[index + 1] === 'edit' || list[index + 1] === 'delete')) return '......';
  return '.';
}
const accountFile = (env, name) => join(env.HOME || homedir(), '.kombify', name);
const systemUid = () => (typeof process.getuid === 'function' ? () => process.getuid() : null);
// Only from a path this user alone could write: a real directory/file (lstat: a symlink is neither), mode with no
// group/other bits, owned by this uid. A platform with no uid (Windows) can prove none of that, so nothing counts
// as private there and the extension stops instead (see deviceShareStop). Exported for its tests.
export function ownPrivate(path, kind, { lstat = lstatSync, uid = systemUid() } = {}) {
  let stat;
  try { stat = lstat(path); } catch { return false; }
  if (!stat?.[kind]?.() || !uid || (stat.mode & 0o077) !== 0 || stat.uid !== uid()) return false;
  return true;
}
// The kept answer { at, date, remaining, reset, counter, stopped }: `remaining` is the account row's number already
// reduced by the ask (null = no usable number came back), `reset` its reset seconds or null, `counter` the
// share-counter size just after counting that ask, `stopped` marks a below-reserve/no-number keep. Only today's
// answer, from a private file, fully validated, is ever trusted.
function keptTtlMs(kept) {
  if (!kept.stopped) return OP_ACCOUNT_CACHE_MS;
  if (kept.remaining === null) return OP_ACCOUNT_NONUMBER_MS;
  return Number.isInteger(kept.reset) && kept.reset > 0 ? Math.min(OP_ACCOUNT_STOPPED_MS, kept.reset * 1000) : OP_ACCOUNT_STOPPED_MS;
}
function keptAccount(env, now, seams = {}) {
  const file = accountFile(env, 'op-account-cache.json');
  if (!ownPrivate(accountFile(env, ''), 'isDirectory', seams) || !ownPrivate(file, 'isFile', seams)) return null;
  let kept;
  try { kept = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  if (kept?.date !== new Date(now).toISOString().slice(0, 10) || !Number.isInteger(kept?.at)) return null;
  if (typeof kept?.stopped !== 'boolean' || !Number.isInteger(kept?.counter) || kept.counter < 0) return null;
  if (kept.reset !== undefined && kept.reset !== null && !(Number.isInteger(kept.reset) && kept.reset >= 0)) return null;
  const age = now - kept.at;
  // An answer written milliseconds after this process started reads as slightly future: tolerate up to a second.
  if (age < -1000 || age >= keptTtlMs(kept)) return null;
  if (kept.remaining === null) return kept.stopped ? kept : null;
  return typeof kept.remaining === 'number' && Number.isInteger(kept.remaining) && kept.remaining >= 0 ? kept : null;
}
function storeKeptAccount(env, kept) {
  try {
    const file = accountFile(env, 'op-account-cache.json');
    const next = `${file}.${process.pid}`;
    writePrivate(next, JSON.stringify(kept));
    renameSync(next, file);
    return true;
  } catch { return false; }
}
// One `op service-account ratelimit` ask -> { remaining, reset, started }. `started` is false only when the child
// never started (spawn error such as ENOENT): no request was sent, so the caller writes no hold and uncounts the ask.
// A token row (the per-token hourly window) is never a substitute for the account row, and `remaining` must be a
// plain non-negative integer number — a list or a string is not a number. Never spawned through op(): no breaker,
// no share recursion; the token travels in the child environment only.
const NOT_STARTED = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM']);
function askAccountRemaining(token, env, run) {
  let result;
  try {
    result = run('op', ['service-account', 'ratelimit', '--format', 'json'], { encoding: 'utf8', windowsHide: true, timeout: ACCOUNT_ASK_TIMEOUT_MS, killSignal: 'SIGKILL', env: opEnv(token, env) });
  } catch (error) { return { remaining: null, reset: null, started: !NOT_STARTED.has(error?.code) }; }
  if (result?.error && NOT_STARTED.has(result.error.code)) return { remaining: null, reset: null, started: false };
  try {
    if (result?.status !== 0) return { remaining: null, reset: null, started: true };
    const row = JSON.parse(result.stdout || '').find?.((one) => one?.type === 'account');
    if (!row) return { remaining: null, reset: null, started: true };
    const derived = typeof row.limit === 'number' && typeof row.used === 'number' ? row.limit - row.used : NaN;
    const remaining = typeof row.remaining === 'number' ? row.remaining : derived;
    const reset = typeof row.reset === 'number' && Number.isInteger(row.reset) && row.reset > 0 ? row.reset : null;
    return Number.isInteger(remaining) && remaining >= 0 ? { remaining, reset, started: true } : { remaining: null, reset: null, started: true };
  } catch { return { remaining: null, reset: null, started: true }; }
}
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* no wait available: fail closed below */ } };
// null allows the read; otherwise the stop name for the breaker (`device-share` / `account-reserve`, see above).
// `getuid` is a test seam for a platform with no uid function (null there): without one the extension never applies.
export function deviceShareStop(args, { env = process.env, now = Date.now(), token = '', run = spawnSync, log = (line) => process.stderr.write(line), getuid } = {}) {
  if (env.GITHUB_ACTIONS === 'true' || env.CLAUDE_CODE_REMOTE === 'true') return null;
  const uid = getuid === undefined ? systemUid() : getuid;
  const seams = { uid };
  const date = new Date(now).toISOString().slice(0, 10);
  const file = join(env.HOME || homedir(), '.kombify', `op-used-${date}`);
  const freshSize = () => { try { return statSync(file, { throwIfNoEntry: false })?.size ?? 0; } catch { return 0; } };
  const appendCounted = (forArgs) => {
    try { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); appendFileSync(file, shareCost(forArgs), { mode: 0o600 }); return true; } catch { return false; }
  };
  if (opBreaker.attended || freshSize() < OP_DEVICE_DAILY_REQUESTS) { appendCounted(args); return null; }
  // The share is spent. The directory must be this user's own private one before anything is claimed or asked: an
  // existing directory with the wrong mode (or a symlink) is never repaired and never asked in — the kept answer
  // could not be trusted or shared there, and mkdirSync would not fix its mode anyway. On a platform with no uid
  // (Windows) no extension at all: stop as the share always did.
  if (!uid || !ownPrivate(accountFile(env, ''), 'isDirectory', seams)) return 'device-share';
  const cacheFile = accountFile(env, 'op-account-cache.json');
  try { const stat = lstatSync(cacheFile); if (!stat.isFile()) return 'device-share'; } catch { /* no kept answer yet */ }
  // Allow only on a fresh account number (kept or just asked) that stays above the reserve after this device's own
  // spend since that ask. The counter is re-read here, not carried from entry: a waiting process entered before the
  // asker's count landed and must see it. A read whose own count cannot be appended does not go on.
  const cost = shareCost(args).length;
  const decide = (kept) => {
    if (!kept || kept.remaining === null) return 'device-share';
    if (kept.stopped) return 'account-reserve'; // a stopped answer never allows a read, whatever it carries
    const size = freshSize();
    if (size < kept.counter) return 'device-share';
    const remaining = kept.remaining - (size - kept.counter);
    if (remaining - cost < OP_ACCOUNT_RESERVE_REQUESTS) return 'account-reserve';
    if (!appendCounted(args)) return 'device-share';
    if (!opBreaker.deviceShareExtended) {
      opBreaker.deviceShareExtended = true;
      try { log(`command=device-share-extended remaining=${remaining} reserve=${OP_ACCOUNT_RESERVE_REQUESTS}\n`); } catch { /* the read still goes on */ }
    }
    return null;
  };
  let kept = keptAccount(env, now, seams);
  if (kept) return decide(kept);
  // No usable kept answer: one process asks, the rest wait briefly for its answer or stop. The ask is counted in the
  // device counter before it is sent, and its outcome — a number, below the reserve, or none — is kept for every
  // process, so no state asks more than once per keep time. Every path without a number stops.
  const claim = accountFile(env, 'op-account-claim');
  const waitKept = () => {
    const until = Date.now() + ACCOUNT_WAIT_MS;
    let found = null;
    while (Date.now() < until && !(found = keptAccount(env, Date.now(), seams))) sleepSync(25); // re-read on the current clock
    return found;
  };
  const removeOwnClaim = () => { try { if (readFileSync(claim, 'utf8').startsWith(`${process.pid}\n`)) rmSync(claim, { force: true }); } catch { /* the kept answer is already shared */ } };
  for (let attempt = 0; attempt < 2 && !kept; attempt += 1) {
    if ((kept = keptAccount(env, Date.now(), seams))) return decide(kept); // an asker may have just kept its answer
    try {
      writeFileSync(claim, `${process.pid}\n`, { mode: 0o600, flag: 'wx' });
    } catch {
      let age = Infinity;
      try { age = Date.now() - statSync(claim).mtimeMs; } catch { /* nobody is asking */ }
      if (age < -ACCOUNT_CLAIM_MS) return 'device-share'; // a claim held into the future after a failed store: its hold is still running
      if (age >= ACCOUNT_CLAIM_MS) {
        // Takeover by rename: in normal timing one process wins the rename and the rest wait; only a dead asker
        // whose claim aged out under a slow second process can let a later takeover rename a fresh claim too —
        // each such ask is counted in the device counter before it is sent.
        const aside = `${claim}.take-${process.pid}`;
        try { renameSync(claim, aside); } catch { return (kept = waitKept()) ? decide(kept) : 'device-share'; }
        try { rmSync(aside, { recursive: true, force: true }); } catch { /* already gone */ }
        continue;
      }
      return (kept = waitKept()) ? decide(kept) : 'device-share'; // a future mtime (clock skew) is fresh, never stale
    }
    if (!isToken(token)) { removeOwnClaim(); return 'device-share'; } // no token: nothing was sent, count nothing, hold nothing
    const counterBefore = freshSize();
    if (!appendCounted(['service-account', 'ratelimit'])) { removeOwnClaim(); return 'device-share'; }
    const answer = askAccountRemaining(token, env, run);
    if (!answer.started) {
      try { truncateSync(file, counterBefore); } catch { /* the count stays; the stop still holds for this process */ }
      removeOwnClaim();
      return 'device-share';
    }
    const counter = freshSize();
    const stored = answer.remaining === null ? null : Math.max(0, answer.remaining - 1);
    kept = { at: now, date, remaining: stored, reset: answer.reset, counter, stopped: stored === null || stored - 3 < OP_ACCOUNT_RESERVE_REQUESTS };
    if (!storeKeptAccount(env, kept)) {
      // The ask is spent but its answer cannot be kept: leave the claim held into the future for the whole hold, so
      // no process asks again before the hold would have ended. Never read on without a kept number.
      try { const held = new Date(Date.now() + keptTtlMs(kept)); utimesSync(claim, held, held); } catch { /* the next process retries */ }
      return 'device-share';
    }
    removeOwnClaim();
    return decide(kept);
  }
  return 'device-share';
}
export function deviceShareSpent(args, options = {}) {
  return deviceShareStop(args, options) !== null;
}

// What a device read stays in its user's runtime directory (memory, 0700/0600, gone with a restart), one file per
// token and reference: loading one config read ten names every time. Fresh for 12 hours; up to 2 days old only while
// 1Password refuses for its limit. KOMBIFY_OP_FRESH=1 never takes a kept value, e.g. after a rotation. Beside a Connect
// server a kept value serves only that refusal: Connect itself is as quick and follows a change within its sync.
const KEPT_FRESH_MS = 12 * 3_600_000;
const KEPT_LIMITED_MS = 48 * 3_600_000;
export function keptRead(token, reference, { env = process.env, platform = process.platform, now = Date.now() } = {}) {
  const base = platform === 'linux' && env.GITHUB_ACTIONS !== 'true' && env.CLAUDE_CODE_REMOTE !== 'true' ? env.XDG_RUNTIME_DIR : '';
  if (!base) return { fresh: '', limited: '', keep() {} };
  const dir = join(base, 'kombify-op');
  const file = join(dir, createHash('sha256').update(`${token}\0${reference}`).digest('hex'));
  const own = (path, kind) => { const stat = lstatSync(path); return stat[kind]() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0; };
  let kept = null;
  try { if (own(dir, 'isDirectory') && own(file, 'isFile')) kept = JSON.parse(readFileSync(file, 'utf8')); } catch { /* nothing kept */ }
  const age = now - kept?.at;
  const within = (limit) => (env.KOMBIFY_OP_FRESH !== '1' && typeof kept?.value === 'string' && age >= 0 && age < limit ? kept.value : '');
  return {
    fresh: connectServer(env) ? '' : within(KEPT_FRESH_MS),
    limited: within(KEPT_LIMITED_MS),
    keep(value) {
      const next = `${file}.${process.pid}`;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (!own(dir, 'isDirectory')) return;
        writePrivate(next, JSON.stringify({ at: now, value }));
        renameSync(next, file);
      } catch { /* the next read asks again */ }
    },
  };
}

// The 1Password Connect server of the development host (scripts/op-connect): the vault `kombify`, read only, without any
// request limit. Its copy follows a change after a moment, so whoever writes or compares change dates asks the account
// itself: the named commands of op.mjs, a process that has written, and KOMBIFY_OP_FRESH=1. A device has an entry only
// after `op.mjs enroll --connect`: on Windows in the user's Credential Manager, because a file mode says nothing there
// about who may read, elsewhere a file that belongs to its user alone. It names a server on this machine or, by its
// tailnet address, on another one; that one is asked only while Tailscale is up here, so the token never leaves the tailnet.
const CONNECT_RESOURCE = 'kombify-op-connect';
const CONNECT_TIMEOUT_MS = 15_000;
const CONNECT_TAILNET_TIMEOUT_MS = 8_000;
const CONNECT_SILENT_AFTER_MS = 4_000;
const ITEM_WRITES = new Set(['create', 'delete', 'edit', 'move']);
const TAILNET = String.raw`100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}`;
const CONNECT_LOCAL = /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/;
const CONNECT_TAILNET = new RegExp(`^http://${TAILNET}:\\d+$`);
const connectFile = (env, name = 'op-connect.json') => join(env.HOME || homedir(), '.kombify', name);
// A tailnet server that could not be reached costs one read its wait; every process of this device then goes to the
// account for five minutes before one asks that server again.
const CONNECT_SILENT = 'op-connect-silent';
const CONNECT_SILENT_MS = 5 * 60_000;
const silent = (env) => Date.now() - (statSync(connectFile(env, CONNECT_SILENT), { throwIfNoEntry: false })?.mtimeMs ?? 0) < CONNECT_SILENT_MS;
let written = false;
let connectCredential;

const onTailnet = () => Object.entries(networkInterfaces()).some(([name, addresses]) => /^tailscale/i.test(name)
  && addresses.some(({ address }) => new RegExp(`^${TAILNET}$`).test(address)));
export const connectHostAllowed = (host) => CONNECT_LOCAL.test(host) || (CONNECT_TAILNET.test(host) && onTailnet());

function connectServer(env) {
  for (const one of [env, process.env]) if (one.GITHUB_ACTIONS === 'true' || one.CLAUDE_CODE_REMOTE === 'true') return null;
  try {
    let text;
    if (process.platform === 'win32') text = connectCredential ??= credentialRead(spawnSync, CONNECT_RESOURCE) ?? '';
    else {
      const file = connectFile(env);
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) return null;
      text = readFileSync(file, 'utf8');
    }
    const server = JSON.parse(text);
    if (!connectHostAllowed(server.host) || !server.token) return null;
    return CONNECT_TAILNET.test(server.host) && silent(env) ? null : server;
  } catch { return null; }
}

// Stores this device's entry, or removes it with `null`; returns where.
export function writeConnectServer(server, { env = process.env, name = 'connect' } = {}) {
  rmSync(connectFile(env, CONNECT_SILENT), { force: true });
  if (process.platform === 'win32') {
    if (server) credentialWrite(spawnSync, CONNECT_RESOURCE, name, JSON.stringify(server));
    else if (powershell(spawnSync, credentialClear(CONNECT_RESOURCE)).status !== 0) throw new Error('Windows Credential Manager did not remove the Connect entry');
    return 'windows-credential-manager';
  }
  if (server) writePrivate(connectFile(env), JSON.stringify(server));
  else rmSync(connectFile(env), { force: true });
  return 'file';
}

const asksAccount = (env) => written || opBreaker.attended || env.KOMBIFY_OP_FRESH === '1' || process.env.KOMBIFY_OP_FRESH === '1';
const markSilent = (env) => { try { writePrivate(connectFile(env, CONNECT_SILENT), ''); } catch { /* the next read waits again */ } };

// One value or one item of that vault from Connect; null when there is no server or it did not answer, and then the
// account is asked.
function connectRead(args, { env, run, timeout, stdio }) {
  const list = (args ?? []).map(String);
  const vault = list[list.indexOf('--vault') + 1];
  const served = list[0] === 'read' ? list.some((arg) => arg.startsWith(`op://${OP_VAULT}/`)) : isItemGet(list) && list.includes('--vault') && vault === OP_VAULT;
  if (!served || asksAccount(env) || (stdio && stdio !== 'inherit')) return null;
  const server = connectServer(env);
  if (!server) return null;
  const child = { ...env, OP_CONNECT_HOST: server.host, OP_CONNECT_TOKEN: server.token };
  delete child.OP_SERVICE_ACCOUNT_TOKEN;
  // The token goes to that server and to nobody between: a proxy of the environment would read it.
  for (const name of Object.keys(child)) if (/^(?:https?|all|no)_proxy$/i.test(name)) delete child[name];
  const limit = CONNECT_LOCAL.test(server.host) ? CONNECT_TIMEOUT_MS : CONNECT_TAILNET_TIMEOUT_MS;
  const asked = Date.now();
  const result = run('op', list, { encoding: stdio ? 'buffer' : 'utf8', windowsHide: true, timeout: Math.min(timeout || limit, limit), env: child });
  // No answer at all: our own limit, or the shorter one of the system for a connection (about 7 s on Windows).
  if (result.status !== 0 && CONNECT_TAILNET.test(server.host) && Date.now() - asked > CONNECT_SILENT_AFTER_MS) markSilent(env);
  if (result.status !== 0) return null;
  if (stdio) process.stdout.write(result.stdout);
  return result;
}

export function op(token, args, { env = process.env, input, run = spawnSync, timeout = 60_000, stdio, log } = {}) {
  const local = run === spawnSync ? connectRead(args, { env, run, timeout, stdio }) : null;
  if (local) return local;
  if (opBreaker.open) return opBreaker.synthetic();
  opBreaker.admit(args);
  if (run === spawnSync) {
    const stop = deviceShareStop(args, { env, token, run, ...(log ? { log } : {}) });
    if (stop) {
      opBreaker.trip([stop]);
      return opBreaker.synthetic();
    }
  }
  if (args?.[0] === 'item' && ITEM_WRITES.has(args[1])) written = true;
  const result = run('op', args, { encoding: 'utf8', windowsHide: true, timeout, input, ...(stdio && { stdio }), env: opEnv(token, env) });
  if (isRateLimited(result)) {
    opBreaker.trip(args);
    return { ...(result ?? {}), rateLimited: true };
  }
  return result;
}

// One secret by reference (`op://<vault>/<item>/<field>`); '' when it is absent or unreadable (also once the
// rate-limit breaker is open; a caller that must tell those apart calls op() and assertNotRateLimited).
export function opRead(token, reference, options = {}) {
  const result = op(token, ['read', '--no-newline', reference], options);
  return result.status === 0 ? result.stdout : '';
}

// The items of these titles from Connect, read together over its own interface; the ones it did not answer are missing.
// `titles` holds every title of the vault when Connect listed it, so an item that does not exist costs no request.
async function connectItems(titles, env, connectOnly = false) {
  const items = new Map();
  const server = !connectOnly && asksAccount(env) ? null : connectServer(env);
  if (!server) return items;
  // An agent of its own: it ignores a proxy of the environment, which would read the token.
  const agent = new Agent({ keepAlive: true, maxSockets: 8 });
  const tailnet = CONNECT_TAILNET.test(server.host);
  const until = AbortSignal.timeout(tailnet ? CONNECT_TAILNET_TIMEOUT_MS : CONNECT_TIMEOUT_MS);
  const ask = (path) => new Promise((done, failed) => {
    get(`${server.host}/v1/vaults${path}`, { agent, signal: until, headers: { authorization: `Bearer ${server.token}`, accept: 'application/json' } }, (answer) => {
      let text = '';
      answer.setEncoding('utf8').on('data', (part) => { text += part; }).on('error', failed).on('end', () => {
        try { done(answer.statusCode === 200 ? JSON.parse(text) : null); } catch (error) { failed(error); }
      });
    }).on('error', failed);
  });
  const asked = Date.now();
  try {
    const vault = (await ask(''))?.find((one) => one.name === OP_VAULT);
    const listed = vault ? await ask(`/${vault.id}/items`) : [];
    const once = new Map();
    for (const one of listed ?? []) once.set(one.title, once.has(one.title) ? null : one.id);
    if (once.size) items.titles = once;
    await Promise.all(titles.filter((title) => once.get(title)).map(async (title) => {
      const item = await ask(`/${vault.id}/items/${once.get(title)}`);
      if (item) items.set(title, item);
    }));
  } catch {
    if (tailnet && Date.now() - asked > CONNECT_SILENT_AFTER_MS) markSilent(env);
  } finally { agent.destroy(); }
  return items;
}

// The value of one field, by its label as `op read` takes it; '' when it is absent, empty or named twice.
function fieldValue(item, field) {
  const hits = (item?.fields ?? []).filter((one) => one.label === field);
  return hits.length === 1 && typeof hits[0].value === 'string' ? hits[0].value : '';
}

// title -> id of the vault's items (null for a title that is there twice), or null when no list came: then every item is
// read by its name.
function itemIds(token, titles, { env, run }) {
  const kept = keptRead(token, `op://${OP_VAULT}#items`, { env });
  const parse = (text) => {
    try {
      const ids = new Map();
      for (const { title, id } of JSON.parse(text)) ids.set(title, ids.has(title) || !ITEM_ID.test(id) ? null : id);
      return ids.size ? ids : null;
    } catch { return null; }
  };
  const before = parse(kept.fresh);
  if (before && titles.every((title) => before.has(title))) return before;
  const result = op(token, ['item', 'list', '--vault', OP_VAULT, '--format', 'json'], { env, run });
  const ids = result.status === 0 ? parse(result.stdout) : null;
  if (ids) kept.keep(JSON.stringify(JSON.parse(result.stdout).map(({ title, id }) => ({ title, id }))));
  return ids;
}

// Several values of the vault `kombify` in one go, for a command that needs them together:
// { values: reference -> value, reasons: reference -> why it is missing }. From Connect that is one list and one read
// per item. A device without Connect takes what it kept and asks the account once per item, never once per field: one list
// of the vault gives the ids, and an item read by its id costs one request instead of three. The list (titles and ids, no
// value) is kept like a value, so a title that is missing there is looked up in a new list before it counts as absent.
// `connectOnly` is for a reader that runs after most tool calls: what Connect does not answer is missing, and neither the
// account nor a kept copy is asked.
export async function opReadMany(token, references, { env = process.env, connectOnly = false, run = spawnSync } = {}) {
  const values = new Map();
  const reasons = new Map();
  const open = new Map();
  for (const reference of new Set(references)) {
    const [, vault, title, field] = /^op:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(reference) ?? [];
    if (vault !== OP_VAULT) { reasons.set(reference, `not a field of the vault ${OP_VAULT}`); continue; }
    const kept = connectOnly ? { keep() {} } : keptRead(token, reference, { env });
    if (kept.fresh) { values.set(reference, kept.fresh); continue; }
    open.set(title, [...(open.get(title) ?? []), { reference, field, kept }]);
  }
  const take = (item, fields) => {
    for (const { reference, field, kept } of fields) {
      const value = fieldValue(item, field);
      if (value) { values.set(reference, value); kept.keep(value); } else reasons.set(reference, `the item has no single field ${field} with a value`);
    }
  };
  if (!open.size) return { values, reasons };
  const answered = await connectItems([...open.keys()], env, connectOnly);
  if (connectOnly) {
    for (const [title, fields] of open) if (answered.has(title)) take(answered.get(title), fields); else for (const { reference } of fields) reasons.set(reference, 'the Connect server of this host did not answer it');
    return { values, reasons };
  }
  // One read per item is the least this can cost, so the per-run ceiling makes room for exactly these, and once more by
  // name where a kept id no longer answers; the device's daily share still holds.
  const left = open.size - answered.size;
  const budget = left > 0 && !opBreaker.itemGetBudget;
  const ids = left > 0 && !answered.titles ? itemIds(token, [...open.keys()], { env, run }) : answered.titles;
  if (budget) opBreaker.openItemGetBudget(2 * left);
  try { for (const [title, fields] of open) readItem(title, fields); } finally { if (budget) opBreaker.closeItemGetBudget(); }
  return { values, reasons };

  function readItem(title, fields) {
    if (answered.has(title)) { take(answered.get(title), fields); return; }
    if (ids && !ids.has(title)) { for (const { reference } of fields) reasons.set(reference, `the vault ${OP_VAULT} has no item ${title}`); return; }
    const get = (name) => { try { return op(token, ['item', 'get', name, '--vault', OP_VAULT, '--format', 'json'], { env, run }); } catch (error) { return { status: 1, stderr: error.message, rateLimited: isOpStop(error) }; } };
    const id = ids?.get(title);
    let result = get(id ?? title);
    if (id && result.status !== 0 && !result.rateLimited && !result.error) result = get(title);
    if (result.status === 0) {
      let item = null;
      try { item = JSON.parse(result.stdout); } catch { /* named below */ }
      take(item, fields);
      return;
    }
    const why = result.error ? `the op CLI did not start (${result.error.code ?? result.error.message})` : `the 1Password account did not answer (${opFailureClass(result)})`;
    let old = 0;
    for (const { reference, kept } of fields) {
      if (result.rateLimited && kept.limited) { values.set(reference, kept.limited); old++; } else reasons.set(reference, why);
    }
    if (old) process.stderr.write(`KOMBIFY_SECRET_KEPT ${title}: 1Password refuses for its limit, ${old} value(s) come from this device's copy of up to 48 hours ago\n`);
  }
}
