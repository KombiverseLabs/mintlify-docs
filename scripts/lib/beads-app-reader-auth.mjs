import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { credentialFilePrivate, githubOidcUrl } from './beads-github-auth.mjs';

const WORKFLOW_TRANSIENT_STATUS = new Set([429, 500, 502, 503, 504]);

const admissionCallers = new Map([
  ['KombiverseLabs/kombify-AI-Platform', { repositoryId: '1262885859', workflow: 'delivery.yml' }],
  ['KombiverseLabs/kombify-workspace', { repositoryId: '1252283457', workflow: 'privileged-secret-fill.yml' }],
]);
const secretFillWorkflow = 'KombiverseLabs/kombify-workspace/.github/workflows/privileged-secret-fill.yml@';

class ReaderAdmissionRefusal extends Error {
  constructor(diagnostics) {
    super('Read-only admission identity unavailable');
    this.code = 'ADMISSION_READER_UNAVAILABLE';
    this.diagnostics = diagnostics;
  }
}

/** Selected readers, including native secret-fill, never fall back to a writer identity or cache. */
export function trackerReaderMode(env = process.env) {
  const mode = env.BEADS_CLOUDFLARE_ADMISSION_READER;
  if (env.BEADS_CLOUDFLARE_WORKFLOW_WRITER !== undefined) {
    if (env.BEADS_CLOUDFLARE_WORKFLOW_WRITER !== 'true' || mode || env.BEADS_CLOUDFLARE_APP_JWT_FILE) throw new Error('Ambiguous tracker workflow identity');
    return 'workflow-writer';
  }
  const secretFill = env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === 'KombiverseLabs/kombify-workspace' &&
    env.GITHUB_WORKFLOW_REF?.startsWith(secretFillWorkflow);
  if ((mode || secretFill) && ((mode && !['github-portfolio-reader', 'github-workflow-reader'].includes(mode)) || env.BEADS_CLOUDFLARE_APP_JWT_FILE)) throw new Error('Ambiguous tracker reader identity');
  return mode || secretFill ? 'admission-reader' : env.BEADS_CLOUDFLARE_APP_JWT_FILE ? 'app-reader' : null;
}

/** Exact admitted callers share one bounded reader exchange and never a writer cache. */
export async function admissionReaderCredential(config, { env = process.env, fetchImpl = fetch, delayImpl = delay, exchangeForm = 'explicit' } = {}) {
  if (env.BEADS_CLOUDFLARE_ADMISSION_READER === 'github-workflow-reader') return workflowReaderCredential(config, { env, fetchImpl, delayImpl });
  let stage = 'context';
  let httpStatus;
  let contextChecks;
  try {
  const caller = admissionCallers.get(env.GITHUB_REPOSITORY);
  contextChecks = {
    exchange_form: ['explicit', 'default'].includes(exchangeForm),
    reader_mode: trackerReaderMode(env) === 'admission-reader',
    target: config.base === 'https://beads-cloudflare.soulcreek.workers.dev' &&
      config.github_repository === 'KombiverseLabs/kombify-workspace' && config.tracker === 'kombify-workspace',
    repository: Boolean(caller && env.GITHUB_REPOSITORY_ID === caller.repositoryId && env.GITHUB_REPOSITORY_OWNER_ID === '249091777'),
    runner: env.GITHUB_ACTIONS === 'true' && env.GITHUB_REF === 'refs/heads/main' &&
      env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_RUN_ATTEMPT === '1',
    workflow: Boolean(caller && env.GITHUB_WORKFLOW_REF === `${env.GITHUB_REPOSITORY}/.github/workflows/${caller.workflow}@refs/heads/main`),
    source: /^[0-9a-f]{40}$/.test(env.GITHUB_SHA ?? '') && env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA,
    oidc_request: Boolean(env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN),
  };
  if (!Object.values(contextChecks).every(Boolean)) throw new Error('Admission reader identity is unavailable');
  stage = 'identity_request';
  const url = githubOidcUrl(env.ACTIONS_ID_TOKEN_REQUEST_URL, config.base);
  const identityResponse = await fetchImpl(url, { headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
    redirect: 'error', signal: AbortSignal.timeout(10_000) });
  stage = 'identity_response'; httpStatus = identityResponse.status;
  if (!identityResponse.ok) { await identityResponse.body?.cancel(); throw new Error('Admission reader identity request refused'); }
  const identity = await boundedCredentialJson(identityResponse, 16_384);
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(identity.value ?? '')) throw new Error('Admission reader identity is malformed');
  stage = 'exchange_request'; httpStatus = undefined;
  const response = await fetchImpl(`${config.base}/auth/github`, {
    method: 'POST', headers: { Authorization: `Bearer ${identity.value}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repository: config.github_repository, tracker: config.tracker,
      ...(exchangeForm === 'explicit' ? { credential_type: 'github-portfolio-reader', reader: env.GITHUB_REPOSITORY } : {}) }),
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  stage = 'exchange_response'; httpStatus = response.status;
  return { ...(await issuedReaderCredential(response)), admissionReader: true };
  } catch {
    throw new ReaderAdmissionRefusal({ stage, ...(httpStatus === undefined ? {} : { http_status: httpStatus }),
      ...(stage === 'context' && contextChecks ? { context_checks: contextChecks } : {}) });
  }
}

/** Observe both native exchanges with GET-only scope checks; no token or upstream body enters the receipt. */
export async function proveSecretFillTrackerReader(config, { env = process.env, fetchImpl = fetch } = {}) {
  let stage = 'caller';
  let form;
  let route;
  let httpStatus;
  try {
    if (env.GITHUB_REPOSITORY !== 'KombiverseLabs/kombify-workspace' || !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID ?? '')) {
      throw new Error('Native secret-fill run is required');
    }
    const exchanges = [];
    for (const exchangeForm of ['explicit', 'default']) {
      form = exchangeForm; stage = 'admission'; route = undefined; httpStatus = undefined;
      const credential = await admissionReaderCredential(config, { env, fetchImpl, exchangeForm });
      const results = {};
      for (const [endpoint, expected, scope] of [['context', 200, null], ['operations', 403, 'beads:write'], ['config:export', 403, 'beads:import']]) {
        stage = 'scope_request'; route = endpoint; httpStatus = undefined;
        const response = await fetchImpl(`${config.base}/t/${config.tracker}/v0/beads/${route}`, {
          method: 'GET', headers: { Authorization: `Bearer ${credential.token}` },
          redirect: 'error', signal: AbortSignal.timeout(10_000),
        });
        stage = 'scope_response'; httpStatus = response.status;
        if (scope) {
          const challenge = response.headers.get('WWW-Authenticate') ?? '';
          await response.body?.cancel();
          if (response.status !== expected || !/\berror="insufficient_scope"/.test(challenge) || !challenge.includes(scope)) {
            throw new Error('Tracker scope ceiling was not observed');
          }
        } else {
          if (response.status !== expected) { await response.body?.cancel(); throw new Error('Tracker context read refused'); }
          const context = await boundedCredentialJson(response, 64 * 1024);
          const identity = context?.x_identity;
          const subject = `github-exchange:oidc-reader:1252283457:${env.GITHUB_WORKFLOW_REF}:admission:${env.GITHUB_SHA}:environment:privileged-ops`;
          if (identity?.verified_principal?.subject !== subject || identity?.verified_principal?.kind !== 'key' ||
              identity?.authorized_trackers?.length !== 1 || identity.authorized_trackers[0] !== config.tracker ||
              identity.credential_expires_at !== credential.expires_at) throw new Error('Tracker context identity differs');
        }
        results[route] = response.status;
      }
      exchanges.push({ form: exchangeForm, expires_at: credential.expires_at, http: results });
    }
    return { schema: 'kombify.native-tracker-reader-proof.v1', observed_at: new Date().toISOString(),
      source_sha: env.GITHUB_SHA, workflow_ref: env.GITHUB_WORKFLOW_REF, environment: 'privileged-ops',
      run_id: env.GITHUB_RUN_ID, run_attempt: env.GITHUB_RUN_ATTEMPT, tracker: config.tracker, exchanges };
  } catch (error) {
    throw Object.assign(new Error('Native tracker read-only proof failed; inspect protected-job admission and Worker source'),
      { code: 'NATIVE_TRACKER_READER_PROOF_FAILED', diagnostics: {
        stage, ...(form ? { exchange_form: form } : {}), ...(route ? { route } : {}),
        ...(httpStatus === undefined ? {} : { http_status: httpStatus }),
        ...(error instanceof ReaderAdmissionRefusal ? { admission: error.diagnostics } : {}),
      } });
  }
}

// The existing CodeIntel App signs an ephemeral file; its private key stays
// outside the collector. Reader exchanges never enter the host writer cache.
export async function appReaderCredential(config, { env = process.env, fetchImpl = fetch } = {}) {
  if (config.base !== 'https://beads-cloudflare.soulcreek.workers.dev') throw new Error('Untrusted App reader origin');
  const file = env.BEADS_CLOUDFLARE_APP_JWT_FILE;
  if (!file || !isAbsolute(file)) throw new Error('App reader credential file is unavailable');
  const metadata = lstatSync(file);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 16_384 ||
      !credentialFilePrivate(file)) throw new Error('App reader credential file is not protected');
  const jwt = readFileSync(file, 'utf8').trim();
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(jwt)) throw new Error('App reader credential is malformed');
  const response = await fetchImpl(`${config.base}/auth/github`, {
    method: 'POST', headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repository: config.github_repository, tracker: config.tracker, credential_type: 'github-app' }),
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  return { ...(await issuedReaderCredential(response)), appReader: true };
}

async function boundedCredentialJson(response, limit = 4096) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Invalid App reader credential response');
  const chunks = []; let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > limit) { await reader.cancel(); throw new Error('Invalid App reader credential response'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error('Invalid App reader credential response'); }
}

async function issuedReaderCredential(response) {
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Tracker reader exchange refused (HTTP ${response.status})`); }
  const issued = await boundedCredentialJson(response);
  const expires = Date.parse(issued.expires_at);
  if (!/^bcf_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/.test(issued.token ?? '') ||
      !Number.isFinite(expires) || expires <= Date.now() || expires > Date.now() + 60 * 60_000) throw new Error('Invalid App reader credential response');
  return { token: issued.token, expires_at: issued.expires_at };
}

function regularFile(candidate) {
  try {
    const metadata = lstatSync(candidate);
    return metadata.isFile() && !metadata.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Resolve workspace-only scripts/github-app-token.mjs locally, via KOMBIFY_WORKSPACE_ROOT, or from an enclosing/sibling workspace. */
export function resolveGithubAppTokenModule({ moduleUrl = import.meta.url, env = process.env } = {}) {
  const libDir = dirname(fileURLToPath(moduleUrl));
  const candidates = [resolve(libDir, '..', 'github-app-token.mjs')];
  const workspaceRoot = typeof env?.KOMBIFY_WORKSPACE_ROOT === 'string' ? env.KOMBIFY_WORKSPACE_ROOT.trim() : '';
  if (workspaceRoot && !/[\r\n]/u.test(workspaceRoot)) {
    candidates.push(resolve(workspaceRoot, 'scripts', 'github-app-token.mjs'));
  }
  candidates.push(
    resolve(libDir, '..', '..', '..', 'scripts', 'github-app-token.mjs'),
    resolve(libDir, '..', '..', '..', 'kombify-workspace', 'scripts', 'github-app-token.mjs'),
  );
  const seen = new Set();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (regularFile(candidate)) return candidate;
  }
  return null;
}

/** Fresh private identity for one read-only native admission phase; never a writer cache. */
export async function prepareAppReaderFile({ directory, runId, attempt, phase, privateKey, env = process.env }) {
  if (typeof directory !== 'string' || !isAbsolute(directory) || /[\r\n]/u.test(directory) ||
      !/^[1-9][0-9]*$/u.test(runId ?? '') || !/^[1-9][0-9]*$/u.test(attempt ?? '') ||
      !['bootstrap', 'inventory', 'prepare'].includes(phase) || typeof privateKey !== 'string' || !privateKey) {
    throw new Error('App reader custody is unavailable');
  }
  // Projected access clients need no signer unless this explicit native purpose is selected.
  const tokenModule = resolveGithubAppTokenModule({ env });
  if (!tokenModule) {
    throw Object.assign(
      new Error(
        'App reader signing requires workspace-only scripts/github-app-token.mjs, which is unavailable in this checkout; run from kombify-workspace or set KOMBIFY_WORKSPACE_ROOT to a kombify-workspace checkout.',
      ),
      { code: 'APP_READER_SIGNER_UNAVAILABLE' },
    );
  }
  const { appJwt } = await import(pathToFileURL(tokenModule).href);
  if (typeof appJwt !== 'function') {
    throw Object.assign(
      new Error('App reader signing module is invalid: scripts/github-app-token.mjs does not export appJwt.'),
      { code: 'APP_READER_SIGNER_UNAVAILABLE' },
    );
  }
  const jwt = appJwt('4862598', privateKey);
  const file = join(directory, 'window-tracker-reader-' + runId + '-' + attempt + '-' + phase + '.jwt');
  const fd = openSync(file, 'wx', 0o600);
  try { writeFileSync(fd, jwt); fsyncSync(fd); } finally { closeSync(fd); }
  return file;
}

export async function workflowWriterCredential(config, options = {}) {
  const env = options.env ?? process.env;
  if (trackerReaderMode(env) !== 'workflow-writer') throw new Error('Explicit workflow writer identity required');
  return workflowReaderCredential(config, { env, fetchImpl: options.fetchImpl ?? fetch, delayImpl: options.delayImpl ?? delay }, true);
}

async function workflowFetchWithRetry(fetchImpl, url, init, label, delayImpl = delay) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    let failure;
    try {
      const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(20_000) });
      if (response.ok || !WORKFLOW_TRANSIENT_STATUS.has(response.status)) return response;
      await response.body?.cancel();
      failure = new Error(`${label} (HTTP ${response.status})`);
    } catch (error) {
      if (/redirect/iu.test(`${error?.message ?? ''} ${error?.cause?.message ?? ''}`)) throw error;
      failure = error;
    }
    if (attempt === 3) throw failure;
    await delayImpl(attempt * 1000);
  }
}

// A test window runs its lanes on its own branch; the tracker admits that branch to an exact window reader grant only.
const WINDOW_REF = /^refs\/heads\/test-window\/[a-z0-9][a-z0-9-]{0,79}$/;

async function workflowReaderCredential(config, { env, fetchImpl, delayImpl = delay }, write = false) {
  if (config.base !== 'https://beads-cloudflare.soulcreek.workers.dev' ||
      config.github_repository !== 'KombiverseLabs/kombify-workspace' || config.tracker !== 'kombify-workspace' ||
      env.GITHUB_ACTIONS !== 'true' || !(env.GITHUB_REF === 'refs/heads/main' || (!write && WINDOW_REF.test(env.GITHUB_REF ?? ''))) ||
      !/^KombiverseLabs\/[A-Za-z0-9_.-]+$/.test(env.GITHUB_REPOSITORY ?? '') ||
      !env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) {
    throw new Error('Workflow tracker exchange requires a main-branch (or, to read, a test window branch) Actions OIDC identity');
  }
  const identityResponse = await workflowFetchWithRetry(fetchImpl, githubOidcUrl(env.ACTIONS_ID_TOKEN_REQUEST_URL, config.base), {
    headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
    redirect: 'error',
  }, 'Workflow OIDC request refused', delayImpl);
  if (!identityResponse.ok) { await identityResponse.body?.cancel(); throw new Error('Workflow OIDC request refused'); }
  const identity = await boundedCredentialJson(identityResponse, 16_384);
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(identity.value ?? '')) throw new Error('Workflow OIDC identity malformed');
  const response = await workflowFetchWithRetry(fetchImpl, `${config.base}/auth/github`, {
    method: 'POST', headers: { Authorization: `Bearer ${identity.value}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repository: config.github_repository, tracker: config.tracker,
      credential_type: write ? 'github-workflow-writer' : 'github-portfolio-reader', reader: env.GITHUB_REPOSITORY }),
    redirect: 'error',
  }, 'Tracker reader exchange refused', delayImpl);
  return { ...(await issuedReaderCredential(response)), ...(write ? { workflowWriter: true } : { admissionReader: true }) };
}
