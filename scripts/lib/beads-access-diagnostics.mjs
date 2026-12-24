const GUIDANCE = {
  GITHUB_THROTTLED: ['github', 'The GitHub identity is valid but throttled. Retain the sign-in and retry after the reset.'],
  GITHUB_IDENTITY_INVALID: ['github', 'GitHub itself rejected this identity (HTTP 401): it is revoked, expired or not a GitHub REST credential. An Actions OIDC token is never judged here; resolve the next admitted host identity.'],
  GITHUB_IDENTITY_MISSING: ['github', 'Resolve an admitted host GitHub identity or use cached OAuth access.'],
  GITHUB_EXCHANGE_REFUSED: ['exchange', 'The identity is valid but the store policy did not admit it: check the repository permission, the repository-to-tracker mapping and, for Actions runs, that the workflow, ref and event are named in the oidc policy of the repository binding.'],
  ADMISSION_READER_UNAVAILABLE: ['admission-reader', 'Inspect the exact signed caller and reusable-workflow reader grant; no writer or credential-cache fallback was attempted.'],
  MCP_CONNECTOR_REQUIRED: ['oauth', 'No non-interactive route was available. Non-interactive routes the store admits: a GitHub user token (GH_TOKEN or `gh auth login`) of a user with push access, a GitHub Actions OIDC job of a workflow named in the repository binding, or an operator-issued agent key; a GitHub App installation token is not admitted. Interactive: the Beads connector tools, or the device bootstrap with --sign-in.'],
  READ_ONLY_CREDENTIAL_PENDING: ['cache', 'Inspection found no current cached credential. Run the owning repository bootstrap to repair access.'],
  TRACKER_UNAUTHENTICATED: ['context', 'The tracker refused the credential. Resolve access again for this exact owner binding.'],
  TRACKER_FORBIDDEN: ['context', 'The identity cannot access this tracker. Check the repository policy and granted scopes.'],
  TRACKER_THROTTLED: ['context', 'The tracker rate-limited access. Retain the sign-in and wait for the reset.'],
  TRACKER_EGRESS_BLOCKED: ['network', 'This host\'s egress policy does not reach the tracker (agent sandbox). Not a blocker and never a request to allowlist a domain: use the cf-beads MCP connector tools (beads_*) when attached, otherwise write through a typed .beads/requests/<id>.json in your pull request (GitHub bridge, BEADS-REMOTE-WRITE-STANDARD.md "Agents in restricted sandboxes").'],
  TRACKER_UNAVAILABLE: ['context', 'Inspect store health and network reachability; keep the existing credential.'],
  TRACKER_CONTEXT_INVALID: ['context', 'The authenticated context response is invalid; preserve the credential and inspect the store response contract.'],
  TRACKER_IDENTITY_UNVERIFIED: ['context', 'The authenticated context has no verified principal; inspect store identity admission. A worker name cannot supply identity. Non-interactive routes the store admits: a GitHub user token (GH_TOKEN or `gh auth login`) of a user with push access, a GitHub Actions OIDC job of a workflow named in the repository binding, or an operator-issued agent key; a GitHub App installation token is not admitted.'],
  CREDENTIAL_CACHE_INVALID: ['cache', 'Check credential-file format and owner-only permissions. Never print or copy its values.'],
  BINDING_INVALID: ['binding', 'Restore the non-secret binding from its manifest owner. No tracker operation was sent.'],
  ACCESS_UNAVAILABLE: ['access', 'Inspect the host bootstrap, repository policy, protected credential cache, and store reachability. Non-interactive routes the store admits: a GitHub user token (GH_TOKEN or `gh auth login`) of a user with push access, a GitHub Actions OIDC job of a workflow named in the repository binding, or an operator-issued agent key; a GitHub App installation token is not admitted.'],
};

export function trackerAccessCode(status) {
  return status === 401 ? 'TRACKER_UNAUTHENTICATED' : status === 403 ? 'TRACKER_FORBIDDEN'
    : status === 429 ? 'TRACKER_THROTTLED' : 'TRACKER_UNAVAILABLE';
}

/** Classify known failures without echoing exception text, headers, or response bodies. */
export function accessFailureDiagnostic(error) {
  let code = Object.hasOwn(GUIDANCE, error?.code) ? error.code : 'ACCESS_UNAVAILABLE';
  const message = typeof error?.message === 'string' ? error.message : '';
  if (code === 'ACCESS_UNAVAILABLE') {
    if (/^Invalid Kombify tracker binding$/u.test(message)) code = 'BINDING_INVALID';
    else if (/^GitHub (?:trust|credential) file /u.test(message)) code = 'CREDENTIAL_CACHE_INVALID';
  }
  const [stage, advice] = GUIDANCE[code];
  const fields = [`class=${code}`, `stage=${stage}`];
  if (new Set(['cache', 'github', 'github-host', 'broker', 'oauth', 'app-reader', 'admission-reader', 'machine-key']).has(error?.route)) fields.push(`route=${error.route}`);
  if (Number.isInteger(error?.status) && error.status >= 100 && error.status <= 599) fields.push(`http=${error.status}`);
  if (new Set(['timeout', 'network', 'redirect', 'bad_response']).has(error?.failureClass)) fields.push(`transport=${error.failureClass}`);
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(error?.reset ?? '')) fields.push(`retry_after=${error.reset}`);
  return `BEADS_CLOUDFLARE_ACCESS_FAILED ${fields.join(' ')}: ${advice}`;
}

/** Forward only an exact known class/stage pair, never child output or advice. */
export function safeChildAccessFailure(stderr) {
  if (typeof stderr !== 'string') return null;
  for (const line of stderr.split(/\r?\n/u)) {
    const match = /^BEADS_CLOUDFLARE_ACCESS_FAILED class=([A-Z_]+) stage=([a-z-]+)(?:[ :]|$)/u.exec(line);
    if (match && Object.hasOwn(GUIDANCE, match[1]) && GUIDANCE[match[1]][0] === match[2])
      return `BEADS_CLOUDFLARE_ACCESS_FAILED class=${match[1]} stage=${match[2]}`;
  }
  return null;
}
