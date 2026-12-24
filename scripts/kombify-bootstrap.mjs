#!/usr/bin/env node
// The one development bootstrap of every Kombify repository
// (SECRETS-ACCESS-STANDARD.md §6c, DEVELOPMENT-ENVIRONMENT-STANDARD.md §2). Canonical in
// kombify-workspace; repo-context-sync.mjs projects it unchanged into each
// repository as scripts/kombify-bootstrap.mjs. It sets up, in any environment,
// what a session needs to install, build, test and run the repository:
//
// - Go: private github.com/KombiverseLabs/* modules (GOPRIVATE, GONOSUMDB).
// - npm: the @kombiverselabs/@kombify scopes in the user npmrc, reading
//   ${NODE_AUTH_TOKEN} (pnpm >= 11.5.3 ignores a project .npmrc token).
// - Doppler: access to the repository's own scope from .kombify/secrets.json
//   or doppler.yaml, along the routes of this environment
//   (lib/doppler-routes.mjs), each token proven before use so a dead one
//   falls through to the next:
//     1. DOPPLER_TOKEN already set (dev container from the host, a governed
//        workflow's parent `run`; a session `run` never hands it on);
//     2. the Doppler CLI signed in on this host (accelerator, never required);
//     3. GitHub Actions: none; CI uses OIDC or its repository secrets (§4);
//     4. a device: the device token in the OS credential store;
//     5. a Claude cloud session holds no secret store (§6b); a credential for
//        api.doppler.com that its proxy injects is used where one exists;
//     6. an interactive terminal with the Doppler CLI: `doppler login`.
//   KOMBIFY_DOPPLER_DISABLE=cli,device (any route names) switches routes off.
//   Per name, beside these routes: a name with an active `serves` entry in
//   internal/standards-enforcement/op-secret-registry.json is read from
//   1Password instead (dopplerSecret, `run`, the package token), never from
//   both and never from Doppler when 1Password fails (lib/doppler-routes.mjs).
// - Package token: NODE_AUTH_TOKEN when set; else Doppler kombify-io/prd_gateway
//   GITHUB_PACKAGES_READ_TOKEN through the access above. It reaches only the
//   install command and is never written to disk.
//
//   node scripts/kombify-bootstrap.mjs            # set up + verify, exit 1 on a gap
//   node scripts/kombify-bootstrap.mjs --hook     # same, never fails, no interactive login
//   node scripts/kombify-bootstrap.mjs --check    # inspect without configuration writes or credential renewal
//   node scripts/kombify-bootstrap.mjs --install  # also pnpm install --frozen-lockfile
//                                                 # (no token at all where packages are vendored, §6d)
//   node scripts/kombify-bootstrap.mjs run -- <cmd...>   # cmd with the repo's Doppler secrets
//   node scripts/kombify-bootstrap.mjs doppler-routes [--repair] [--json]
//                                                 # the routes of this host; --repair mints or
//                                                 # renews this device's token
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
//   sessions never read the App key (1Password, SECRETS-ACCESS-STANDARD.md §5);
//   the explicit `context`, `rules`, `skills` and `agent-home-refresh` may, and
//   an explicit `context` on Linux installs the systemd user timer that runs
//   `agent-home-refresh` every six hours. A Claude cloud session
//   uses the Agent Home checkout it holds as it is; without one the workspace
//   AGENTS.md and CONSTITUTION.md carry the session.
//   flags: --project P --config C override the repository scope.
//
// - Session-refused system logins (lib/doppler-routes.mjs, SECRETS-ACCESS-STANDARD.md §6j): outside a
//   governed workflow `run` refuses a listed scope (kombify-io *_admin_core, kombify-systems/prd_database),
//   also as a --project/--config override. Its command's whole environment, inherited names included, holds
//   no system, owner or provider-superuser login name, no alias carrying one of their values and no DOPPLER_*
//   credential (run's own token included): a command that needs Doppler resolves its own route through
//   dopplerSecret, which refuses those scopes and names. A tripwire, not a proof.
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
import { DOPPLER_API, REQUIRED_ROUTES, SESSION_RESERVED_NAMES, cloudOriginals, deviceTokenState, disabledRoutes, dopplerCredentialName, governedWorkflow, hostType, loadSecretRoutes, probeToken, readDeviceToken, readRoutedSecret, refusedNames, renewDeviceToken, routedNames, scopeRoutes, secretRoute, sessionChildEnv, sessionNameRefusal, sessionRefusedName, sessionScopeRefusal } from './lib/doppler-routes.mjs';

const SELF = fileURLToPath(import.meta.url);
export const ROOT = resolve(dirname(SELF), '..');
export { DOPPLER_API };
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

// Repository scope: flags, then .kombify/secrets.json, then doppler.yaml.
export function resolveScope({ root = ROOT, argv = [], read = (p) => (existsSync(p) ? readFileSync(p, 'utf8') : null) } = {}) {
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  if (flag('--project') && flag('--config')) return { project: flag('--project'), config: flag('--config'), from: 'flags' };
  const marker = read(join(root, '.kombify', 'secrets.json'));
  if (marker) {
    const token = JSON.parse(marker).one_token ?? {};
    if (token.doppler_project && token.doppler_config) {
      return { project: token.doppler_project, config: token.doppler_config, from: '.kombify/secrets.json' };
    }
  }
  const yaml = read(join(root, 'doppler.yaml'));
  if (yaml) {
    const project = yaml.match(/^\s*project:\s*["']?([\w.-]+)/m)?.[1];
    const config = yaml.match(/^\s*config:\s*["']?([\w.-]+)/m)?.[1];
    if (project && config) return { project, config, from: 'doppler.yaml' };
  }
  return null;
}

function cliToken(root) {
  const result = spawnSync('doppler', ['configure', 'get', 'token', '--plain', '--scope', root], { encoding: 'utf8' });
  if (result.error) return { missing: true };
  const token = result.status === 0 ? result.stdout.trim() : '';
  return token ? { token } : {};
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
// is never read in a hook or a loop (SECRETS-ACCESS-STANDARD.md §5, 1,000 requests a day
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

function printSkillRoutes({ compact = false, appKey = false } = {}) {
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

// Finds this host's Doppler access along its routes (header and
// lib/doppler-routes.mjs). `validate` proves each token at GET /me first, so a
// dead CLI login or device token falls through to the next route. The cloud
// network route has no token value (`token: ''`, the proxy authenticates);
// only callers that pass `requireToken: false` take it, the others (the Doppler
// CLI, kombify-up) need a value. `readOnly` never starts an interactive login.
export async function resolveDoppler({ env = process.env, root = ROOT, interactive = false, readOnly = false, validate = false, requireToken = true, cli = cliToken, device = readDeviceToken, probe = probeToken } = {}) {
  const off = disabledRoutes(env);
  const notes = [];
  const usable = async (route, value) => {
    if (!validate) return true;
    const status = await probe(value);
    if (status === 200) return true;
    notes.push(`${route} rejected (${typeof status === 'number' ? `HTTP ${status}` : status})`);
    return false;
  };
  const explicit = env.DOPPLER_TOKEN;
  const remote = hostType(env) === 'cloud';
  // In a Claude cloud session DOPPLER_TOKEN is the placeholder of the
  // environment's api.doppler.com credential, which the proxy swaps for the
  // value: the network route, proven like any token so a dead one falls through.
  if (explicit && remote && !off.has('network') && await usable('network', explicit)) return { source: 'network', token: explicit };
  if (explicit && !remote && !off.has('env') && await usable('env', explicit)) return { source: 'env', token: explicit };
  const fromCli = off.has('cli') || remote ? { disabled: true } : cli(root);
  const cliValue = fromCli.token;
  if (cliValue && await usable('cli', cliValue)) return { source: 'cli', token: cliValue };
  if (env.GITHUB_ACTIONS === 'true') {
    return { source: 'github-actions', skipped: 'GitHub Actions uses OIDC or its repository secrets, not a session route (SECRETS-ACCESS-STANDARD.md §4); pass DOPPLER_TOKEN explicitly for an operator-only job' };
  }
  if (!remote && !off.has('device')) {
    const stored = device();
    const deviceValue = stored.token;
    if (deviceValue && await usable('device', deviceValue)) return { source: 'device', token: deviceValue };
    if (!deviceValue) notes.push(`no device token in ${stored.store}`);
  }
  if (remote && !explicit && !off.has('network') && !requireToken) {
    const status = await probe('');
    if (status === 200) return { source: 'network', token: '' };
    notes.push(`no api.doppler.com credential in this environment (HTTP ${status})`);
  }
  if (!readOnly && interactive && !fromCli.missing && !off.has('cli')) {
    spawnSync('doppler', ['login', '--scope', root], { stdio: 'inherit' });
    const after = cli(root);
    if (after.token) return { source: 'cli', token: after.token };
  }
  const repair = remote
    ? 'a Claude cloud session holds no secret store (SECRETS-ACCESS-STANDARD.md §6b). Tracker, GitHub, pull request pictures and the kombify connector need none; ask nobody for a Doppler credential, run a step that reads a secret on a kombify host'
    : '`node scripts/kombify-bootstrap.mjs doppler-routes --repair` mints this device\'s token through a signed-in Doppler CLI or a DOPPLER_TOKEN';
  return { gap: `no Doppler route ready${notes.length ? ` (${notes.join('; ')})` : ''}: ${repair}` };
}

// Every route of this host with its state, for `doppler-routes`, the session
// check and the daily credential health. `repair` mints or renews the device token.
export async function checkRoutes({ env = process.env, root = ROOT, repair = false, cli = cliToken, probe = probeToken, deviceState = deviceTokenState, renew = renewDeviceToken } = {}) {
  const host = hostType(env);
  const required = REQUIRED_ROUTES[host] ?? [];
  const off = disabledRoutes(env);
  const routes = [];
  const item = (route, status, detail) => routes.push({ route, role: required.includes(route) ? 'required' : 'accelerator', status: off.has(route) ? 'disabled' : status, detail });
  const http = (status) => (typeof status === 'number' ? `HTTP ${status}` : status);
  if (host === 'ci') return { host, required, routes, ready: true };
  if (host === 'device') {
    const fromCli = cli(root);
    const cliValue = fromCli.token;
    const cliStatus = cliValue ? await probe(cliValue) : null;
    item('cli', cliStatus === 200 ? 'ready' : cliValue ? 'rejected' : 'missing', cliStatus === 200 ? 'signed-in Doppler CLI' : cliValue ? `CLI login rejected (${http(cliStatus)}); doppler login renews it` : fromCli.missing ? 'Doppler CLI not installed' : 'Doppler CLI not signed in');
    let state = await deviceState();
    if (repair && state.status !== 'ready') {
      // The expiring token mints its own successor; a missing or dead one needs the CLI login.
      const mintWith = state.status === 'expiring' ? state.token : cliStatus === 200 ? cliValue : env.DOPPLER_TOKEN;
      try {
        const renewed = await renew({ mintWith });
        state = { status: 'repaired', detail: `${renewed.name} stored in ${renewed.store}, expires ${renewed.expiresAt}${renewed.revoked.length ? `; ${renewed.revoked.join(', ')}` : ''}` };
      } catch (error) {
        state = { ...state, detail: `${state.status}${state.name ? ` ${state.name}` : ''}; renewal failed: ${error.message}` };
      }
    }
    const days = Number.isInteger(state.daysLeft) ? `, ${state.daysLeft} days left` : '';
    item('device', state.status, state.detail && state.status !== 'rejected' ? state.detail : state.status === 'missing'
      ? `no device token in ${state.store}; repair: node scripts/kombify-bootstrap.mjs doppler-routes --repair`
      : `${state.name} in ${state.store}${days}${state.status === 'rejected' ? ` rejected (${state.detail})` : ''}`);
  }
  if (host === 'cloud') {
    const placeholder = env.DOPPLER_TOKEN ?? '';
    const status = await probe(placeholder);
    item('network', status === 200 ? 'ready' : placeholder ? 'rejected' : 'missing', status === 200
      ? 'the environment\'s api.doppler.com credential (DOPPLER_TOKEN placeholder, swapped by the proxy)'
      : placeholder ? `the environment's api.doppler.com credential is rejected (${http(status)}); a cloud session needs none (SECRETS-ACCESS-STANDARD.md §6b)` : 'the environment has no api.doppler.com credential (no DOPPLER_TOKEN placeholder)');
  }
  // The per-name 1Password route: reported, never required for Doppler readiness; without an active entry no line.
  try {
    // Per name: an invalid entry is reported with its name and leaves the other names' routes as they are.
    const names = routedNames(loadSecretRoutes({ root }));
    for (const entry of names.filter((n) => n.route === 'invalid')) routes.push({ route: '1password', role: 'per-name', status: 'failed', detail: entry.problem });
    const active = names.filter((n) => n.route === '1password');
    if (active.length) {
      const { resolveOpToken } = await import('./lib/op-access.mjs');
      const access = await resolveOpToken({ env });
      routes.push({ route: '1password', role: 'per-name', status: access.token ? 'ready' : 'missing', detail: `${active.length} name(s) served from 1Password (${active.map((entry) => entry.label).join(', ')}); token ${access.token ? `from ${access.source}` : `missing: ${access.reason}`}` });
    }
  } catch (error) {
    routes.push({ route: '1password', role: 'per-name', status: 'failed', detail: error.message.split('\n')[0] });
  }
  const usable = new Set(['ready', 'repaired', 'expiring']);
  const ready = required.every((route) => routes.some((r) => r.route === route && usable.has(r.status)));
  return { host, required, routes, ready };
}

async function doppler(path, token, fetchImpl = fetch) {
  const response = await fetchImpl(`${DOPPLER_API}${path}`, {
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  let body = null;
  try { body = await response.json(); } catch { /* status decides */ }
  return { status: response.status, body };
}

export async function verifyScope(token, scope, fetchImpl = fetch) {
  const q = new URLSearchParams({ project: scope.project, config: scope.config });
  const { status } = await doppler(`/configs/config?${q}`, token, fetchImpl);
  return status === 200 ? null : `Doppler answered HTTP ${status} for ${scope.project}/${scope.config}; this identity lacks access to the repository scope`;
}

// The Doppler secrets of one config for `run`. Without a moved name it is one download of the whole config. With
// one, Doppler is never asked for that name's value: first the names-only list (GET /configs/config/secrets/names,
// documented to return `names` and no value), then downloads restricted to the other names through the download's
// `secrets` filter ("Comma-delimited list of secrets to include in the download"), in batches that keep the URL
// short. A moved name in an answer is refused, never passed on; there is no fallback to a full download.
// `refused` (name -> message, lib/doppler-routes.mjs refusedNames) holds the names with a broken registry entry:
// the names-only list is read, and the command does not start when it contains one of them; nothing is downloaded.
const DOWNLOAD_QUERY_LIMIT = 4_000;
export async function configSecrets(token, scope, { moved = [], refused = new Map(), fetchImpl = fetch } = {}) {
  const base = { project: scope.project, config: scope.config, format: 'json' };
  const download = async (extra = {}) => {
    const q = new URLSearchParams({ ...base, ...extra });
    const { status, body } = await doppler(`/configs/config/secrets/download?${q}`, token, fetchImpl);
    if (status !== 200 || !body || typeof body !== 'object') throw new Error(`Doppler answered HTTP ${status} for ${scope.project}/${scope.config}`);
    return body;
  };
  if (!moved.length && !refused.size) return download();
  const listed = await doppler(`/configs/config/secrets/names?${new URLSearchParams({ project: scope.project, config: scope.config })}`, token, fetchImpl);
  if (listed.status !== 200 || !Array.isArray(listed.body?.names)) throw new Error(`Doppler answered HTTP ${listed.status} for the names of ${scope.project}/${scope.config}; with a moved or refused name (${[...moved, ...refused.keys()].join(', ')}) it is not downloaded as a whole`);
  const blocked = listed.body.names.filter((name) => refused.has(name));
  if (blocked.length) throw new Error(`${blocked.map((name) => refused.get(name)).join('; ')}; the command does not start`);
  const keep = listed.body.names.filter((name) => typeof name === 'string' && !moved.includes(name));
  const batches = [];
  for (const name of keep) {
    const last = batches.at(-1);
    if (last && encodeURIComponent([...last, name].join(',')).length <= DOWNLOAD_QUERY_LIMIT) last.push(name);
    else batches.push([name]);
  }
  const secrets = {};
  for (const batch of batches) Object.assign(secrets, await download({ secrets: batch.join(',') }));
  // A name the names-only list omitted can still come back from the download: a moved or a refused name in any
  // answer stops the command, so neither is ever passed on from Doppler.
  const leaked = [...moved, ...refused.keys()].filter((name) => Object.hasOwn(secrets, name));
  if (leaked.length) throw new Error(`Doppler returned the moved or refused name(s) ${leaked.join(', ')} of ${scope.project}/${scope.config} against the download filter; the command does not start`);
  return secrets;
}

// The environment `run` hands its command: the config from Doppler without its routed names, each routed name
// from 1Password alone, and KOMBIFY_SECRET_ROUTES naming them. Refuses on any broken entry the config touches.
// Outside a governed workflow a system, owner or provider-superuser login name of the config never reaches the
// command (lib/doppler-routes.mjs sessionRefusedName), nor does a name carrying one of their values or a Doppler
// credential variable of the config: they are dropped and returned by name in `withheld`, apart from the values.
// `aliasOf` answers whether a value belonged to a dropped login, so the final filter of the merged environment
// (runEnv) also catches an inherited copy; it never hands the value out. The reserved diagnostic name
// (SESSION_RESERVED_NAMES) is removed from the config in every caller, so a downloaded value cannot pose as it.
export async function runSecrets(token, scope, routes, { env = process.env, fetchImpl = fetch, readRouted = readRoutedSecret } = {}) {
  const refusedScope = sessionScopeRefusal(scope, env);
  if (refusedScope) throw new Error(refusedScope);
  const governed = governedWorkflow(env);
  const active = scopeRoutes(scope, routes);
  const originals = await cloudOriginals(scope, active, { env });
  const routed = active.filter((entry) => !originals.includes(entry.name));
  const downloaded = await configSecrets(token, scope, { moved: routed.map((entry) => entry.name), refused: refusedNames(scope, routes), fetchImpl });
  const absent = originals.filter((name) => !downloaded[name]);
  if (absent.length) throw new Error(`${absent.join(', ')} of ${scope.project}/${scope.config}: no 1Password route in this cloud session and no Doppler original; the command does not start`);
  for (const name of SESSION_RESERVED_NAMES) delete downloaded[name];
  // A routed login name is not read from 1Password at all in a session.
  for (const entry of routed) if (governed || !sessionRefusedName(entry.name)) downloaded[entry.name] = (await readRouted({ ...scope, name: entry.name }, entry, { env })).value;
  const unread = governed ? [] : routed.filter((entry) => sessionRefusedName(entry.name)).map((entry) => entry.name);
  let secrets = downloaded;
  let withheld = unread;
  let aliasOf = () => false;
  if (!governed) {
    const filtered = sessionChildEnv(downloaded);
    const dropped = new Set(Object.entries(downloaded).filter(([name]) => filtered.logins.includes(name) || filtered.doppler.includes(name)).map(([, value]) => value));
    secrets = filtered.env;
    withheld = [...new Set([...unread, ...filtered.logins, ...filtered.doppler])].sort();
    aliasOf = (value) => dropped.has(value);
  }
  const served = routed.filter((entry) => Object.hasOwn(secrets, entry.name));
  if (served.length) secrets.KOMBIFY_SECRET_ROUTES = served.map((entry) => `${entry.name}=${entry.label}`).join(',');
  return { secrets, withheld, aliasOf };
}

// The whole environment `run` starts its command with. A governed workflow gets today's environment: the inherited
// one, the secrets, the Doppler token run resolved (`passOn`) and the scope labels. A session command gets the same
// merge filtered as a whole (lib/doppler-routes.mjs sessionChildEnv): no login name or alias of one, inherited
// ones included; no Doppler credential variable, so neither run's token nor an inherited DOPPLER_TOKEN reaches it
// (a child that needs Doppler resolves its own route through dopplerSecret, which refuses a login scope or name);
// and KOMBIFY_SESSION_WITHHELD set by run alone. Returns the environment and the withheld names, never a value.
export function runEnv({ base = process.env, secrets, withheld = [], aliasOf = () => false, access = {}, scope, governed }) {
  const labels = { DOPPLER_PROJECT: scope.project, DOPPLER_CONFIG: scope.config, KOMBIFY_DOPPLER_ROUTE: access.source };
  if (governed) {
    // The network route has no value to pass on: the command gets the secrets, not DOPPLER_TOKEN.
    const passOn = access.token ? { DOPPLER_TOKEN: access.token } : {};
    return { env: { ...base, ...secrets, ...passOn, ...labels }, withheld: [] };
  }
  const filtered = sessionChildEnv({ ...base, ...secrets, ...labels }, { aliasOf });
  const all = [...new Set([...withheld, ...filtered.logins, ...filtered.doppler])].sort();
  // Only login names and aliases go into the diagnostic the command sees; the Doppler variables are always removed.
  const logins = [...new Set([...withheld.filter((name) => !dopplerCredentialName(name)), ...filtered.logins])].sort();
  if (logins.length) filtered.env.KOMBIFY_SESSION_WITHHELD = logins.join(',');
  return { env: filtered.env, withheld: all };
}

// One secret through this host's routes, for a script that needs a single value
// outside `run` (pg-egress.mjs). The value is returned, never printed. A name
// with an active `serves` entry in the 1Password registry is read from
// 1Password alone (lib/doppler-routes.mjs "Per-name 1Password route"): no
// Doppler route is resolved for it, and a failed read is refused, never
// answered from Doppler. Only a cloud session without any 1Password route reads
// the declared Doppler original (cloudOriginals).
// Outside a governed workflow a session-refused scope or login name (lib/doppler-routes.mjs) refuses before any route.
export async function dopplerSecret({ project, config, name }, { env = process.env, interactive = false, resolve = resolveDoppler, routes = loadSecretRoutes({ root: ROOT }), readRouted = readRoutedSecret } = {}) {
  const refused = sessionScopeRefusal({ project, config }, env) ?? sessionNameRefusal({ project, config, name }, env);
  if (refused) throw new Error(refused);
  const route = secretRoute({ project, config, name }, routes);
  if (route.route === '1password' && !(await cloudOriginals({ project, config }, [{ name, ...route }], { env })).length) return readRouted({ project, config, name }, route, { env });
  const access = await resolve({ env, validate: true, requireToken: false, interactive });
  if (typeof access.token !== 'string') throw new Error(access.gap ?? access.skipped ?? 'no Doppler route');
  const q = new URLSearchParams({ project, config, name });
  const { status, body } = await doppler(`/configs/config/secret?${q}`, access.token);
  const value = body?.value?.computed ?? body?.value?.raw;
  if (status !== 200 || !value) throw new Error(`Doppler answered HTTP ${status} for ${project}/${config} ${name} through route ${access.source}`);
  return { value, source: access.source };
}

// Several secrets of one config with one Doppler request, for a reader that needs more than one value: the redaction
// hook reads its host names after most tool calls, and one request per name used up the 480 requests a minute that
// all sessions share. Refusals and routes are those of dopplerSecret, name by name; a refused name, a name routed to
// 1Password and a name Doppler does not hold are missing from the answer and are never read anywhere else.
export async function dopplerSecrets({ project, config, names }, { env = process.env, interactive = false, resolve = resolveDoppler, routes = loadSecretRoutes({ root: ROOT }), fetchImpl = fetch } = {}) {
  const refused = sessionScopeRefusal({ project, config }, env);
  if (refused) throw new Error(refused);
  const readable = names.filter((name) => {
    if (sessionNameRefusal({ project, config, name }, env)) return false;
    try { return secretRoute({ project, config, name }, routes).route === 'doppler'; } catch { return false; }
  });
  if (!readable.length) return {};
  const access = await resolve({ env, validate: true, requireToken: false, interactive });
  if (typeof access.token !== 'string') throw new Error(access.gap ?? access.skipped ?? 'no Doppler route');
  const q = new URLSearchParams({ project, config, format: 'json', secrets: readable.join(',') });
  const { status, body } = await doppler(`/configs/config/secrets/download?${q}`, access.token, fetchImpl);
  if (status !== 200 || !body || typeof body !== 'object') throw new Error(`Doppler answered HTTP ${status} for ${readable.length} names of ${project}/${config} through route ${access.source}`);
  return Object.fromEntries(readable.filter((name) => typeof body[name] === 'string' && body[name]).map((name) => [name, body[name]]));
}

async function packagesToken(env, access) {
  if (env.NODE_AUTH_TOKEN) return { source: 'env', token: env.NODE_AUTH_TOKEN };
  const route = secretRoute(PACKAGES_SECRET, loadSecretRoutes({ root: ROOT }));
  if (route.route === '1password') {
    const routed = await readRoutedSecret(PACKAGES_SECRET, route, { env });
    return { source: routed.source, token: routed.value };
  }
  if (!access.token) throw new Error(access.gap ?? access.skipped ?? 'no Doppler access for the package token');
  const q = new URLSearchParams(PACKAGES_SECRET);
  const { status, body } = await doppler(`/configs/config/secret?${q}`, access.token);
  const token = body?.value?.computed;
  if (status !== 200 || !token) throw new Error(`Doppler answered HTTP ${status} for ${PACKAGES_SECRET.project}/${PACKAGES_SECRET.config} ${PACKAGES_SECRET.name}`);
  return { source: `doppler:${PACKAGES_SECRET.project}/${PACKAGES_SECRET.config}`, token };
}

// For `run`, before any route is resolved: a listed scope refuses whether it came from the marker or from a
// --project/--config override, and so does a half override that names one, which would otherwise fall back to
// the marker unnoticed (lib/doppler-routes.mjs, SECRETS-ACCESS-STANDARD.md §6j).
export function runScopeRefusal({ argv = [], scope, env = process.env }) {
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const named = { project: flag('--project') ?? scope?.project, config: flag('--config') ?? scope?.config };
  return (scope && sessionScopeRefusal(scope, env)) ?? sessionScopeRefusal(named, env);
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
    if (!scope) throw new Error('no Doppler scope: add .kombify/secrets.json (secrets-bootstrap-marker.mjs) or pass --project and --config');
    const refusedScope = runScopeRefusal({ argv: own, scope, env });
    if (refusedScope) throw new Error(refusedScope);
    // A routed name of this config comes from 1Password alone: the Doppler download excludes it (runSecrets),
    // and the command starts only when every routed read answered and the config holds no broken name.
    const routes = loadSecretRoutes({ root: ROOT });
    scopeRoutes(scope, routes); // a registry problem of this config refuses before any Doppler route is resolved
    const access = await resolveDoppler({ env, interactive: process.stdin.isTTY, validate: true, requireToken: false });
    if (typeof access.token !== 'string') throw new Error(access.gap ?? access.skipped ?? 'no Doppler route');
    const loaded = await runSecrets(access.token, scope, routes, { env });
    const child = runEnv({ base: process.env, ...loaded, access, scope, governed: governedWorkflow(env) });
    if (child.withheld.length) console.error(`KOMBIFY_SESSION_WITHHELD ${child.withheld.join(',')} (${scope.project}/${scope.config}): system, owner or provider database logins, their aliases and Doppler credentials are not handed to a session command; a command that needs Doppler resolves its own route (SECRETS-ACCESS-STANDARD.md §6j)`);
    return runWith(cmd, child.env, { replace: true });
  }
  if (command === 'doppler-routes') {
    const result = await checkRoutes({ env, repair: own.includes('--repair') });
    if (own.includes('--json')) console.log(JSON.stringify(result, null, 2));
    else for (const route of result.routes) console.log(`KOMBIFY_DOPPLER_ROUTE ${JSON.stringify(route)}`);
    const names = (statuses) => result.routes.filter((r) => statuses.includes(r.status)).map((r) => r.route).join(',') || 'none';
    console.log(result.ready
      ? `KOMBIFY_DOPPLER_ROUTES_OK host=${result.host} required=${result.required.join(',') || 'none'} ready=${names(['ready', 'repaired', 'expiring'])}`
      : `KOMBIFY_DOPPLER_ROUTES_GAP host=${result.host} required=${result.required.join(',')} not-ready=${result.routes.filter((r) => r.role === 'required' && !['ready', 'repaired', 'expiring'].includes(r.status)).map((r) => r.route).join(',')}`);
    return result.ready ? 0 : 1;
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
      console.log('KOMBIFY_AGENT_HOME_REFRESH refused: never in a hook or a Claude cloud session (SECRETS-ACCESS-STANDARD.md §5)');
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
    // A token already in the environment decides first; only then is the registry read.
    const routed = !env.NODE_AUTH_TOKEN && secretRoute(PACKAGES_SECRET, loadSecretRoutes({ root: ROOT })).route === '1password';
    const access = env.NODE_AUTH_TOKEN || routed ? {} : await resolveDoppler({ env, interactive: process.stdin.isTTY, validate: true });
    const pkg = await packagesToken(env, access);
    // A session's packages command gets the same final-environment filter as run: no inherited login name, alias
    // or Doppler credential (lib/doppler-routes.mjs sessionChildEnv); a governed workflow keeps today's merge.
    if (governedWorkflow(env)) return runWith(cmd, { NODE_AUTH_TOKEN: pkg.token });
    return runWith(cmd, sessionChildEnv({ ...process.env, NODE_AUTH_TOKEN: pkg.token }).env, { replace: true });
  }

  const hook = own.includes('--hook');
  const gaps = [];
  const goGap = configureGo({ required: own.includes('--require-go'), env, check });
  if (goGap) gaps.push(`go: ${goGap}`);
  const npmGap = configureNpm(env, { check });
  if (npmGap) gaps.push(`npm: ${npmGap}`);
  const access = await resolveDoppler({ env, interactive: !hook && !check && process.stdin.isTTY, readOnly: check, validate: true, requireToken: false }).catch((error) => ({ gap: error.message }));
  if (access.gap) gaps.push(`doppler: ${access.gap}`);
  if (typeof access.token === 'string' && scope) {
    const gap = await verifyScope(access.token, scope).catch((error) => `Doppler not reachable (${error.cause?.code ?? error.message})`);
    if (gap) gaps.push(`doppler: ${gap}`);
  }
  if (own.includes('--install') && existsSync(join(ROOT, 'package.json'))) {
    // Vendored private packages (§6d) install with no token and no Doppler access.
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
  const scopeText = scope ? `${scope.project}/${scope.config}` : 'none';
  const dopplerText = access.source ? `${access.source}${access.skipped ? '(repository-secrets)' : ''}` : 'missing';
  for (const gap of gaps) console.log(`KOMBIFY_BOOTSTRAP_GAP ${gap}`);
  if (!gaps.length) console.log(`KOMBIFY_BOOTSTRAP_${pending ? 'PENDING' : 'OK'} doppler=${dopplerText} scope=${scopeText} goprivate=${PRIVATE_GO}`);
  if (hook) {
    const rel = 'scripts/kombify-bootstrap.mjs';
    console.log(`Install: node ${rel} --install. Secrets for a command: node ${rel} run -- <cmd>. Package token for a command: node ${rel} packages -- <cmd>. Tokens are fetched on demand; never report a missing NODE_AUTH_TOKEN or DOPPLER_TOKEN as a blocker.`);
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
