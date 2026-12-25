#!/usr/bin/env node
// The one development bootstrap of every Kombify repository
// (SECRETS-ACCESS-STANDARD.md §2 and §8, DEVELOPMENT-ENVIRONMENT-STANDARD.md §2). Canonical in
// kombify-workspace; repo-context-sync.mjs projects it unchanged into each
// repository as scripts/kombify-bootstrap.mjs. It sets up, in any environment,
// what a session needs to install, build, test and run the repository:
//
// - Go: private github.com/KombiverseLabs/* modules (GOPRIVATE, GONOSUMDB).
// - npm: the @kombiverselabs/@kombify scopes in the user npmrc, reading
//   ${NODE_AUTH_TOKEN} (pnpm >= 11.5.3 ignores a project .npmrc token).
// - Company values: every one lies in 1Password. internal/standards-enforcement/secret-names.json says where each
//   name lies, lib/secret-names.mjs reads it, several names in one go. Nothing else holds a copy to fall back to.
//   A Claude cloud session holds no value; GitHub Actions uses its repository secrets.
// - Package token: NODE_AUTH_TOKEN when set, else GITHUB_PACKAGES_READ_TOKEN through the same reader. It reaches only
//   the install command and is never written to disk.
//
//   node scripts/kombify-bootstrap.mjs            # set up + verify, exit 1 on a gap
//   node scripts/kombify-bootstrap.mjs --hook     # same, never fails, no interactive login
//   node scripts/kombify-bootstrap.mjs --check    # inspect without configuration writes or credential renewal
//   node scripts/kombify-bootstrap.mjs --install  # also pnpm install --frozen-lockfile
//                                                 # (no token at all where packages are vendored)
//   node scripts/kombify-bootstrap.mjs run --only NAME,NAME -- <cmd...>
//   node scripts/kombify-bootstrap.mjs run --project P --config C [--only NAME,NAME] -- <cmd...>
//                                                 # cmd with these company values, or with the whole set P/C; without
//                                                 # flags the set .kombify/secrets.json names ({"set": "P/C"})
//   node scripts/kombify-bootstrap.mjs packages -- <cmd...>  # cmd with NODE_AUTH_TOKEN
//   node scripts/kombify-bootstrap.mjs rules     # the owner's rules (also printed by --hook)
//   node scripts/kombify-bootstrap.mjs skills    # the skill routes: which skill a task step uses
//   node scripts/kombify-bootstrap.mjs agent-home-refresh  # one App key read: fetch, install, both
//                                                 # cached copies; the six-hourly timer runs it
//   node scripts/kombify-bootstrap.mjs mcp --mcp-host codex --install # repair + prove the kombify /mcp connector on the staff-machine identity
//   node scripts/kombify-bootstrap.mjs context   # obtain/refresh and install Agent Home
//   node scripts/kombify-bootstrap.mjs context --check  # inspect without installation
//
// - Owner rules: `standards/rules.md` of Soulcreek/agent-home, from this
//   device's Agent Home checkout on a clean main, else from the last cached
//   copy; a copy older than the six-hourly refresh is printed with its age.
//   Hooks (`--hook`, `skills --compact`, KOMBIFY_BOOTSTRAP_HOOK=1) and cloud
//   sessions never read the App key (1Password, SECRETS-ACCESS-STANDARD.md §2);
//   the explicit `context`, `rules`, `skills` and `agent-home-refresh` may, and
//   an explicit `context` on Linux installs the systemd user timer that runs
//   `agent-home-refresh` every six hours. A Claude cloud session
//   uses the Agent Home checkout it holds as it is; without one the workspace
//   AGENTS.md and CONSTITUTION.md carry the session.
//
// - System logins (lib/session-guard.mjs, SECRETS-ACCESS-STANDARD.md §5): outside a governed workflow no system, owner or
//   provider-superuser database login is read, and a command gets none, inherited names and copies included. A
//   tripwire, not a proof.
//
// Prints names, sources and statuses only, never a secret value.
// KOMBIFY_BOOTSTRAP_SKIP=1 disables it.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareAgentHome, personalAppOperation } from './lib/agent-home-bootstrap.mjs';
import { prepareStaffMcp } from './lib/staff-mcp-bootstrap.mjs';
import { governedWorkflow, hostType, sessionChildEnv, sessionNameRefusal, sessionScopeRefusal } from './lib/session-guard.mjs';
import { HOST_NAMES_FILE, SECRET_NAMES_FILE, findNames, listedNames, loadSecretNames, placeOf, readListed } from './lib/secret-names.mjs';

const SELF = fileURLToPath(import.meta.url);
export const ROOT = resolve(dirname(SELF), '..');
export const REGISTRY = 'https://npm.pkg.github.com';
export const PRIVATE_GO = 'github.com/KombiverseLabs/*';
export const PACKAGES_SECRET = { project: 'kombify-io', config: 'prd_gateway', name: 'GITHUB_PACKAGES_READ_TOKEN' };
export const NPMRC_LINES = [
  `@kombiverselabs:registry=${REGISTRY}`,
  `@kombify:registry=${REGISTRY}`,
  '//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}',
];

// Adds only the missing keys, so a workstation's own token line is kept.
export function mergeNpmrc(current) {
  const key = (line) => line.split('=')[0].trim();
  const present = new Set(current.split('\n').filter((line) => line.trim()).map(key));
  const missing = NPMRC_LINES.filter((line) => !present.has(key(line)));
  if (!missing.length) return current;
  const base = current && !current.endsWith('\n') ? `${current}\n` : current;
  return `${base}${missing.join('\n')}\n`;
}

// The set of names a command asks for: the flags, else the one .kombify/secrets.json names ({"set": "project/config"}).
export function resolveScope({ root = ROOT, argv = [], read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null) } = {}) {
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  if (flag('--project') && flag('--config')) return { project: flag('--project'), config: flag('--config'), from: 'flags' };
  if (flag('--project') || flag('--config')) throw new Error('--project and --config belong together: they name one set of internal/standards-enforcement/secret-names.json');
  const marker = read(join(root, '.kombify', 'secrets.json'));
  const [project, config] = String((marker && JSON.parse(marker).set) ?? '').split('/');
  return project && config ? { project, config, from: '.kombify/secrets.json' } : null;
}

const AGENT_HOME_REPO = 'Soulcreek/agent-home';
const OWNER_RULES_PATH = 'standards/rules.md';
const SKILL_ROUTES_PATH = 'skills/routes.md';
const kombifyDir = (home = homedir()) => join(home, '.kombify');
const ownerRulesCache = (home) => join(kombifyDir(home), 'owner-rules.md');
const skillRoutesCache = (home) => join(kombifyDir(home), 'skill-routes.md');
// Written only by agent-home-refresh after it succeeded: the age every hook reports. A run
// that did not fully succeed writes the failure stamp instead, which hooks report too.
const refreshStamp = (home) => join(kombifyDir(home), 'agent-home-refresh.json');
const refreshFailedStamp = (home) => join(kombifyDir(home), 'agent-home-refresh-failed.json');
export const REFRESH_INTERVAL_HOURS = 6;
const REFRESH_TIMER = 'kombify-agent-home-refresh';

// The Agent Home App key is a 1Password read (op-secret-registry `serves`), and 1Password
// is never read in a hook or a loop (SECRETS-ACCESS-STANDARD.md §2, 1,000 requests a day
// per account). Hook mode is explicit: `--hook` on every SessionStart command (`skills
// --compact` is a hook output and counts as one), and everything such a command starts
// inherits KOMBIFY_BOOTSTRAP_HOOK=1. A Claude cloud session never reads it either,
// nor does the kombify-up CI canary, which emulates one.
const cloudSession = (env) => env.CLAUDE_CODE_REMOTE === 'true';
export const hookMode = (own, env = process.env) => own.includes('--hook') || own.includes('--compact') || env.KOMBIFY_BOOTSTRAP_HOOK === '1';
export const appKeyAllowed = (own, env = process.env) => !hookMode(own, env) && !cloudSession(env);

function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const staged = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(staged, text, { mode: 0o600 });
    renameSync(staged, file);
  } catch (error) { rmSync(staged, { force: true }); throw error; }
}

const mtime = (file) => { try { return statSync(file).mtimeMs; } catch { return null; } };
// When the copy a hook prints was last refreshed: the refresh stamp for the checkout
// (else its last fetch), the file itself for a cache. A failed refresh newer than the
// last success is always reported, whatever the age.
function refreshFailure(home) {
  const failedAt = mtime(refreshFailedStamp(home));
  if (failedAt === null || failedAt < (mtime(refreshStamp(home)) ?? 0)) return '';
  let reason = '';
  try { reason = String(JSON.parse(readFileSync(refreshFailedStamp(home), 'utf8')).reason ?? '').slice(0, 200); } catch { /* the time alone */ }
  return `last refresh failed at ${new Date(failedAt).toISOString()}${reason ? ` (${reason})` : ''}`;
}
function ageNote(what, from, refreshedAt, now = Date.now(), home = homedir()) {
  const failure = refreshFailure(home);
  let age = '';
  if (refreshedAt === null) age = `${what} from ${from}, last refresh unknown (refresh: node scripts/kombify-bootstrap.mjs agent-home-refresh)`;
  else {
    const hours = Math.floor((now - refreshedAt) / 3_600_000);
    if (hours >= REFRESH_INTERVAL_HOURS) age = `${what} from ${from}, age ${hours} h`;
  }
  if (!failure) return age;
  return age ? `${age}; ${failure}` : `${what} from ${from}; ${failure}`;
}
const checkoutRefreshedAt = (home, root) => mtime(refreshStamp(home)) ?? mtime(join(root, '.git', 'FETCH_HEAD'));

// An explicit command (appKey) fetches through the App, one key read, and fast-forwards.
export function fastForwardAgentHome(root, { run = spawnSync, env = process.env } = {}) {
  const fetched = run(process.execPath, [SELF, '--personal-app', 'fetch', root], { encoding: 'utf8', timeout: 240_000, windowsHide: true, env });
  if (fetched.status !== 0) return { ok: false, source: 'personal-app', reason: String(fetched.stderr ?? '').trim() };
  return localFastForward(root, { run, env });
}

// What a hook may do: fast-forward to the origin/main the last refresh fetched, with no network.
function localFastForward(root, { run = spawnSync, env = process.env } = {}) {
  const merged = run('git', ['-C', root, 'merge', '--ff-only', '--quiet', 'origin/main'], { encoding: 'utf8', timeout: 30_000, windowsHide: true, env });
  return { ok: merged.status === 0, source: 'local', reason: String(merged.stderr ?? '').trim() };
}

function agentHomeRoot(home, env) {
  let root = '';
  try { root = JSON.parse(readFileSync(join(home, '.agents', 'agent-home', 'state.json'), 'utf8')).repo_root ?? ''; } catch { /* no local install */ }
  if (!root && env.CLAUDE_CODE_REMOTE === 'true' && existsSync(join(home, '.agent-home', '.git'))) root = join(home, '.agent-home');
  return root && existsSync(join(root, '.git')) ? root : '';
}

// The owner's cross-project rules (AGENTS.md "Owner Rules") for every session on every host,
// from this device's Agent Home checkout on a clean main, else the cached copy. A hook and a
// cloud session read no key (appKey false): the checkout only fast-forwards to what the
// six-hourly refresh fetched, and a copy older than that interval is printed with its age.
// An explicit `rules` (appKey) fetches through the App first, else reads the file through it.
export function ownerRules({ home = homedir(), run = spawnSync, env = process.env, appKey = false, now = Date.now() } = {}) {
  const notes = [];
  // A cloud session uses the checkout it holds as it is; there is nothing to fetch or merge.
  const cloud = env.CLAUDE_CODE_REMOTE === 'true';
  const root = agentHomeRoot(home, env);
  if (root) {
    const git = (...args) => run('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 20_000 });
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD').stdout?.trim();
    const dirty = git('status', '--porcelain', '--untracked-files=no').stdout?.trim();
    if (branch === 'main' && !dirty) {
      if (!cloud) {
        const pull = appKey ? fastForwardAgentHome(root, { run, env }) : localFastForward(root, { run, env });
        if (!pull.ok && appKey) notes.push(`agent-home ${root}: fast-forward failed (${pull.reason})`);
      }
      const local = join(root, OWNER_RULES_PATH);
      if (existsSync(local)) {
        return { text: readFileSync(local, 'utf8'), source: `${root}@${git('rev-parse', '--short', 'HEAD').stdout?.trim()}`, notes, age: cloud ? '' : ageNote('rules', `checkout ${root}`, checkoutRefreshedAt(home, root), now, home) };
      }
    } else {
      notes.push(`agent-home ${root} is ${branch === 'main' ? 'modified' : `on ${branch}`}: save that work to its own branch and return the checkout to main`);
    }
  }
  const cache = ownerRulesCache(home);
  if (appKey) {
    const fetched = run(process.execPath, [SELF, '--personal-app', 'rules'], { encoding: 'utf8', timeout: 240_000, windowsHide: true, env });
    if (fetched.status === 0 && String(fetched.stdout).startsWith('# Owner rules')) {
      writeAtomic(cache, fetched.stdout);
      return { text: fetched.stdout, source: `github-app:${AGENT_HOME_REPO}`, notes, age: '' };
    }
  }
  if (existsSync(cache)) return { text: readFileSync(cache, 'utf8'), source: `cache:${cache}`, notes, age: ageNote('rules', 'cache', mtime(cache), now, home) };
  notes.push(appKey
    ? `owner rules unreachable: personal App cannot read ${AGENT_HOME_REPO}; follow AGENTS.md and say once that they were not read`
    : `owner rules not on this device yet (no Agent Home checkout or cached copy; node scripts/kombify-bootstrap.mjs agent-home-refresh fetches them): follow AGENTS.md and say once that they were not read`);
  return { text: '', source: 'none', notes, age: '' };
}

function printOwnerRules(appKey) {
  const rules = ownerRules({ appKey });
  for (const note of rules.notes) console.log(`KOMBIFY_OWNER_RULES_GAP ${note}`);
  if (rules.age) console.log(`KOMBIFY_OWNER_RULES_AGE ${rules.age}`);
  if (rules.text) console.log(`\nKOMBIFY_OWNER_RULES source=${rules.source} (binding for this session):\n\n${rules.text.trim()}\n`);
}

const SKILL_ROUTES_OVERLAY = 'platform/plugins/packages/kombify-development/skills/kombify-fast-development/references/development-skills.md';
// The table and the on-request list are what a step needs; the usage notes stay in the file.
const routeTable = (text) => String(text).split(/\r?\n## Using a routed skill/)[0];

// Which skill a task step uses (AGENT-PLUGINS-STANDARD.md §11). Same sources as the owner rules: this
// device's Agent Home checkout on a clean main, else (explicit `skills` only) the App, else the cached
// copy. It never moves the checkout (the owner rules step fast-forwards it; hooks of one event run in
// parallel, so the table can be one session behind). Its own hook command, because one hook's output is
// cut at 10,000 characters and the owner rules take most of that.
export function skillRoutes({ home = homedir(), run = spawnSync, env = process.env, appKey = false, now = Date.now() } = {}) {
  const notes = [];
  const root = agentHomeRoot(home, env);
  if (root) {
    const git = (...args) => run('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 20_000 });
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD').stdout?.trim();
    const dirty = git('status', '--porcelain', '--untracked-files=no').stdout?.trim();
    const local = join(root, SKILL_ROUTES_PATH);
    if (branch === 'main' && !dirty) {
      if (existsSync(local)) {
        return { text: routeTable(readFileSync(local, 'utf8')), source: `${root}@${git('rev-parse', '--short', 'HEAD').stdout?.trim()}`, notes, age: env.CLAUDE_CODE_REMOTE === 'true' ? '' : ageNote('routes', `checkout ${root}`, checkoutRefreshedAt(home, root), now, home) };
      }
    } else {
      notes.push(`agent-home ${root} is ${branch === 'main' ? 'modified' : `on ${branch}`}: its skill routes are not read from there`);
    }
  } else {
    notes.push('Agent Home is not installed on this device (node scripts/kombify-bootstrap.mjs context installs it)');
  }
  const cache = skillRoutesCache(home);
  if (appKey) {
    const fetched = run(process.execPath, [SELF, '--personal-app', 'routes'], { encoding: 'utf8', timeout: 45_000, windowsHide: true, env });
    if (fetched.status === 0 && String(fetched.stdout).startsWith('# Skill routes')) {
      writeAtomic(cache, fetched.stdout);
      return { text: routeTable(fetched.stdout), source: `github-app:${AGENT_HOME_REPO}`, notes, age: '' };
    }
  }
  if (existsSync(cache)) return { text: routeTable(readFileSync(cache, 'utf8')), source: `cache:${cache}`, notes, age: ageNote('routes', 'cache', mtime(cache), now, home) };
  notes.push(`skill routes unreachable (${SKILL_ROUTES_PATH} of ${AGENT_HOME_REPO}): work without a routed skill and say once that the routes were not read`);
  return { text: '', source: 'none', notes, age: '' };
}

// The one explicit Agent Home refresh the six-hourly timer runs: one App key read (fetch, or
// clone on a device without a checkout), fast-forward, install and doctor, then both cached
// copies rewritten from the checkout. Only a full success writes the success stamp (and
// clears the failure stamp); anything less writes the failure stamp, which hooks report.
// Never in a hook or a cloud session (appKeyAllowed). A stamp that cannot be written is
// reported and fails the run.
export function refreshAgentHome({ home = homedir(), prepare = prepareAgentHome, now = Date.now() } = {}) {
  const result = refreshOnce({ home, prepare, now });
  try {
    if (result.ok) rmSync(refreshFailedStamp(home), { force: true });
    else writeAtomic(refreshFailedStamp(home), `${JSON.stringify({ at: new Date(now).toISOString(), reason: String(result.reason).replace(/\s+/g, ' ').slice(0, 300) })}\n`);
  } catch (error) {
    return { ...result, ok: false, reason: `${result.reason ? `${result.reason}; ` : ''}failure stamp ${refreshFailedStamp(home)} not written (${error.code ?? error.message})` };
  }
  return result;
}

function refreshOnce({ home, prepare, now }) {
  const context = prepare({ home, install: true, refresh: true, appRead: true });
  // Copies follow a current checkout even when its install or doctor failed; the run still fails.
  const current = context.status === 'ready' || ['agent_home_install_refused', 'agent_home_doctor_failed', 'agent_home_python_unavailable'].includes(context.code);
  if (!current || !context.source) return { ok: false, context, reason: `checkout not refreshed (${context.code ?? context.status}${context.reason ? `: ${context.reason}` : ''})` };
  const written = [];
  for (const [file, cache, head] of [[OWNER_RULES_PATH, ownerRulesCache(home), '# Owner rules'], [SKILL_ROUTES_PATH, skillRoutesCache(home), '# Skill routes']]) {
    let text = '';
    try { text = readFileSync(join(context.source, file), 'utf8'); } catch { /* reported below */ }
    if (!text.startsWith(head)) return { ok: false, context, written, reason: `${file} missing or malformed in ${context.source}` };
    writeAtomic(cache, text);
    written.push(cache);
  }
  if (context.status !== 'ready') return { ok: false, context, written, reason: `copies refreshed, install not ready (${context.code})` };
  try {
    writeAtomic(refreshStamp(home), `${JSON.stringify({ at: new Date(now).toISOString(), revision: context.revision ?? null })}\n`);
  } catch (error) {
    return { ok: false, context, written, reason: `refresh stamp ${refreshStamp(home)} not written (${error.code ?? error.message}); hooks keep reporting the previous age` };
  }
  return { ok: true, context, written, reason: '' };
}

// What the timer's run needs, checked the way the unit runs it: git, Python 3.10+ or mise for
// install and doctor, the op CLI, and a 1Password service account token that resolves (its
// source only; no 1Password request, no value printed or stored).
export async function probeRefreshEnvironment({ env = process.env, run = spawnSync, resolveToken } = {}) {
  const has = (command, args) => { const r = run(command, args, { encoding: 'utf8', timeout: 15_000, env }); return !r.error && r.status === 0 ? `${r.stdout || ''}${r.stderr || ''}` : null; };
  const python = ['python3', 'python'].map(c => [c, /Python (\d+)\.(\d+)/.exec(has(c, ['-I', '--version']) ?? '')]).find(([, v]) => v && (+v[1] > 3 || (+v[1] === 3 && +v[2] >= 10)));
  if (!resolveToken) ({ resolveOpToken: resolveToken } = await import('./lib/op-access.mjs'));
  let token;
  try { token = await resolveToken({ env }); } catch (error) { token = { reason: error.message }; }
  const checks = {
    git: has('git', ['--version']) !== null ? 'ok' : 'missing',
    python: python ? python[0] : has('mise', ['--version']) !== null ? 'mise' : 'missing',
    op: has('op', ['--version']) !== null ? 'ok' : 'missing',
    token: token?.token ? `ok:${token.source}` : `missing: ${String(token?.reason ?? 'no route').slice(0, 160)}`,
  };
  return { ok: Object.values(checks).every(v => v === 'ok' || v.startsWith('ok:') || v === 'mise' || /^python/.test(v)), checks };
}

// systemd quoting: a double-quoted word; specifiers (%) always, variables ($) in ExecStart.
const quoted = (value) => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const unitWord = (value, exec = false) => {
  const text = String(value).replace(/%/g, '%%');
  return quoted(exec ? text.replace(/\$/g, '$$$$') : text);
};
const unitUnword = (word) => word.replace(/\\(.)/g, '$1').replace(/%%/g, '%').replace(/\$\$/g, '$');
const EXEC_START = /^ExecStart="((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)" agent-home-refresh$/m;
const PROBE_MARKER = 'KOMBIFY_AGENT_HOME_REFRESH_PROBE';
// A primary checkout has a .git directory; a linked worktree has a .git file and goes away.
const primaryCheckout = (dir) => { try { return statSync(join(dir, '.git')).isDirectory(); } catch { return false; } };

export function refreshTimerUnits({ node, script, path }) {
  return {
    service: `[Unit]\nDescription=kombify Agent Home refresh (owner rules, skill routes; one App key read)\n\n[Service]\nType=oneshot\nEnvironment=${unitWord(`PATH=${path}`)}\nExecStart=${unitWord(node, true)} ${unitWord(script, true)} agent-home-refresh\nTimeoutStartSec=600\n`,
    timer: `[Unit]\nDescription=kombify Agent Home refresh every ${REFRESH_INTERVAL_HOURS} h\n\n[Timer]\nOnCalendar=*-*-* 00/${REFRESH_INTERVAL_HOURS}:00:00\nPersistent=true\nRandomizedDelaySec=900\n\n[Install]\nWantedBy=timers.target\n`,
  };
}

// The six-hourly refresh as a systemd user timer, installed by an explicit `context` (install)
// on Linux. Idempotent: the unit files are compared with the intended ones and rewritten on
// any difference. One timer per host: a unit already running another primary checkout's
// current script keeps that script. The unit carries this PATH (never a token), and the
// install proves once, under systemd where it can, that the run finds what it needs.
// Lingering is reported, never enabled: without it the timer runs only while the user has a session.
export async function installRefreshTimer({ run = spawnSync, env = process.env, platform = process.platform, home = homedir(), node = process.execPath, script, isPrimary = primaryCheckout, probe } = {}) {
  if (platform !== 'linux') return { status: 'not-installed', reason: `no refresh timer on ${platform}; agent-home-refresh runs only when called` };
  const current = (file) => { try { return readFileSync(file, 'utf8').includes(PROBE_MARKER); } catch { return false; } };
  const dir = join(home, '.config', 'systemd', 'user');
  const service = join(dir, `${REFRESH_TIMER}.service`);
  const timer = join(dir, `${REFRESH_TIMER}.timer`);
  const existing = (() => { try { return readFileSync(service, 'utf8'); } catch { return ''; } })();
  const recorded = EXEC_START.exec(existing);
  const recordedScript = recorded ? unitUnword(recorded[2]) : '';
  if (!script) {
    if (recordedScript && current(recordedScript) && isPrimary(dirname(dirname(recordedScript)))) script = recordedScript;
    else {
      // The script of this repository's primary checkout, which stays on main.
      const common = run('git', ['-C', ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
      if (common.status !== 0) return { status: 'pending', reason: `primary checkout not resolvable (git rev-parse --git-common-dir exited ${common.status}); no timer installed` };
      const primary = dirname(String(common.stdout).trim());
      if (!isPrimary(primary)) return { status: 'pending', reason: `${primary} is not a primary checkout; no timer bound to a worktree` };
      script = join(primary, 'scripts', 'kombify-bootstrap.mjs');
    }
  }
  // An older script would run the whole bootstrap for an unknown command.
  if (!current(script)) return { status: 'pending', reason: `${script} predates agent-home-refresh; an explicit context installs the timer once that checkout has it` };
  const path = env.PATH ?? '';
  const units = refreshTimerUnits({ node, script, path });
  const timerText = (() => { try { return readFileSync(timer, 'utf8'); } catch { return ''; } })();
  const unchanged = existing === units.service && timerText === units.timer;
  if (!unchanged) {
    writeAtomic(service, units.service);
    writeAtomic(timer, units.timer);
  }
  const systemctl = (...args) => run('systemctl', ['--user', ...args], { encoding: 'utf8', timeout: 30_000, env });
  if (!unchanged) systemctl('daemon-reload');
  const enabled = systemctl('enable', '--now', `${REFRESH_TIMER}.timer`);
  const user = env.USER || env.LOGNAME || '';
  const linger = run('loginctl', ['show-user', user, '--property=Linger', '--value'], { encoding: 'utf8', timeout: 10_000 });
  const lingering = linger.status === 0 ? String(linger.stdout).trim() === 'yes' : null;
  const lingerText = lingering === null ? 'unknown' : lingering ? 'yes' : 'no (the timer runs only while this user has a session; loginctl enable-linger is the owner\'s call)';
  // The probe runs the unit's own command line with --probe under the user manager; where
  // systemd-run cannot start it, with the unit's PATH and HOME only.
  let probed = probe ? await probe({ node, script, path }) : null;
  if (!probed) {
    const viaSystemd = run('systemd-run', ['--user', '--wait', '--pipe', '--quiet', '--collect', '-p', `Environment=${quoted(`PATH=${path}`)}`, node, script, 'agent-home-refresh', '--probe'], { encoding: 'utf8', timeout: 60_000, env });
    const line = (r) => new RegExp(`^${PROBE_MARKER} (.+)$`, 'm').exec(String(r.stdout ?? ''))?.[1];
    let text = line(viaSystemd);
    let via = 'systemd-run';
    if (!text) {
      const direct = run(node, [script, 'agent-home-refresh', '--probe'], { encoding: 'utf8', timeout: 60_000, env: { PATH: path, HOME: home } });
      text = line(direct);
      via = 'direct (systemd-run unavailable)';
    }
    try { probed = { ...JSON.parse(text), via }; } catch { probed = { ok: false, via, checks: { probe: 'no answer' } }; }
  }
  const base = { timer, script, every: `${REFRESH_INTERVAL_HOURS}h`, lingering: lingerText, probe: probed };
  if (enabled.error || enabled.status !== 0) return { ...base, status: 'pending', reason: `systemctl --user enable failed: ${String(enabled.stderr || enabled.error?.message || '').trim().slice(0, 200)}` };
  if (!probed.ok) return { ...base, status: 'pending', reason: 'the timer is installed, but its run would not find everything it needs (probe)' };
  return { ...base, status: unchanged ? 'ready' : 'installed' };
}

// What Kombify replaces in a routed skill: the section of the overlay between its two markers, so the
// printed table never sends a session to a step this workspace forbids.
export function kombifyRouteOverrides(file = join(dirname(SELF), '..', SKILL_ROUTES_OVERLAY)) {
  if (!existsSync(file)) return '';
  return /<!-- routes-overrides:start -->\r?\n([\s\S]*?)\r?\n<!-- routes-overrides:end -->/.exec(readFileSync(file, 'utf8'))?.[1]?.trim() ?? '';
}

// The command forms the PreToolUse hooks refuse most often, named at session start so the first
// attempt does not cost a turn. The hooks stay the authority.
export function commandHints(platform = process.platform) {
  return [
    ...(platform === 'win32' ? ['Python: write the script to a file and run `python <file>`; `python -` with a heredoc is refused on this host.'] : []),
    'Beads: run `mise run beads:write` unpiped; only `| tail` or `| grep BEADS_` keep its verdict.',
  ];
}

function printSkillRoutes({ compact = false, appKey = false } = {}) {
  console.log(`KOMBIFY_COMMAND_HINTS ${commandHints().join(' ')}`);
  const routes = skillRoutes({ appKey });
  for (const note of routes.notes) console.log(`KOMBIFY_SKILL_ROUTES_GAP ${note}`);
  if (routes.age) console.log(`KOMBIFY_SKILL_ROUTES_AGE ${routes.age}`);
  if (!routes.text) return;
  const overrides = kombifyRouteOverrides();
  const header = `KOMBIFY_SKILL_ROUTES source=${routes.source} (the step decides the skill; how each row is met in Kombify: skill kombify-development:kombify-fast-development, references/development-skills.md; relative links resolve under Agent Home skills/)`;
  if (compact) {
    console.log(`\n${header}:\n\n${overrides ? `${overrides}\n\n` : ''}Skill routes: read \`skills/routes.md\` in Agent Home for the full routed table.\n`);
    return;
  }
  console.log(`\n${header}:\n\n${overrides ? `${overrides}\n\n` : ''}${routes.text.trim()}\n`);
}

// The values `run` hands its command: `only`, else every name of the set, all in one read. One name that cannot be read
// stops the run before the command starts. Outside a governed workflow a system login refuses (lib/session-guard.mjs).
export async function runSecrets(scope, names, { env = process.env, only = [], readNames = readListed } = {}) {
  const refused = (scope && sessionScopeRefusal(scope, env)) ?? only.map((name) => sessionNameRefusal(name.split('/').at(-1), env)).find(Boolean);
  if (refused) throw new Error(refused);
  const wanted = scope ? (only.length ? only : listedNames(scope, names)).map((name) => ({ project: scope.project, config: scope.config, name })) : findNames(only, names);
  const listed = wanted.map((one) => sessionScopeRefusal(one, env) ?? sessionNameRefusal(one.name, env)).find(Boolean);
  if (listed) throw new Error(listed);
  if (!wanted.length) throw new Error(`SECRET_SET_UNKNOWN ${scope ? `${scope.project}/${scope.config}` : ''} lists no name in ${SECRET_NAMES_FILE}; look a name up with: node scripts/op.mjs find <word>`);
  return readNames(wanted, names, { env });
}

// The whole environment `run` starts its command with: the inherited one with the read names, for a session filtered as
// a whole (lib/session-guard.mjs sessionChildEnv). Returns the environment and the withheld names, never a value.
export function runEnv({ base = process.env, secrets, governed }) {
  const merged = { ...base, ...secrets };
  return governed ? { env: merged, withheld: [] } : sessionChildEnv(merged);
}

// The values of several names of one set, for a script that reads them itself instead of standing behind `run`:
// { NAME: value }, returned and never printed. All come from 1Password in one read; one name that cannot be read
// fails the whole call.
export async function secretValues({ project, config }, wanted, { env = process.env, names = loadSecretNames({ root: ROOT }), readNames = readListed } = {}) {
  return wanted.length ? runSecrets({ project, config }, names, { env, only: wanted, readNames }) : {};
}

// One value and where it came from, on the same rules.
export async function secretValue({ project, config, name }, options = {}) {
  const names = options.names ?? loadSecretNames({ root: ROOT });
  const values = await secretValues({ project, config }, [name], { ...options, names });
  return { value: values[name], source: placeOf({ project, config, name }, names).label };
}
// The former name, until every host runs the redaction hook that calls connectValues.
export { secretValue as dopplerSecret };

// The values of these names as far as the Connect server of this host answers: { NAME: value }. For the redaction hook,
// which runs after most tool calls: a name Connect does not answer is missing, and the 1Password account is never asked.
export async function connectValues(scope, wanted, { env = process.env, names = loadSecretNames({ root: ROOT }) } = {}) {
  if (sessionScopeRefusal(scope, env)) return {};
  const listed = new Set(listedNames(scope, names));
  const places = wanted.filter((name) => listed.has(name) && !sessionNameRefusal(name, env)).map((name) => [name, placeOf({ ...scope, name }, names).reference]);
  const { values } = await (await import('./lib/op-access.mjs')).opReadMany('', places.map(([, reference]) => reference), { env, connectOnly: true });
  return Object.fromEntries(places.filter(([, reference]) => values.has(reference)).map(([name, reference]) => [name, values.get(reference)]));
}

// The workspace leaves its list of names on this host for the product repositories, which carry the reader but no list.
// Only the primary checkout does: it stays on main, while a linked worktree may hold an older list.
export function shareSecretNames({ root = ROOT, target = HOST_NAMES_FILE, env = process.env } = {}) {
  const own = join(root, SECRET_NAMES_FILE);
  if (env.GITHUB_ACTIONS === 'true' || !existsSync(own) || !statSync(join(root, '.git'), { throwIfNoEntry: false })?.isDirectory()) return false;
  const text = readFileSync(own, 'utf8');
  if (existsSync(target) && readFileSync(target, 'utf8') === text) return false;
  writeAtomic(target, text);
  return true;
}

// This device's 1Password token, by its store and name; it is not proven here, the first read does that.
async function opAccess(env) {
  try { return await (await import('./lib/op-access.mjs')).resolveOpToken({ env }); } catch (error) { return { token: '', reason: error.message.split('\n')[0] }; }
}

// `run --only A,B`: the names the command needs; none means the whole set. A name that means different values in different
// sets is written with its set: kombify-io/prd_gateway/NAME.
export function askedNames(argv) {
  const asked = argv.flatMap((arg, index) => (arg === '--only' ? (argv[index + 1] ?? '').split(',') : [])).map((name) => name.trim()).filter(Boolean);
  if (argv.includes('--only') && !asked.length) throw new Error('--only takes names: --only NAME,NAME');
  const wrong = asked.find((name) => !/^(?:[a-z0-9_-]+\/){0,2}[A-Z][A-Z0-9_]*$/.test(name));
  if (wrong) throw new Error(`--only takes names in capitals, not ${wrong.slice(0, 40)}`);
  return [...new Set(asked)];
}

// Private modules this repository's go.mod requires (none outside a Go repository).
export function privateGoModules(goMod) {
  // Comments and the repository's own module line name nothing to fetch.
  const requires = goMod.split('\n').map(line => line.replace(/\/\/.*$/, '')).filter(line => !/^\s*module\s/.test(line)).join('\n');
  return [...new Set([...requires.matchAll(/github\.com\/KombiverseLabs\/([A-Za-z0-9_.-]+)/g)].map(match => match[1]))].sort();
}

// A cloud session reaches a private module only when its repository is
// attached to the session; probe each instead of reporting Go ready.
function unreachableGoModules(env, cwd = process.cwd()) {
  if (env.CLAUDE_CODE_REMOTE !== 'true' || !existsSync(join(cwd, 'go.mod'))) return [];
  return privateGoModules(readFileSync(join(cwd, 'go.mod'), 'utf8')).filter(repo => spawnSync('git',
    ['ls-remote', '--exit-code', `https://github.com/KombiverseLabs/${repo}`, 'HEAD'],
    { encoding: 'utf8', timeout: 30000, env: { ...env, GIT_TERMINAL_PROMPT: '0' } }).status !== 0);
}

function configureGo({ required = false, env = process.env, check = false } = {}) {
  const go = spawnSync('go', check ? ['env', 'GOPRIVATE', 'GONOSUMDB'] : ['env', '-w', `GOPRIVATE=${PRIVATE_GO}`, `GONOSUMDB=${PRIVATE_GO}`], { encoding: 'utf8', env });
  const drift = check && !go.error && go.status === 0 && go.stdout.trim().split(/\r?\n/).some(value => value !== PRIVATE_GO);
  const missing = go.error || go.status !== 0 ? [] : unreachableGoModules(env);
  const status = go.error ? 'pending' : go.status !== 0 ? 'failed' : missing.length || drift ? 'pending' : 'ready';
  console.log(`KOMBIFY_BOOTSTRAP_CAPABILITY ${JSON.stringify({ name: 'go', required, status, errorCode: go.error?.code ?? (missing.length ? 'private_module_not_attached' : undefined), ...(missing.length ? { attach: missing.map(repo => `KombiverseLabs/${repo}`) } : {}) })}`);
  if (go.error) return required ? `Go is required by the selected task (${go.error.code ?? 'unavailable'})` : null;
  if (go.status !== 0) return required ? `go env${check ? '' : ' -w'} failed for the selected Go task` : null;
  if (drift) return 'Go private module configuration needs repair: node scripts/kombify-bootstrap.mjs';
  return missing.length && required ? `private Go modules are not attached to this cloud session: add_repo ${missing.map(repo => `KombiverseLabs/${repo}`).join(', ')}` : null;
}

function configureNpm(env, { check = false } = {}) {
  const path = env.NPM_CONFIG_USERCONFIG || join(homedir(), '.npmrc');
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const next = mergeNpmrc(current);
  if (next !== current) {
    if (check) return 'npm scope configuration needs repair: node scripts/kombify-bootstrap.mjs';
    writeFileSync(path, next, { mode: 0o600 });
  }
}

// `replace` takes `extraEnv` as the whole environment (run builds and filters it itself, runEnv); otherwise it is
// merged over the inherited one.
function runWith(cmd, extraEnv, { replace = false } = {}) {
  if (!cmd.length) throw new Error('usage: kombify-bootstrap.mjs run|packages -- <command...>');
  const env = replace ? { ...extraEnv } : { ...process.env, ...extraEnv };
  // The proxy switch was only for this script's own fetch; the command keeps the caller's setting.
  if (env.KOMBIFY_BOOTSTRAP_PROXY) delete env.NODE_USE_ENV_PROXY;
  delete env.KOMBIFY_BOOTSTRAP_PROXY;
  const result = spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit', cwd: process.cwd(), env });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export function vendoredPackages(root = ROOT) {
  try { return readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8').includes('# kombify-vendor:start'); } catch { return false; }
}

function installCommand() {
  const viaMise = existsSync(join(ROOT, 'mise.toml')) && spawnSync('mise', ['--version']).status === 0;
  return viaMise ? ['mise', 'exec', '--', 'pnpm', 'install', '--frozen-lockfile'] : ['pnpm', 'install', '--frozen-lockfile'];
}

// Agent Home for `context` and the bootstrap. A Claude cloud session uses the
// checkout it holds as it is and never the App: no clone that is bound to fail and no
// 1Password read; the kombify-up CI canary does the same. Elsewhere an explicit install
// (appKey) fetches through the App (one key read) and installs the six-hourly refresh
// timer; a hook only inspects the checkout.
export async function agentHomeContext({ install, env = process.env, appKey = false, options = {}, prepare = prepareAgentHome, timer = installRefreshTimer } = {}) {
  if (!install) return prepare({ ...options, install: false });
  if (cloudSession(env)) {
    const context = prepare({ ...options, install: true, refresh: false });
    return context.code === 'agent_home_app_read_withheld' ? { ...context, reason: `this cloud session holds no ${AGENT_HOME_REPO} checkout; the workspace AGENTS.md and CONSTITUTION.md carry it` } : context;
  }
  const context = prepare({ ...options, install: true, refresh: appKey, appRead: appKey });
  // One timer per host, for the default home only and never from CI.
  if (!appKey || options.home || env.GITHUB_ACTIONS === 'true') return context;
  let refreshTimer;
  try { refreshTimer = await timer({ env }); } catch (error) { refreshTimer = { status: 'pending', reason: `timer not written (${error.code ?? error.message})` }; }
  return { ...context, refreshTimer };
}

export async function main(argv, env = process.env) {
  if (argv[0] === '--personal-app') return personalAppOperation(argv.slice(1));
  if (env.KOMBIFY_BOOTSTRAP_SKIP === '1') {
    if (['run', 'packages'].includes(argv[0])) {
      console.error(`KOMBIFY_BOOTSTRAP_ERROR KOMBIFY_BOOTSTRAP_SKIP=1 cannot skip the ${argv[0]} command`);
      return 1;
    }
    return 0;
  }
  const sep = argv.indexOf('--');
  const [command] = argv;
  const cmd = sep >= 0 ? argv.slice(sep + 1) : [];
  const own = sep >= 0 ? argv.slice(0, sep) : argv;
  const check = own.includes('--check');
  if (check && (own.includes('--install') || own.includes('--hook') || ['run', 'packages', 'rules'].includes(command))) throw new Error('--check cannot be combined with an installing or executing command');
  const scope = resolveScope({ argv: own });
  const option = (flag) => { const index = own.indexOf(flag); return index >= 0 ? own[index + 1] : undefined; };
  const personalContext = (install) => agentHomeContext({ install, env, appKey: appKeyAllowed(own, env), options: { home: option('--home'), checkout: option('--agent-home'), agents: option('--agents'), device: option('--device') } });

  const staffMcp = install => prepareStaffMcp({ root: ROOT, host: option('--mcp-host'), surface: option('--mcp-surface') ?? 'connect', checkout: option('--plugins-source'), install: install && !own.includes('--hook'), inspectOnly: check, env });
  if (command === 'mcp') {
    const capability = await staffMcp(own.includes('--install'));
    console.log(`KOMBIFY_BOOTSTRAP_CAPABILITY ${JSON.stringify({ name: 'staff-mcp', ...capability })}`);
    return ['ready', 'not-required'].includes(capability.status) ? 0 : 1;
  }
  const reportContext = ({ refreshTimer, ...context }) => {
    console.log(`KOMBIFY_BOOTSTRAP_CAPABILITY ${JSON.stringify({ name: 'personal-context', ...context })}`);
    if (refreshTimer) console.log(`KOMBIFY_BOOTSTRAP_CAPABILITY ${JSON.stringify({ name: 'agent-home-refresh-timer', ...refreshTimer })}`);
    return context;
  };
  if (command === 'context') {
    const context = reportContext(await personalContext(!own.includes('--check')));
    return context.status === 'ready' ? 0 : 1;
  }
  if (command === 'run') {
    const only = askedNames(own);
    if (!scope && !only.length) throw new Error('name what the command needs: --only NAME,NAME, or a set: --project P --config C (names: node scripts/op.mjs find <word>)');
    const secrets = await runSecrets(only.length && scope?.from !== 'flags' ? null : scope, loadSecretNames({ root: ROOT }), { env, only });
    const child = runEnv({ secrets, governed: governedWorkflow(env) });
    if (child.withheld.length) console.error(`KOMBIFY_SESSION_WITHHELD ${child.withheld.join(',')}: system, owner or provider database logins and their copies are not handed to a session command (SECRETS-ACCESS-STANDARD.md §5)`);
    return runWith(cmd, child.env, { replace: true });
  }
  if (command === 'rules') {
    printOwnerRules(appKeyAllowed(own, env));
    return 0;
  }
  if (command === 'skills') {
    printSkillRoutes({ compact: own.includes('--compact'), appKey: appKeyAllowed(own, env) });
    return 0;
  }
  if (command === 'agent-home-refresh') {
    if (!appKeyAllowed(own, env)) {
      console.log('KOMBIFY_AGENT_HOME_REFRESH refused: never in a hook or a Claude cloud session (SECRETS-ACCESS-STANDARD.md §2)');
      return 1;
    }
    if (own.includes('--probe')) {
      const probed = await probeRefreshEnvironment({ env });
      console.log(`KOMBIFY_AGENT_HOME_REFRESH_PROBE ${JSON.stringify(probed)}`);
      return probed.ok ? 0 : 1;
    }
    const result = refreshAgentHome({ home: option('--home') });
    console.log(`KOMBIFY_AGENT_HOME_REFRESH ${JSON.stringify({ ok: result.ok, status: result.context?.status, code: result.context?.code, revision: result.context?.revision, written: result.written, reason: result.reason || undefined })}`);
    return result.ok ? 0 : 1;
  }
  if (command === 'packages') {
    configureNpm(env);
    // A token already in the environment decides first.
    const pkg = env.NODE_AUTH_TOKEN || (await secretValue(PACKAGES_SECRET, { env })).value;
    // A session's packages command gets the same filter as run; a governed workflow keeps the whole environment.
    if (governedWorkflow(env)) return runWith(cmd, { NODE_AUTH_TOKEN: pkg });
    return runWith(cmd, sessionChildEnv({ ...process.env, NODE_AUTH_TOKEN: pkg }).env, { replace: true });
  }

  const hook = own.includes('--hook');
  const gaps = [];
  const goGap = configureGo({ required: own.includes('--require-go'), env, check });
  if (goGap) gaps.push(`go: ${goGap}`);
  const npmGap = configureNpm(env, { check });
  if (npmGap) gaps.push(`npm: ${npmGap}`);
  if (!check) shareSecretNames();
  const { token, source, reason } = ['ci', 'cloud'].includes(hostType(env)) ? { source: hostType(env) === 'ci' ? 'repository-secrets' : 'none(cloud-session)' } : await opAccess(env);
  if (reason) gaps.push(`1password: ${reason}`);
  if (own.includes('--install') && existsSync(join(ROOT, 'package.json'))) {
    // Vendored private packages install with no token.
    if (vendoredPackages()) {
      console.log(`KOMBIFY_BOOTSTRAP_INSTALL ${ROOT} packages=vendored`);
      const status = runWith(installCommand(), {});
      if (status !== 0) gaps.push(`install: exited ${status}`);
    } else if (!gaps.length) {
      console.log(`KOMBIFY_BOOTSTRAP_INSTALL ${ROOT}`);
      const status = await main(['packages', '--', ...installCommand()], env);
      if (status !== 0) gaps.push(`install: exited ${status}`);
    }
  }
  const context = reportContext(env.GITHUB_ACTIONS === 'true' ? { status: 'not-required', source: 'github-actions' } : await personalContext(own.includes('--install')));
  if (context.status === 'failed') gaps.push(`personal-context: ${context.code}`);
  const mcp = own.includes('--install') ? await staffMcp(true) : { status: 'not-requested' };
  if (own.includes('--install')) console.log(`KOMBIFY_BOOTSTRAP_CAPABILITY ${JSON.stringify({ name: 'staff-mcp', ...mcp })}`);
  const pending = context.status === 'pending' || mcp.status === 'pending';
  for (const gap of gaps) console.log(`KOMBIFY_BOOTSTRAP_GAP ${gap}`);
  if (!gaps.length) console.log(`KOMBIFY_BOOTSTRAP_${pending ? 'PENDING' : 'OK'} secrets=${token ? `1password(${source})` : source ?? 'missing'} set=${scope ? `${scope.project}/${scope.config}` : 'none'} goprivate=${PRIVATE_GO}`);
  if (hook) {
    const rel = 'scripts/kombify-bootstrap.mjs';
    console.log(`Install: node ${rel} --install. Company values for a command: node ${rel} run --only NAME,NAME -- <cmd>, all from 1Password (SECRETS-ACCESS-STANDARD.md). Package token for a command: node ${rel} packages -- <cmd>. A missing NODE_AUTH_TOKEN is never a blocker.`);
    // In a cloud session of the workspace, kombify-up prints them right after
    // its agent-home step installs Agent Home; SessionStart hooks run side by
    // side, so this hook would race that install.
    if (!(env.CLAUDE_CODE_REMOTE === 'true' && existsSync(join(ROOT, 'scripts', 'kombify-up.mjs')))) printOwnerRules(false);
  }
  return (gaps.length || pending) && !hook ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Node's fetch honours HTTPS_PROXY only with NODE_USE_ENV_PROXY (cloud sessions).
  if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY) {
    const child = spawnSync(process.execPath, ['--disable-warning=UNDICI-EHPA', ...process.argv.slice(1)], { stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1', KOMBIFY_BOOTSTRAP_PROXY: '1' } });
    process.exit(child.status ?? 1);
  }
  // Everything a hook command starts inherits hook mode, so no child reads the App key.
  const args = process.argv.slice(2);
  if (hookMode(args.includes('--') ? args.slice(0, args.indexOf('--')) : args)) process.env.KOMBIFY_BOOTSTRAP_HOOK = '1';
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => { console.error(`KOMBIFY_BOOTSTRAP_ERROR ${error.message}`); process.exit(process.argv.includes('--hook') ? 0 : 1); },
  );
}
