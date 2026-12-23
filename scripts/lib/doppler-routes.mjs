// Doppler routes of scripts/kombify-bootstrap.mjs (SECRETS-ACCESS-STANDARD.md
// §6c, DEVELOPMENT-ENVIRONMENT-STANDARD.md §5a):
//
//   device (owner PC, worker devices): `device`, an API token of the service
//     account claude-cloud-env in the OS credential store;
//   Claude cloud: none is required, a cloud session holds no secret store
//     (§6b). `network`, a credential for api.doppler.com that its environment
//     would inject through the proxy, is used where it exists.
//
// The signed-in Doppler CLI is an accelerator on the owner's PC, never a
// required route. claude-cloud-env holds the workplace role Owner (§14.1), so a
// device token lists and renews itself. Projected unchanged into every
// repository with kombify-bootstrap.mjs. Names and statuses only, never a value.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

export const DOPPLER_API = 'https://api.doppler.com/v3';
export const STATIC_ACCOUNT = 'claude-cloud-env';
export const DEVICE_TOKEN_DAYS = 90;
export const RENEW_WITHIN_DAYS = 30;
const RESOURCE = 'kombify-doppler-device';
const FILE = join(homedir(), '.kombify', 'doppler-device-token.json');
const DAY = 86_400_000;

// Routes each host type needs ready; every other route is reported, never required.
export const REQUIRED_ROUTES = { device: ['device'], cloud: [] };
export const hostType = (env = process.env) => (env.GITHUB_ACTIONS === 'true' ? 'ci' : env.CLAUDE_CODE_REMOTE === 'true' ? 'cloud' : 'device');
export const deviceTokenPrefix = (host = hostname()) => `device-${host.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')}-`;
export const disabledRoutes = (env = process.env) => new Set(String(env.KOMBIFY_DOPPLER_DISABLE ?? '').split(',').map((r) => r.trim()).filter(Boolean));

// Node's fetch honours HTTPS_PROXY only with NODE_USE_ENV_PROXY. In a Claude cloud
// session the api.doppler.com credential exists only behind the proxy, so a
// script that reads Doppler on its own runs itself again with it. Returns the
// child's exit code, or null when no re-run is needed.
export function rerunWithEnvProxy({ argv = process.argv, env = process.env, run = spawnSync } = {}) {
  if (!(env.HTTPS_PROXY || env.https_proxy) || env.NODE_USE_ENV_PROXY) return null;
  const child = run(process.execPath, ['--disable-warning=UNDICI-EHPA', ...argv.slice(1)], { stdio: 'inherit', env: { ...env, NODE_USE_ENV_PROXY: '1' } });
  return child.status ?? 1;
}

export async function dopplerCall(token, path, { method = 'GET', body, fetchImpl = fetch } = {}) {
  const headers = { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) };
  const response = await fetchImpl(`${DOPPLER_API}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000) });
  let json = null;
  try { json = await response.json(); } catch { /* status decides */ }
  return { status: response.status, body: json };
}

// HTTP status of GET /me, or the transport error code. An empty token sends no
// Authorization header: in a cloud session the proxy adds the environment's credential.
export async function probeToken(token, fetchImpl = fetch) {
  try { return (await dopplerCall(token, '/me', { fetchImpl })).status; } catch (error) { return error.cause?.code ?? error.name ?? 'unreachable'; }
}

// --- OS credential store ---------------------------------------------------
// Windows Credential Manager (PasswordVault), Linux Secret Service; a 0600 file
// where none answers and on macOS, whose `security` CLI takes a password only
// as an argument (visible to other processes). The stored secret is
// {"name","token"} and reaches the store through stdin, never an argument.
const VAULT = "$ErrorActionPreference='Stop'; [void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime]; $vault = New-Object Windows.Security.Credentials.PasswordVault;";
const quiet = { encoding: 'utf8', windowsHide: true, timeout: 20_000 };
// By its System32 path: PATH and the working directory are not trusted for the store.
const POWERSHELL = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const powershell = (run, script, input) => run(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `${VAULT} ${script}`], { ...quiet, input });

function parseStored(text, store) {
  try {
    const value = JSON.parse(text);
    if (value?.token && value?.name) return { token: value.token, name: value.name, store };
  } catch { /* unreadable entry */ }
  return { store, missing: true };
}

function readFileStore() {
  return existsSync(FILE) ? parseStored(readFileSync(FILE, 'utf8'), 'file') : { store: 'file', missing: true };
}

export function readDeviceToken({ platform = process.platform, run = spawnSync } = {}) {
  if (platform === 'win32') {
    const read = () => powershell(run, `$c = $vault.FindAllByResource('${RESOURCE}') | Select-Object -First 1; $c.RetrievePassword(); [Console]::Out.Write($c.Password)`);
    let result = read();
    // One retry for a transient failure; "Element not found" means there is no entry.
    if (result.status !== 0 && !/Element not found/i.test(String(result.stderr))) result = read();
    return result.status === 0 ? parseStored(result.stdout, 'windows-credential-manager') : { store: 'windows-credential-manager', missing: true };
  }
  if (platform === 'darwin') return readFileStore();
  const result = run('secret-tool', ['lookup', 'service', RESOURCE], quiet);
  if (result.status === 0 && result.stdout.trim()) return parseStored(result.stdout.trim(), 'secret-service');
  return readFileStore();
}

export function writeDeviceToken({ name, token }, { platform = process.platform, run = spawnSync } = {}) {
  const secret = JSON.stringify({ name, token });
  if (platform === 'win32') {
    const result = powershell(run, `$secret = [Console]::In.ReadToEnd(); foreach ($c in @($vault.RetrieveAll() | Where-Object { $_.Resource -eq '${RESOURCE}' })) { $vault.Remove($c) }; $vault.Add((New-Object Windows.Security.Credentials.PasswordCredential('${RESOURCE}', '${name}', $secret)))`, secret);
    if (result.status !== 0) throw new Error(`Windows Credential Manager refused the device token (${result.stderr.trim().split('\n')[0]})`);
    return 'windows-credential-manager';
  }
  const result = platform === 'darwin' ? { status: 1 } : run('secret-tool', ['store', '--label=kombify Doppler device token', 'service', RESOURCE], { ...quiet, input: secret });
  if (!result.error && result.status === 0) {
    rmSync(FILE, { force: true });
    return 'secret-service';
  }
  mkdirSync(dirname(FILE), { recursive: true, mode: 0o700 });
  writeFileSync(FILE, secret, { mode: 0o600 });
  return 'file';
}

// --- Device token lifecycle -------------------------------------------------

async function accountSlug(token, fetchImpl) {
  const accounts = await dopplerCall(token, '/workplace/service_accounts?per_page=100', { fetchImpl });
  const slug = accounts.body?.service_accounts?.find((account) => account.name === STATIC_ACCOUNT)?.slug;
  if (!slug) throw new Error(`service account ${STATIC_ACCOUNT} not visible to the minting identity (HTTP ${accounts.status})`);
  return slug;
}

// Inventory of claude-cloud-env tokens (names, expiry, last use), read with any
// identity that may list service-account tokens (the account's own tokens may).
export async function staticTokens(token, fetchImpl = fetch) {
  const slug = await accountSlug(token, fetchImpl);
  const list = await dopplerCall(token, `/workplace/service_accounts/service_account/${slug}/tokens?per_page=100`, { fetchImpl });
  if (list.status !== 200) throw new Error(`token inventory of ${STATIC_ACCOUNT} answered HTTP ${list.status}`);
  return { slug, tokens: list.body?.api_tokens ?? [] };
}

export const daysLeft = (expiresAt, now = Date.now()) => (expiresAt ? Math.floor((Date.parse(expiresAt) - now) / DAY) : null);

// This device's token: ready, expiring (renew), rejected or missing.
export async function deviceTokenState({ read = readDeviceToken, fetchImpl = fetch, now = Date.now() } = {}) {
  const stored = read();
  if (!stored.token) return { status: 'missing', store: stored.store };
  const me = await dopplerCall(stored.token, '/me', { fetchImpl }).catch((error) => ({ status: error.cause?.code ?? 'unreachable' }));
  if (me.status !== 200) return { status: 'rejected', store: stored.store, name: stored.name, detail: `HTTP ${me.status}`, token: stored.token };
  let expiresAt = null;
  try { expiresAt = (await staticTokens(stored.token, fetchImpl)).tokens.find((t) => t.slug === me.body?.slug)?.expires_at ?? null; } catch { /* expiry unknown */ }
  const left = daysLeft(expiresAt, now);
  return { status: left !== null && left <= RENEW_WITHIN_DAYS ? 'expiring' : 'ready', store: stored.store, name: stored.name, expiresAt, daysLeft: left, token: stored.token };
}

// Mints this device's next token with an identity that may (the current device
// token, else the owner's CLI login), stores it, proves it from the store and
// revokes this device's older tokens. Returns names only.
export async function renewDeviceToken({ mintWith, host = hostname(), read = readDeviceToken, write = writeDeviceToken, fetchImpl = fetch, now = Date.now() } = {}) {
  if (!mintWith) throw new Error('no identity that may mint a device token (current device token or Doppler CLI login)');
  const slug = await accountSlug(mintWith, fetchImpl);
  const prefix = deviceTokenPrefix(host);
  const name = `${prefix}${new Date(now).toISOString().slice(0, 10).replaceAll('-', '')}${new Date(now).toISOString().slice(11, 16).replace(':', '')}`;
  const created = await dopplerCall(mintWith, `/workplace/service_accounts/service_account/${slug}/tokens`, { method: 'POST', body: { name, expires_at: new Date(now + DEVICE_TOKEN_DAYS * DAY).toISOString() }, fetchImpl });
  const token = created.body?.api_key;
  if (created.status !== 200 || !token) throw new Error(`minting ${name} answered HTTP ${created.status}`);
  let store;
  try {
    store = write({ name, token });
  } catch (error) {
    // Nothing holds the new token: revoke it again instead of leaving it behind.
    await dopplerCall(mintWith, `/workplace/service_accounts/service_account/${slug}/tokens/token/${created.body?.api_token?.slug}`, { method: 'DELETE', fetchImpl }).catch(() => {});
    throw error;
  }
  const back = read();
  if (back.name !== name || String(back.token) !== String(token)) throw new Error(`device token ${name} did not read back from ${store}`);
  if (await probeToken(back.token, fetchImpl) !== 200) throw new Error(`device token ${name} does not authenticate after storing`);
  const revoked = [];
  const tokens = (await staticTokens(back.token, fetchImpl)).tokens;
  // Exactly this device's stamped tokens: a host named `desk` must not match `device-desk-top-...`.
  const own = (candidate) => candidate.startsWith(prefix) && /^\d{12}$/.test(candidate.slice(prefix.length));
  for (const old of tokens.filter((t) => own(t.name) && t.name !== name)) {
    const gone = await dopplerCall(back.token, `/workplace/service_accounts/service_account/${slug}/tokens/token/${old.slug}`, { method: 'DELETE', fetchImpl });
    revoked.push(`${old.name}:${gone.status === 204 ? 'revoked' : `HTTP ${gone.status}`}`);
  }
  return { name, store, expiresAt: created.body?.api_token?.expires_at ?? null, revoked };
}

// --- Per-name 1Password route (platform-5gvwsw) ------------------------------
// A secret NAME moves out of Doppler by one entry, never by a switch of a whole
// route: a field of the names-only 1Password registry declares
//   "serves": { "project": P, "config": C, "name": N, "active": true|false }
// and an active entry makes every reader here (kombify-bootstrap.mjs
// dopplerSecret, `run` and the package token) take that one name from
// op://<vault>/<item>/<field> through scripts/lib/op-access.mjs: the host's
// service account token. Doppler is not asked for it. A name without an active
// entry keeps its Doppler route unchanged. A name with one never falls back to
// Doppler: when 1Password does not answer the read is refused, naming the name
// and the route. The way back is removing the entry (SECRETS-ACCESS-STANDARD.md §5 "Per-name route"). One case is
// no fallback but a missing route: cloudOriginals below.
// Only the workspace carries the registry; a projected repository without it
// keeps Doppler for every name.
export const SECRET_ROUTES_FILE = 'internal/standards-enforcement/op-secret-registry.json';
const ROUTE_NAME = /^[a-z0-9][a-z0-9-]{0,99}$/;
const ROUTE_ITEM_ID = /^[a-z0-9]{26}$/;
const ROUTE_SCOPE = Object.freeze({ project: /^[a-z0-9][a-z0-9-]{0,99}$/, config: /^[a-z0-9][a-z0-9_-]{0,99}$/, name: /^[A-Z][A-Z0-9_]{0,199}$/ });
export const secretKey = ({ project, config, name }) => `${project}/${config}:${name}`;

// Route lookup is per name (review rounds 1 and 2 of #5067). The index keys every valid `serves` entry by
// project/config:name; a reader looks only at the entry for what it asks for. Three failure classes:
//   - an entry with a readable `name` string but any invalid or missing other field (project, config,
//     active, item/field name, copy, seed, pending) cannot be placed in a scope, so that NAME
//     refuses in every project and config: dopplerSecret and the package token refuse it, and `run`
//     refuses any config whose names-only list contains it. It is never read from Doppler;
//   - two valid entries for the same project/config:name refuse that one key;
//   - a registry that is not JSON with an items list, or a `serves` without a readable name, cannot be
//     attributed to any name: every lookup refuses with one fixed message.
// `workflow:dispatch-inputs:check` refuses all three on main (parseSecretRoutes, doppler-writer-debt.mjs).
// A valid inactive entry keeps its name on Doppler.

const unreadableRoutes = (detail) => new Error(`SECRET_ROUTES_INVALID ${SECRET_ROUTES_FILE}: unreadable (${detail}); no name can be told moved or unmoved, so every routed lookup refuses`);
const candidateAt = ({ entry, field }) => `${entry?.item}/${field?.name}`;
const refuseName = (scope, detail) => new Error(`SECRET_ROUTES_INVALID ${SECRET_ROUTES_FILE} for ${scope.name} (${scope.project}/${scope.config}): ${detail}. It is read neither from 1Password nor from Doppler until the entry is fixed`);

// The route one entry declares, or the reason it cannot serve its name.
function candidateRoute({ vault, entry, field }) {
  const at = candidateAt({ entry, field });
  const serves = field.serves;
  const key = secretKey(serves);
  if (typeof vault !== 'string' || !ROUTE_NAME.test(vault)) return { problem: 'the registry names no valid vault' };
  if (Object.keys(serves).sort().join(',') !== 'active,config,name,project' || typeof serves.active !== 'boolean'
    || Object.entries(ROUTE_SCOPE).some(([name, shape]) => typeof serves[name] !== 'string' || !shape.test(serves[name]))) return { problem: `${at}: serves must be {project, config, name, active: true|false}` };
  if (typeof entry.item !== 'string' || !(ROUTE_NAME.test(entry.item) || ROUTE_ITEM_ID.test(entry.item)) || typeof field.name !== 'string' || !ROUTE_NAME.test(field.name)) return { problem: `${at}: not an item/field name` };
  // The copy step and the reader name the same Doppler original, so the digest the copy proved is the value served.
  if (field.copy && secretKey(field.copy) !== key) return { problem: `${at}: serves ${key} but copies ${secretKey(field.copy)}` };
  if (field.seed && field.seed !== key) return { problem: `${at}: serves ${key} but seeds ${field.seed}` };
  if (serves.active && entry.pending) return { problem: `${at}: an item marked pending (${entry.pending}) is not created yet and cannot serve ${key}` };
  return { item: entry.item, field: field.name, active: serves.active, copied: Boolean(field.copy), reference: `op://${vault}/${entry.item}/${field.name}`, label: `1password:${entry.item}/${field.name}` };
}

// { keys: Map secretKey -> [{ scope, at, route }], broken: Map name -> [problem] }. Throws the global refusal
// for a registry without an items list and for a `serves` that names no name.
export function indexSecretRoutes(registry) {
  if (!registry || typeof registry !== 'object' || !Array.isArray(registry.items)) throw unreadableRoutes('no items list');
  const keys = new Map();
  const broken = new Map();
  registry.items.forEach((entry, i) => {
    (Array.isArray(entry?.fields) ? entry.fields : []).forEach((field, j) => {
      if (!field || typeof field !== 'object' || !Object.hasOwn(field, 'serves')) return;
      const serves = field.serves;
      if (!serves || typeof serves !== 'object' || typeof serves.name !== 'string') throw unreadableRoutes(`items[${i}].fields[${j}]: serves names no name`);
      const route = candidateRoute({ vault: registry.vault, entry, field });
      if (route.problem) { broken.set(serves.name, [...(broken.get(serves.name) ?? []), route.problem]); return; }
      const scope = { project: serves.project, config: serves.config, name: serves.name };
      const key = secretKey(scope);
      keys.set(key, [...(keys.get(key) ?? []), { scope, at: candidateAt({ entry, field }), route }]);
    });
  });
  return { keys, broken };
}

// { route: 'doppler' } or { route: '1password', item, field, reference, label } for one name. Throws for a
// name with a broken entry (in any project or config) and for an ambiguous key.
export function secretRoute(scope, index) {
  const problems = index.broken.get(scope.name);
  if (problems) throw refuseName(scope, problems.join('; '));
  const candidates = index.keys.get(secretKey(scope)) ?? [];
  if (!candidates.length) return { route: 'doppler' };
  if (candidates.length > 1) throw refuseName(scope, `served by ${candidates.map((c) => c.at).join(' and ')}`);
  const { route } = candidates[0];
  return route.active ? { route: '1password', ...route } : { route: 'doppler' };
}

// The active entries of one Doppler config, for `run`; an ambiguous key of this config refuses the run.
export const scopeRoutes = ({ project, config }, index) => [...index.keys.values()].map(([{ scope }]) => scope)
  .filter((scope) => scope.project === project && scope.config === config)
  .map((scope) => ({ name: scope.name, ...secretRoute(scope, index) })).filter((entry) => entry.route === '1password');

// Name -> refusal message for every name with a broken entry, as seen from one config; `run` refuses to start
// when the config's names-only list contains one of them.
export const refusedNames = (scope, index) => new Map([...index.broken].map(([name, problems]) => [name, refuseName({ ...scope, name }, problems.join('; ')).message]));

// Every indexed name with its route, or its refusal, for the doppler-routes report.
export const routedNames = (index) => [
  ...[...index.keys.values()].map(([{ scope }]) => {
    try { return { scope, ...secretRoute(scope, index) }; } catch (error) { return { scope, route: 'invalid', problem: error.message }; }
  }).filter((entry) => !index.broken.has(entry.scope.name)),
  ...[...index.broken].map(([name, problems]) => ({ scope: { name }, route: 'invalid', problem: refuseName({ name, project: 'any project', config: 'any config' }, problems.join('; ')).message })),
];

// The strict check of the whole registry, for CI (doppler-writer-debt.mjs) and tests: any malformed or ambiguous
// entry throws. Returns the index.
export function parseSecretRoutes(registry) {
  const invalid = (detail) => { throw new Error(`SECRET_ROUTES_INVALID ${SECRET_ROUTES_FILE}: ${detail}`); };
  if (!registry || typeof registry.vault !== 'string' || !ROUTE_NAME.test(registry.vault) || !Array.isArray(registry.items)) invalid('no vault or items');
  const index = indexSecretRoutes(registry);
  for (const [name, problems] of index.broken) invalid(`${name}: ${problems.join('; ')}`);
  for (const [key, candidates] of index.keys) if (candidates.length > 1) invalid(`${key} is served by ${candidates.map((c) => c.at).join(' and ')}`);
  return index;
}

// The registry's per-name index; a checkout without the registry routes every name to Doppler.
export function loadSecretRoutes({ root, exists = existsSync, read = readFileSync } = {}) {
  const file = join(root, SECRET_ROUTES_FILE);
  if (!exists(file)) return { keys: new Map(), broken: new Map() };
  let registry;
  try { registry = JSON.parse(read(file, 'utf8')); } catch (error) { throw unreadableRoutes(error.message.split('\n')[0]); }
  return indexSecretRoutes(registry);
}

// The routed names of one config that a Claude cloud session reads from their Doppler original: it has no 1Password
// route (§6b). Only a field that declares that original (`copy`) qualifies, and only
// while no route exists at all; a route that is there and fails or refuses stays refused. One line names the source.
export async function cloudOriginals(scope, entries, { env = process.env, access, log = console.error } = {}) {
  const copied = entries.filter((entry) => entry.copied).map((entry) => entry.name);
  if (hostType(env) !== 'cloud' || !copied.length) return [];
  const mod = access ?? await import('./op-access.mjs');
  if ((await mod.resolveOpToken({ env })).noRoute !== true) return [];
  log(`SECRET_ROUTE_SOURCE source=doppler:${scope.project}/${scope.config} reason=no-1password-route-in-cloud-session names=${copied.join(',')}`);
  return copied;
}

export function routeRefusal(scope, entry, reason) {
  return new Error(`SECRET_ROUTE_REFUSED ${scope.name} (${scope.project}/${scope.config}) is served by route ${entry.label}: ${reason}. `
    + `It is not read from Doppler: a moved name has no fallback. Way back: remove the serves entry of ${entry.item}/${entry.field} from ${SECRET_ROUTES_FILE}.`);
}

// One routed name from 1Password; the value is returned, never printed. `access`
// is scripts/lib/op-access.mjs (injected in tests).
export async function readRoutedSecret(scope, entry, { env = process.env, access } = {}) {
  let mod = access;
  if (!mod) {
    try { mod = await import('./op-access.mjs'); } catch { throw routeRefusal(scope, entry, 'scripts/lib/op-access.mjs is not in this checkout'); }
  }
  const resolved = await mod.resolveOpToken({ env });
  if (!resolved.token) throw routeRefusal(scope, entry, `no 1Password service account token (${resolved.reason ?? 'no route'})`);
  const kept = access ? undefined : mod.keptRead?.(resolved.token, entry.reference, { env });
  if (kept?.fresh) return { value: kept.fresh, source: entry.label, via: 'kept' };
  const result = mod.op(resolved.token, ['read', '--no-newline', entry.reference], { env });
  if (kept?.limited && result.rateLimited) return { value: kept.limited, source: entry.label, via: 'kept' };
  const reason = String(result.stderr ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 200);
  if (result.error) throw routeRefusal(scope, entry, `the op CLI did not start (${result.error.code ?? result.error.message})`);
  if (result.status !== 0 || !result.stdout) throw routeRefusal(scope, entry, `op read exited ${result.status}${reason ? ` (${reason})` : ' with an empty value'}`);
  kept?.keep(result.stdout);
  return { value: result.stdout, source: entry.label, via: resolved.source };
}

// ---- Session-refused system logins (CONSTITUTION.md rule 14, SECRETS-ACCESS-STANDARD.md §6j) ----
// No agent, delegate, lane, runner, test or session holds a production or Stage system, owner or provider
// login; only a governed workflow does. This one list decides, for kombify-bootstrap.mjs (`run`,
// dopplerSecret) and pg-egress.mjs, which Doppler scopes, secret names and egress hosts refuse outside a
// governed workflow. It is a tripwire against honest misuse, not a proof of identity: a session that sets the
// workflow variables itself or reads Doppler with its own token is not stopped, and the refusal says so.
// Doppler itself stays as it is (D-2026-11-13-02).

// A GitHub-hosted job of a KombiverseLabs repository running a workflow file from main: what every
// privileged workflow's first step already requires (RUNNER_ENVIRONMENT, check-shared-workflow-calls.mjs),
// plus the organization, the main ref and the workflow ref GitHub sets.
const GOVERNED_OWNER_ID = '249091777';
const GOVERNED_WORKFLOW_REF = /^KombiverseLabs\/[A-Za-z0-9_.-]+\/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml@refs\/heads\/main$/;
export const governedWorkflow = (env = process.env) => env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted'
  && env.GITHUB_REPOSITORY_OWNER_ID === GOVERNED_OWNER_ID && env.GITHUB_REF === 'refs/heads/main'
  && GOVERNED_WORKFLOW_REF.test(env.GITHUB_WORKFLOW_REF ?? '');

// Whole Doppler configs a session never loads: each holds a system login and nothing a documented session use
// needs. A config that mixes such a login with names sessions do use (prd_infra, prd_admin, the product
// runtime configs) is not listed; its login names refuse one by one below.
export const SESSION_REFUSED_SCOPES = Object.freeze([
  Object.freeze({ project: 'kombify-io', config: '*_admin_core',
    holds: 'the private Administration Core logins kombify_admin_system (CORE_SYSTEM_DATABASE_URL, CORE_SYSTEM_DATABASE_CA) and kombify_me_grant_projector (ME_SERVICE_GRANT_DATABASE_URL)',
    route: 'privileged-admin-core-custody.yml or privileged-core-environment-projection.yml' }),
  Object.freeze({ project: 'kombify-systems', config: 'prd_database',
    holds: 'the kombify-DB production DATABASE_URL',
    route: 'the kombify-DB repository workflow that holds its own config token' }),
]);

// Secret names that are a system, owner or provider-superuser database login wherever they live: refused by
// dopplerSecret from any scope and withheld from a `run` command outside a governed workflow. Each form also covers
// its suffixed variants (`_UNPOOLED`, `_DIRECT`, `_NEXT`, ...), and an instance, product or role part may hold
// underscores:
// - <PRODUCT>_SYSTEM_DATABASE_URL (system logins: CORE, ME, BILLING, STRIPE_RECONCILIATION, SIMULATE, HOMELAB_RUNTIME);
// - ME_SERVICE_GRANT[_<X>]_DATABASE_URL (kombify_me_grant_projector, every environment form);
// - WAREHOUSE_PROJECTION_DATABASE_URL, DATA_SUBJECT_ERASURE_DATABASE_URL, ADMIN_DATASUBJECT_DATABASE_URL,
//   AUTOMATIONS_ERASURE_DATABASE_URL and PAPERWORK_PROJECTION_RECOVERY_DATABASE_URL (the projector, the Cloud erasure,
//   Administration data-subject executor, hosted Workpaths erasure and Paperwork projection-recovery logins);
// - CLICKHOUSE_PG_<INSTANCE>_PASSWORD (the Managed Postgres provider superuser);
// - PG_<INSTANCE>_ROLE_<ROLE>_PASSWORD (the login password of one database role).
// CLICKHOUSE_PG_CA_BUNDLE* and CLICKHOUSE_WAREHOUSE_READER_PASSWORD stay open (documented session work).
const SUFFIX = '(?:_[A-Z0-9]+)*';
export const SESSION_REFUSED_NAME_PATTERNS = Object.freeze([
  new RegExp(`^[A-Z0-9_]+_SYSTEM_DATABASE_URL${SUFFIX}$`),
  new RegExp(`^ME_SERVICE_GRANT${SUFFIX}_DATABASE_URL${SUFFIX}$`),
  new RegExp(`^(?:WAREHOUSE_PROJECTION|DATA_SUBJECT_ERASURE|ADMIN_DATASUBJECT|AUTOMATIONS_ERASURE|PAPERWORK_PROJECTION_RECOVERY)_DATABASE_URL${SUFFIX}$`),
  new RegExp(`^CLICKHOUSE_PG_[A-Z0-9_]+_PASSWORD${SUFFIX}$`),
  new RegExp(`^PG_[A-Z0-9_]+_ROLE_[A-Z0-9_]+_PASSWORD${SUFFIX}$`),
]);
const NAME_ROUTE = 'the governed workflow that owns the login (SECRETS-ACCESS-STANDARD.md §12.2; Managed Postgres work through privileged-managed-pg.yml)';

// Egress hosts (pg-egress.mjs names) a session never forwards to a command, and the only session purposes admitted on
// them. kombify-stg-pg stays open (Local, tests and probes run there as test identities) and so does the warehouse
// endpoint kombify-prd-ch (read-only warehouse_reader, skill kombify-data); `--check` opens listeners only and stays open.
export const SESSION_REFUSED_HOSTS = Object.freeze(['kombify-prd-pg-core']);
// Child commands admitted on a refused host: the weekly flag cleanup report reads flag definitions from
// kombify_admin with the Administration runtime DSN in a read-only transaction (internal/development/flag-cleanup-routine.md).
export const SESSION_EGRESS_PURPOSES = Object.freeze([Object.freeze({ script: 'scripts/feature-flag-cleanup-report.mjs', hosts: Object.freeze(['kombify-prd-pg-core']) })]);

const TRIPWIRE = 'The check admits only a GitHub-hosted KombiverseLabs workflow on main; it is a tripwire against honest misuse, not a proof of identity, and setting those variables in a session is misuse.';
const refusedConfig = (pattern, config) => (pattern.startsWith('*') ? config.endsWith(pattern.slice(1)) : config === pattern);
export const sessionRefusedScope = ({ project, config } = {}) => SESSION_REFUSED_SCOPES
  .find((entry) => entry.project === project && typeof config === 'string' && refusedConfig(entry.config, config));
export const sessionRefusedName = (name) => typeof name === 'string' && SESSION_REFUSED_NAME_PATTERNS.some((pattern) => pattern.test(name));

// The names `run` itself writes into a command's environment as a diagnostic: never taken from a downloaded config
// or an inherited environment, so a value of that name cannot pose as the bootstrap's own list.
export const SESSION_RESERVED_NAMES = Object.freeze(['KOMBIFY_SESSION_WITHHELD']);
// A Doppler credential variable: every DOPPLER_* name except the non-secret scope labels `run` sets itself. It
// covers DOPPLER_TOKEN, DOPPLER_TOKEN_<X>, DOPPLER_<X>_TOKEN and any service, personal or API key a config or a
// parent process holds under that prefix.
const DOPPLER_LABELS = new Set(['DOPPLER_PROJECT', 'DOPPLER_CONFIG', 'DOPPLER_ENVIRONMENT']);
export const dopplerCredentialName = (name) => typeof name === 'string' && name.startsWith('DOPPLER_') && !DOPPLER_LABELS.has(name);

// The environment a session command gets, filtered as a whole after every source is merged (the inherited process
// environment, the config, the routed names and run's own labels): a session-refused login name, any other name
// that carries one of their values (a Doppler reference such as DATABASE_URL=${CORE_SYSTEM_DATABASE_URL}, or an
// inherited copy), every Doppler credential variable and the reserved names are removed. `aliasOf(value)` also
// reports a value of a login name an earlier step already removed. Returns the kept environment and the removed
// names, never a value. Very short values (flags, ports) are not compared, so a coincidence cannot remove them; a
// credential is longer than that. Doppler credential values count like login values, so a copy under any other name
// is removed too. Partial, encoded or embedded copies are not detected: this stays a tripwire.
const ALIAS_MIN_LENGTH = 8;
export function sessionChildEnv(merged, { aliasOf = () => false } = {}) {
  const loginValues = new Set(Object.entries(merged).filter(([name, value]) => (sessionRefusedName(name) || dopplerCredentialName(name)) && typeof value === 'string' && value.length >= ALIAS_MIN_LENGTH).map(([, value]) => value));
  const alias = (value) => typeof value === 'string' && value.length >= ALIAS_MIN_LENGTH && (loginValues.has(value) || aliasOf(value));
  const env = {};
  const logins = [];
  const doppler = [];
  for (const [name, value] of Object.entries(merged)) {
    if (SESSION_RESERVED_NAMES.includes(name)) continue;
    if (dopplerCredentialName(name)) doppler.push(name);
    else if (sessionRefusedName(name) || alias(value)) logins.push(name);
    else env[name] = value;
  }
  return { env, logins: logins.sort(), doppler: doppler.sort() };
}

// The fixed, value-free refusal for a scope, or null when the scope is open or the caller is a governed workflow.
export function sessionScopeRefusal(scope, env = process.env) {
  const entry = sessionRefusedScope(scope);
  if (!entry || governedWorkflow(env)) return null;
  return `KOMBIFY_SESSION_REFUSED scope=${scope.project}/${scope.config}: it holds ${entry.holds}, which no agent, delegate, lane or session may hold (CONSTITUTION.md rule 14, SECRETS-ACCESS-STANDARD.md §6j). Use ${entry.route}. ${TRIPWIRE}`;
}

export function sessionNameRefusal(scope, env = process.env) {
  if (!sessionRefusedName(scope.name) || governedWorkflow(env)) return null;
  return `KOMBIFY_SESSION_REFUSED name=${scope.name} (${scope.project}/${scope.config}): a system, owner or provider database login, which no agent, delegate, lane or session may hold (CONSTITUTION.md rule 14, SECRETS-ACCESS-STANDARD.md §6j). Use ${NAME_ROUTE}. ${TRIPWIRE}`;
}

// pg-egress.mjs: `hosts` are the egress names selected (kombify-prd-pg-core, kombify-stg-pg, kombify-prd-ch),
// `command` the child command, `root` the checkout and `cwd` the directory the child starts in. Null when the
// forward is admitted.
export function sessionEgressRefusal({ hosts, command = [], check = false, root, cwd = process.cwd(), env = process.env }) {
  const refused = hosts.filter((host) => SESSION_REFUSED_HOSTS.includes(host));
  if (check || !refused.length || governedWorkflow(env)) return null;
  const script = command.length >= 2 && /^node(\.exe)?$/.test(command[0].split(/[\\/]/).pop()) && root ? relative(root, resolve(cwd, command[1])).replaceAll('\\', '/') : '';
  if (SESSION_EGRESS_PURPOSES.some((purpose) => purpose.script === script && refused.every((host) => purpose.hosts.includes(host)))) return null;
  return `KOMBIFY_SESSION_REFUSED egress=${refused.join(',')}: forwarding a production database host to a session command is refused (CONSTITUTION.md rule 14, SECRETS-ACCESS-STANDARD.md §6j). Use the governed workflow that owns the work (the pg-egress action of privileged-managed-pg.yml and the other privileged workflows), --only kombify-stg-pg or --only kombify-prd-ch for the open hosts, or --check for the listeners. ${TRIPWIRE}`;
}
