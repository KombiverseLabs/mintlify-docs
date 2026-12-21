// Reconciliation of an uncertain workflow dispatch (platform-hhndok).
//
// `POST .../dispatches` can answer HTTP 5xx, or lose its answer on the network,
// after GitHub already created the child (Gateway Delivery 50460469569, lane
// "publish · knowledge-worker": 500 at 07:49:47Z while child 50461831563 was
// created and never queued). The dispatch is never repeated. Instead the one
// child GitHub may have created is looked up by its dispatch correlation, and
// only a unique, fully correlated, started-or-queued child is bound exactly like
// an acknowledged one. Every other outcome fails with a definite class:
//
//   delivery.dispatch-child-not-created  no workflow_dispatch child of that workflow, ref and
//                                         dispatching actor exists after the visibility window
//   delivery.dispatch-child-unbound      a child exists but cannot be bound (reason=ambiguous,
//                                         shared_workflow, run_name_uncorrelated, actor_unverified,
//                                         never_queued, not_started, listing_incomplete,
//                                         listing_unreadable, jobs_unreadable, slot_inventory_unavailable,
//                                         bound_inventory_unreadable)
//
// `scripts/delivery-retry.mjs` reads both codes.

export const DISPATCH_NOT_CREATED = 'delivery.dispatch-child-not-created';
export const DISPATCH_UNBOUND = 'delivery.dispatch-child-unbound';
// A dispatch acknowledged late is visible well within this bound; it equals the
// grace the acknowledged-run read already allows.
export const RECONCILE_WINDOW_MS = 90_000;
const POLL_MS = 5_000;
// Runner and GitHub clocks differ by well under this.
const CLOCK_SKEW_MS = 5_000;
const LIST_LIMIT = 100;

export class DispatchReconciliationError extends Error {
  constructor(code, detail, extra = {}) {
    super(`${code}: ${detail}`, extra.cause === undefined ? undefined : { cause: extra.cause });
    this.name = 'DispatchReconciliationError';
    this.code = code;
    this.producingFailure = true;
    const { cause, ...rest } = extra;
    Object.assign(this, rest);
  }
}

// Only these answers leave the dispatch outcome unknown: a 5xx, or a request whose
// answer was lost (the write client names it `delivery.dispatch-outcome-unknown`).
// A 4xx rejected the request, so GitHub created nothing and nothing is reconciled.
export function dispatchOutcomeUncertain(error) {
  if (Number.isInteger(error?.httpStatus)) return error.httpStatus >= 500 && error.httpStatus <= 599;
  return typeof error?.message === 'string' && error.message.startsWith('delivery.dispatch-outcome-unknown');
}

// The operation summary keeps one line of at most 500 characters and its sanitizer replaces URLs and
// long slash-joined names, so identity is named in short plain fields.
const where = (repository, workflow, ref) => `repository=${repository} workflow=${workflow} ref=${ref}`;

// Candidates of one dispatch: runs of the step's workflow and ref, created since the dispatch began, by
// the dispatching actor, that no binding of this parent already names. A candidate is `strong` when its
// title carries the release id the lane passed as `delivery_release_id` (GitHub exposes a run's inputs
// only through its run-name; a run it never initialized shows the plain workflow name and stays weak).
export function dispatchCandidates({ runs, owner, repository, workflow, ref, startedAtMs, actor, releaseId, excludeRunIds = new Set() }) {
  const path = `.github/workflows/${workflow}`;
  return runs.filter(run => run?.event === 'workflow_dispatch' && String(run.path ?? '').split('@')[0] === path &&
    run.head_branch === ref && Number.isSafeInteger(run.id) && run.id > 0 && !excludeRunIds.has(run.id) &&
    run.repository?.full_name === `${owner}/${repository}` &&
    Date.parse(run.created_at) >= startedAtMs - CLOCK_SKEW_MS &&
    run.actor?.type === 'Bot' && (actor === null || run.actor.login === actor))
    .map(run => ({ run, strong: typeof releaseId === 'string' && releaseId !== '' && String(run.display_title ?? run.name ?? '').includes(releaseId) }));
}

// One complete listing is `bind` for exactly one strong candidate with a verified actor, `none`, `pending`
// (one weak candidate: GitHub may not have evaluated its run-name yet, so only the deadline decides) or
// `unbound` with its reason. A shared workflow never binds: a sibling slot's run is indistinguishable.
export function selectDispatchedChild({ shared = false, ...input }) {
  const candidates = dispatchCandidates(input);
  if (!candidates.length) return { kind: 'none' };
  if (shared) return { kind: 'unbound', reason: 'shared_workflow', run: candidates.length === 1 ? candidates[0].run : undefined, candidates };
  if (candidates.length > 1) return { kind: 'unbound', reason: 'ambiguous', candidates };
  const [{ run, strong }] = candidates;
  if (input.actor === null) return { kind: 'unbound', reason: 'actor_unverified', run, candidates };
  if (!strong) return { kind: 'pending', reason: 'run_name_uncorrelated', run, candidates };
  return { kind: 'bind', run, candidates };
}

// `read(url)` is one authenticated GET (the poll loop owns the window, a failed read is a refusal).
// `context.sharedWorkflow(owner, repository, workflow)` says whether another slot of the Delivery dispatches
// the same workflow; `context.boundRunIds()` lists the child runs this parent's bindings already name. Both
// are read only once a candidate exists; without them nothing is bound. A listing that is not complete
// cannot prove uniqueness or absence, so it is refused instead of paged around.
export async function reconcileUncertainDispatch({ read, owner, repository, workflow, ref, startedAtMs, actor = null, releaseId,
  cause, context = null, windowMs = RECONCILE_WINDOW_MS, now = Date.now, pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
  require = () => {} }) {
  const base = `https://api.github.com/repos/${owner}/${repository}/actions/workflows/${encodeURIComponent(workflow)}/runs`;
  const query = new URLSearchParams({ event: 'workflow_dispatch', branch: ref,
    created: `>=${new Date(Math.max(0, startedAtMs - CLOCK_SKEW_MS)).toISOString().replace(/\.\d{3}Z$/, 'Z')}`, per_page: String(LIST_LIMIT) });
  const deadline = now() + windowMs;
  const how = Number.isInteger(cause?.httpStatus) ? `HTTP ${cause.httpStatus}` : 'a lost answer';
  const subject = where(repository, workflow, ref);
  const origin = cause?.cause ?? cause;
  const unbound = (reason, detail, extra = {}) => new DispatchReconciliationError(DISPATCH_UNBOUND,
    `reason=${reason} ${extra.childRunId ? `child_run=${extra.childRunId} ` : ''}${subject} answered ${how}; ${detail}`, { reason, ...extra });
  // A failed read keeps the dispatch's own answer (its message names the transport fault) and its cause chain.
  const unreadable = (reason, error, extra = {}) => new DispatchReconciliationError(DISPATCH_UNBOUND,
    `reason=${reason} ${extra.childRunId ? `child_run=${extra.childRunId} ` : ''}${subject}; ${cause?.message ?? `dispatch answered ${how}`}`,
    { reason, cause: origin, outcome: cause, readError: error?.message, ...extra });
  let bound = null;
  for (;;) {
    require('reconcile dispatch', POLL_MS);
    let listing;
    try { listing = await read(`${base}?${query}`); } catch (error) { throw unreadable('listing_unreadable', error); }
    if (!Array.isArray(listing?.workflow_runs) || !Number.isSafeInteger(listing.total_count) || listing.total_count > LIST_LIMIT ||
        listing.workflow_runs.length !== listing.total_count) {
      throw unbound('listing_incomplete', 'the child inventory cannot prove one child');
    }
    const selection = { runs: listing.workflow_runs, owner, repository, workflow, ref, startedAtMs, actor, releaseId };
    let found = selectDispatchedChild({ ...selection, shared: false });
    if (found.kind !== 'none') {
      if (typeof context?.sharedWorkflow !== 'function' || typeof context?.boundRunIds !== 'function') {
        throw unbound('slot_inventory_unavailable', 'the Delivery slot inventory is unavailable, so a child cannot be told from a sibling slot\'s');
      }
      try { bound ??= await context.boundRunIds(); } catch { throw unbound('bound_inventory_unreadable', 'this parent\'s dispatch bindings cannot be read'); }
      found = selectDispatchedChild({ ...selection, excludeRunIds: bound, shared: context.sharedWorkflow(owner, repository, workflow) === true });
    }
    if (found.kind === 'unbound') {
      throw unbound(found.reason, `${found.candidates.length} candidate(s); the child cannot be bound and the dispatch will not be repeated`,
        { childRunId: found.run?.id });
    }
    let waiting = found.kind === 'pending' ? { reason: found.reason, run: found.run } : null;
    if (found.kind === 'bind') {
      const { run } = found;
      // Only a started child, or a queued one that has a job, is bound. GitHub reports a created run it never
      // queued as `queued` with no job at all; such a run cannot start or be cancelled.
      if (run.status === 'in_progress' || run.status === 'completed') return run.id;
      if (run.status === 'queued') {
        let jobs;
        try { jobs = await read(`https://api.github.com/repos/${owner}/${repository}/actions/runs/${run.id}/jobs?per_page=1`); }
        catch (error) { throw unreadable('jobs_unreadable', error, { childRunId: run.id }); }
        if (!Number.isSafeInteger(jobs?.total_count)) throw unbound('jobs_unreadable', 'the child\'s jobs cannot be read', { childRunId: run.id });
        if (jobs.total_count > 0) return run.id;
        waiting = { reason: 'never_queued', run };
      } else waiting = { reason: 'not_started', run };
    }
    if (now() >= deadline) {
      if (waiting) {
        throw unbound(waiting.reason, `${waiting.reason === 'never_queued' ? 'GitHub created the child but never queued it (0 jobs); ' : ''}it is not bound and the dispatch will not be repeated`,
          { childRunId: waiting.run.id });
      }
      throw new DispatchReconciliationError(DISPATCH_NOT_CREATED,
        `no workflow_dispatch child (${subject}) by ${actor ?? 'any bot'} exists ${Math.round(windowMs / 1000)}s after the dispatch answered ${how}; nothing was bound and the dispatch will not be repeated`);
    }
    await pause(Math.min(POLL_MS, deadline - now()));
  }
}
