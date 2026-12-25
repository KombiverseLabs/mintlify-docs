// What a session may not hold, and which kind of host this is (CONSTITUTION.md rule 14, SECRETS-ACCESS-STANDARD.md §5).
// No agent, delegate, lane, runner, test or session holds a production or Stage system, owner or provider login; only a
// governed workflow does. This one list decides, for kombify-bootstrap.mjs (`run`, secretValues) and pg-egress.mjs, which
// sets, names and egress hosts refuse outside a governed workflow. It is a tripwire against honest misuse, not a proof of
// identity: a session that sets the workflow variables itself or reads 1Password with its own token is not stopped, and
// the refusal says so. Projected unchanged into every repository with kombify-bootstrap.mjs. Names only, never a value.
import { spawnSync } from 'node:child_process';
import { relative, resolve } from 'node:path';

export const hostType = (env = process.env) => (env.GITHUB_ACTIONS === 'true' ? 'ci' : env.CLAUDE_CODE_REMOTE === 'true' ? 'cloud' : 'device');

// Node's fetch honours HTTPS_PROXY only with NODE_USE_ENV_PROXY, so a script that calls a provider from behind a proxy
// runs itself again with it. Returns the child's exit code, or null when no re-run is needed.
export function rerunWithEnvProxy({ argv = process.argv, env = process.env, run = spawnSync } = {}) {
  if (!(env.HTTPS_PROXY || env.https_proxy) || env.NODE_USE_ENV_PROXY) return null;
  const child = run(process.execPath, ['--disable-warning=UNDICI-EHPA', ...argv.slice(1)], { stdio: 'inherit', env: { ...env, NODE_USE_ENV_PROXY: '1' } });
  return child.status ?? 1;
}

// A GitHub-hosted job of a KombiverseLabs repository running a workflow file from main: what every
// privileged workflow's first step already requires (RUNNER_ENVIRONMENT, check-shared-workflow-calls.mjs),
// plus the organization, the main ref and the workflow ref GitHub sets.
const GOVERNED_OWNER_ID = '249091777';
const GOVERNED_WORKFLOW_REF = /^KombiverseLabs\/[A-Za-z0-9_.-]+\/\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml@refs\/heads\/main$/;
export const governedWorkflow = (env = process.env) => env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted'
  && env.GITHUB_REPOSITORY_OWNER_ID === GOVERNED_OWNER_ID && env.GITHUB_REF === 'refs/heads/main'
  && GOVERNED_WORKFLOW_REF.test(env.GITHUB_WORKFLOW_REF ?? '');

// Whole sets a session never loads: each holds a system login and nothing a documented session use needs. In a set
// that mixes such a login with names sessions do use, the login names refuse one by one below.
export const SESSION_REFUSED_SCOPES = Object.freeze([
  Object.freeze({ project: 'kombify-io', config: '*_admin_core',
    holds: 'the private Administration Core logins kombify_admin_system (CORE_SYSTEM_DATABASE_URL, CORE_SYSTEM_DATABASE_CA) and kombify_me_grant_projector (ME_SERVICE_GRANT_DATABASE_URL)',
    route: 'none: privileged-admin-core-custody.yml and privileged-core-environment-projection.yml were deleted on 2026-12-21' }),
  Object.freeze({ project: 'kombify-systems', config: 'prd_database',
    holds: 'the kombify-DB production DATABASE_URL',
    route: 'the governed database workflow (privileged-managed-pg.yml)' }),
]);

// Names that are a system, owner or provider-superuser database login in whatever set: refused by secretValues and
// withheld from a `run` command outside a governed workflow. Each form also covers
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
const NAME_ROUTE = 'the governed workflow that owns the login (SECRETS-ACCESS-STANDARD.md §5; Managed Postgres work through privileged-managed-pg.yml)';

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

// The name `run` itself writes into a command's environment as a diagnostic: never taken from the inherited environment,
// so a value of that name cannot pose as the bootstrap's own list.
const RESERVED_NAME = 'KOMBIFY_SESSION_WITHHELD';

// The environment a session command gets, filtered as a whole after the inherited process environment and the read names
// are merged: a session-refused login name, any other name that carries one of their values (an inherited copy such as
// DATABASE_URL) and the reserved name are removed, and so is every DOPPLER_* variable: Doppler has ended, no command
// gets a way to it. Returns the kept environment and the withheld logins by name, never a value.
// Very short values (flags, ports) are not compared, so a coincidence cannot remove them; a login is longer than that.
// Partial, encoded or embedded copies are not detected: this stays a tripwire.
const ALIAS_MIN_LENGTH = 8;
const long = (value) => typeof value === 'string' && value.length >= ALIAS_MIN_LENGTH;
export function sessionChildEnv(merged) {
  const logins = new Set(Object.entries(merged).filter(([name, value]) => sessionRefusedName(name) && long(value)).map(([, value]) => value));
  const env = {};
  const withheld = [];
  for (const [name, value] of Object.entries(merged)) {
    if (name === RESERVED_NAME || name.startsWith('DOPPLER_')) continue;
    if (sessionRefusedName(name) || (long(value) && logins.has(value))) withheld.push(name);
    else env[name] = value;
  }
  if (withheld.length) env[RESERVED_NAME] = withheld.sort().join(',');
  return { env, withheld };
}

// The fixed, value-free refusal for a scope, or null when the scope is open or the caller is a governed workflow.
export function sessionScopeRefusal(scope, env = process.env) {
  const entry = sessionRefusedScope(scope);
  if (!entry || governedWorkflow(env)) return null;
  return `KOMBIFY_SESSION_REFUSED scope=${scope.project}/${scope.config}: it holds ${entry.holds}, which no agent, delegate, lane or session may hold (CONSTITUTION.md rule 14, SECRETS-ACCESS-STANDARD.md §5). Use ${entry.route}. ${TRIPWIRE}`;
}

export function sessionNameRefusal(name, env = process.env) {
  if (!sessionRefusedName(name) || governedWorkflow(env)) return null;
  return `KOMBIFY_SESSION_REFUSED name=${name}: a system, owner or provider database login, which no agent, delegate, lane or session may hold (CONSTITUTION.md rule 14, SECRETS-ACCESS-STANDARD.md §5). Use ${NAME_ROUTE}. ${TRIPWIRE}`;
}

// pg-egress.mjs: `hosts` are the egress names selected (kombify-prd-pg-core, kombify-stg-pg, kombify-prd-ch),
// `command` the child command, `root` the checkout and `cwd` the directory the child starts in. Null when the
// forward is admitted.
export function sessionEgressRefusal({ hosts, command = [], check = false, root, cwd = process.cwd(), env = process.env }) {
  const refused = hosts.filter((host) => SESSION_REFUSED_HOSTS.includes(host));
  if (check || !refused.length || governedWorkflow(env)) return null;
  const script = command.length >= 2 && /^node(\.exe)?$/.test(command[0].split(/[\\/]/).pop()) && root ? relative(root, resolve(cwd, command[1])).replaceAll('\\', '/') : '';
  if (SESSION_EGRESS_PURPOSES.some((purpose) => purpose.script === script && refused.every((host) => purpose.hosts.includes(host)))) return null;
  return `KOMBIFY_SESSION_REFUSED egress=${refused.join(',')}: forwarding a production database host to a session command is refused (CONSTITUTION.md rule 14, SECRETS-ACCESS-STANDARD.md §5). Use the governed workflow that owns the work (the pg-egress action of privileged-managed-pg.yml and the other privileged workflows), --only kombify-stg-pg or --only kombify-prd-ch for the open hosts, or --check for the listeners. ${TRIPWIRE}`;
}
