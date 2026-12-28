# AGENTS.md - mintlify-docs

Public Mintlify documentation for kombify (Tier 1). `docs.json` is the
navigation source of truth; pages are MDX files.

<!-- BEGIN GENERATED: elastic-development-throughput kombify-throughput-policy-sync -->
> Generated from workspace `AGENTS.md` `## Kombify Development Standard` (`mise run agents:throughput:sync`). Do not edit here.
## Kombify Development Standard
- Binding: `CONSTITUTION.md` rules 12 to 16, detail in `DEVELOPMENT-THROUGHPUT-STANDARD.md` ("Development feedback loop") and skill `kombify-development:kombify-fast-development`. Until 1.0 current producers and consumers cut over together without shims or dual paths; only a production schema shared by running revisions uses expand then contract (D-2026-11-02-01).
- **Existential Workflow & Test Freeze (D-2026-12-21-09, D-2026-12-21-05, D-2026-12-21-06):** NEVER create, restore, or fan out a GitHub Actions workflow, cron schedule, push/PR trigger, or test suite without explicit owner approval. Hard limits: <=30 automatic workflows, <=120 manual workflows; Top 15 <=100 min/day, #16-30 <=50 min/day, #31+ <=10 min/day. Never shorten real compile timeouts; eliminate waits, non-essential steps, or run frequency instead.
- Downloads and artifact delivery apply the absolute [Render download prohibition](https://github.com/KombiverseLabs/kombify-workspace/blob/main/CI-CD-PLATFORM-STANDARD.md#render-download-prohibition) while coding and at deployment admission, in every product and environment.
<!-- END GENERATED: elastic-development-throughput kombify-throughput-policy-sync -->

<!-- BEGIN GENERATED: planning-policy kombify-agent-policy-sync -->
> Generated from workspace `AGENTS.md` (`mise run agents:planning:sync`). Do not edit here; run workspace scripts from workspace root (`session-publish.mjs --repo <abs-checkout>`, paths relative to that checkout; "Start" refers to workspace `AGENTS.md`).
## Owner Rules
- Before the first action read Agent Home `standards/rules.md` (`Soulcreek/agent-home`) once. A complete `KOMBIFY_OWNER_RULES` hook payload counts. If missing or truncated, run `node scripts/kombify-bootstrap.mjs rules`. If unavailable, follow this file and report the gap once.
## Planning System Policy
- For overall progress or the next implementation package, read the relevant M milestone and primary AP in workspace `OVERALL-ROADMAP.md`, then its current owning Beads issue, parent and actual dependencies. Product `ROADMAP.md` files own capability commitments; Beads owns executable status and claims. Workspace `ROADMAP.md` and `central:C<n>` labels are historical phase references, not the current execution order or progress measure (D-2026-11-07-01). Detail: `ISSUE-FLOW-STANDARD.md` "Task context and completion".
## Beads Remote Write Policy
- Mutate Beads only through `mise --cd <workspace-root> run beads:write --repo <manifest-id> -- <bd args>` and require `BEADS_REMOTE_WRITE_OK ... tracker=cloudflare`. Detail: workspace `BEADS-REMOTE-WRITE-STANDARD.md`.
## Public Beta Drift Guard
- Name the slice before feature work, fail closed on a missing prerequisite, record bundled binaries in `THIRD-PARTY-NOTICES.md` and keep the tracker current: workspace `DEVELOPMENT-THROUGHPUT-STANDARD.md` "Drift guard"; scheduled jobs and the workflows a session may dispatch: workspace `CI-CD-PLATFORM-STANDARD.md`.
## Git And Completion
- Work on the synced `main` or your own worktree (rule 5, D-2026-10-26-26). Publishing and the merge route: Start 4.
- Stable ships only through skill `.agents/skills/kombify-ship/SKILL.md` and `CI-CD-PLATFORM-STANDARD.md` §4.6. Pre-1.0 the slot ships every product (D-2026-10-31-02); a session runs `mise run release:attended -- --go D-2026-10-31-02` only when the owner asks. From 1.0 only the owner's go ships (D-2026-10-20-07, D-2026-10-26-27) or a passed test window for the products it tested (D-2026-10-26-12); a `RELEASE_BLOCKER` goes to the owner in the same turn.
- Report committed, merged, deployed and live state separately, with evidence (rule 9).
<!-- END GENERATED: planning-policy kombify-agent-policy-sync -->

## Sources

- Workspace `DOCUMENTATION-STANDARD.md` (tier model, Tier-1 rules, Brand bind)
  and `PLATFORM-STRATEGY.md` (product naming, public/internal boundaries);
  its "Repository Documentation" section for root metadata.
- Publication: workspace `CI-CD-PLATFORM-STANDARD.md` §4.0, executed by
  the workspace publisher before a branch is pushed and the batch before `main` moves.
  Local safety scripts are projected by workspace `scripts/mintlify-public-safety-sync.mjs`.

## Working Rules

- Register every new page in `docs.json`; verify every navigation target
  exists as an `.mdx` file.
- Public only: no internal runbooks, server access, secrets, operator-only MCP
  details or private customer data.
- Use lowercase `kombify` unless quoting a proper name or code identifier; keep
  product names and public URLs consistent with current standards.
- Link standards instead of copying them; implementation-specific docs stay in
  the owning product repository.
- Client setup guides for non-technical readers follow
  `docs-guidelines/client-setup-guides.md` (component
  `snippets/client-setup-guide.jsx`, screenshots from
  `scripts/guide-screenshots/`).

## Verification

Run applicable cheap checks for the changed source. Hosted acceptance belongs
to M13; use `mise run ci:async` / `mise run local:e2e` only when that acceptance is
in scope. This gate is offline: prepare the locked CLI with `ci:bootstrap` before
confinement. External destinations belong to the networked `ci:external-links`
task in `delivery.yml`, with JSON evidence and a non-zero exit on any non-pass. Publish
through the workspace session publisher; the merge batch handles source PRs,
and the trusted validator checks the exact tree before native `main` advances.

<!-- BEGIN GENERATED: beads-cloudflare-access -->
## Cloudflare Beads access
- Binding: `.kombify/beads-cloudflare.json`. On new hosts/clones run `node scripts/beads-cloudflare-access.mjs` and require `BEADS_CLOUDFLARE_ACCESS_OK` (auto-resolves via GitHub identity, OIDC in CI, or the workspace's `beads-session.yml` in proxied cloud sessions, for the `kombify-workspace` tracker only; rerun before reporting a blocker).
- On `class=TRACKER_EGRESS_BLOCKED`, use `cf-beads` MCP or `.beads/requests/<id>.json` in your PR (never ask to allowlist a domain).
- Cloudflare is sole operational authority (no Dolt/local fallback, no replaying uncertain writes); mutate only via `beads:write` with remote readback. Ref: `BEADS-REMOTE-WRITE-STANDARD.md`; regen: `scripts/repo-context-sync.mjs --repo mintlify-docs --beads-only`.
<!-- END GENERATED: beads-cloudflare-access -->

<!-- BEGIN GENERATED: kombify-bootstrap -->
## Repository bootstrap
- Cloud session without a `kombify-workspace` checkout beside this one: before any other step attach it (`add_repo`, KombiverseLabs/kombify-workspace), clone it beside this checkout, run `node ../kombify-workspace/scripts/kombify-up.mjs --profile cloud` (tools and tracker access, about a minute; `pending` for steps that need a secret store is normal there) and read its `AGENTS.md`.
- Agent Home (`repo_root` in `~/.agents/agent-home/state.json`, fallback `~/.agent-home`): read `standards/rules.md` every session, `standards/core.md`, `START.md` and `skills/routes.md` per step; Kombify `CONSTITUTION.md` and workspace instructions win in Kombify.
- `scripts/kombify-bootstrap.mjs` (`SECRETS-ACCESS-STANDARD.md` §2): `--install` refreshes Agent Home/installer/doctor; `context [--check]` inspects receipts; `--home`/`--agents` select target; `--require-go` when Go is needed; `run --only NAME,NAME -- <cmd>` gives one command its values from 1Password (missing tokens are never blockers).
- Codex staff MCP: `node scripts/kombify-bootstrap.mjs mcp --mcp-host codex --install` (explicit repair only; hooks never run it).
- Private `@kombiverselabs` packages live vendored in `vendor/npm/` (§8; update via `kombify-bootstrap.mjs packages -- node scripts/kombify-vendor-packages.mjs` + `pnpm install`). Multi-repo cloud sessions run bootstrap directly.
<!-- END GENERATED: kombify-bootstrap -->
