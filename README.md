# mintlify-docs

[![Maturity: alpha](https://img.shields.io/badge/maturity-alpha-orange.svg)](STATUS.md)

Single source of truth for kombify's anonymous public documentation at
`https://docs.kombify.io`: the published MDX tree, Mintlify navigation
(`docs.json`), the positive publication allowlist (`public-safety-policy.json`)
and the local and live gates. It owns no product code. Internal infrastructure
and operator runbooks stay out.

## Repository Context

| Tab | Content |
| --- | --- |
| Start | Product entry points and current availability. |
| StackKits | Released kits, modules, workflows, CLI and MCP documentation. |
| Homelab | Beta: install, availability, servers, Guard, release-bound API and `homelab api` CLI reference. |
| SpeechKit | Released Windows and macOS betas, voice modes, kombify Box hardware satellite, Go framework. |
| Apps | Cloud, Paperwork, Sites, AI Guide and Workbench (including Supply Dock), and Companion (`apps/`). Seven locales (`en`, `de`, `es`, `fr`, `zh-Hans`, `hi`, `ar`); newly added English guides stay pending translation until the next locale sync. |
| Identity & Access | The identity boundary relevant to StackKits. |
| Changelog | Customer-facing product updates. |

Truth sources, never the retired legacy documentation repository:

- StackKits: public releases and assets (synced into `data/` by generated-only
  pull requests). SpeechKit pages link `releases/latest` and carry no version.
- Homelab: the product contract and preview status, with no public installer
  or source distribution presented. The reference under `homelab/reference/`
  is generated only from `api/surface/openapi.public.yaml` and
  `api/surface/api-surface.json` of a published release
  (`scripts/release-docs.mjs`); without both, it does not exist.
- Workspace standards define documentation and delivery policy and are linked,
  never copied.

## Publication boundary

- `public-safety-policy.json` is the positive allowlist: a page must match an
  approved path or prefix, appear in `docs.json` and pass the forbidden-content
  checks. Hidden navigation and Mintlify authentication do not make a reachable
  file safe.
- A StackKits page needs the current public release as evidence; presence in the
  repository, draft metadata or preview status is not evidence.
- SpeechKit pages link `releases/latest`; labels and claims follow that release.
- The trusted workspace session publisher checks the exact candidate before
  pushing a PR branch, including its provider preview. The merge batch checks
  the complete integration result and conditionally fast-forwards that exact
  commit to `main`, which the native Mintlify integration already publishes.
- Both boundaries read Git blobs and execute no candidate code. Generated
  references and toolchain updates use a clean trusted publisher job with the
  same full-tree validation; generation itself receives no branch-write token.
- Generated AGENTS policy, engineering prose, source binding and test-boundary
  checks remain. After a successful main push the batch reads the serving site back; a readback failure is a warning.
- Delivery observes the native `main` deployment and checks public routes; it
  writes no second deployment branch. Local safety scripts remain projections
  of the workspace validator, refreshed by `scripts/mintlify-public-safety-sync.mjs`.

The cutover and retirement of the old mandatory workflow follow workspace
`CI-CD-PLATFORM-STANDARD.md` §4.0. The reviewed consumer follows #516; ordinary
documentation changes use the same publisher and merge batch afterwards.

## Localization

### OpenAPI prose catalogs

The optional `scripts/i18n/openapi_locale.py` producer binds a catalog to the
exact bytes of the current Gateway or Homelab public OpenAPI projection. It
does not modify either release sync producer, navigation, or the served tree.
Use Python 3.13 in a dedicated virtual environment and install the complete,
hash-locked dependencies with `python -m pip install --require-hashes --only-binary=:all: -r
scripts/i18n/openapi-requirements.lock`. The direct requirements are in
`scripts/i18n/openapi-requirements.txt`; refresh the lock with `uv pip compile
scripts/i18n/openapi-requirements.txt --python-version 3.13 --universal
--generate-hashes --no-header -o scripts/i18n/openapi-requirements.lock`, then
revalidate the producer and its current contracts.
Keep working catalogs and outputs outside this checkout; output files are
created exclusively and never overwrite an existing file. For example:

```text
python scripts/i18n/openapi_locale.py extract gateway <outside-checkout>/gateway.json
python scripts/i18n/openapi_locale.py reconstruct gateway <outside-checkout>/gateway.fr.json <outside-checkout>/gateway.fr.yaml
```

Use `homelab` for the other contract. Extraction creates empty translation
slots; fill and review every entry against the exact source before reconstruction.
Any source-byte change requires a new catalog and review. Duplicate keys or
pointers, incomplete or extra entries, changed source text, empty translations,
changed marked code, URLs, Markdown destinations, HTML tags or named braces,
YAML anchors and aliases, external references, schema base or dynamic resolution
keywords, unknown titles and nonempty
OAuth scope descriptions fail closed. Examples, defaults, enums, extensions and
all other nonselected values remain unchanged; reconstruction validates the
specification and checks parsed parity after restoring the selected source prose.
YAML formatting and comments are not preserved. Unmarked identifiers, commands,
numbers and other placeholder forms still require human review; this check does
not establish translation quality, rendering, release or authorization to
publish a locale. Unsupported OpenAPI prose constructs require explicit support
and review before use.

English is the only language that is written and edited by hand. It is the
source and keeps its URLs (`/stackkits/quickstart`). The other locales (`ar`,
`de`, `es`, `fr`, `zh-Hans`, `hi`; Traditional Chinese is `zh-Hant`, never mapped to
Simplified) are generated from the English pages into `<code>/` folders
(`de/stackkits/quickstart` is served at `/de/stackkits/quickstart`) and arrive
as pull requests that are reviewed and merged like any other change. Nobody
translates a page by hand as a routine and no English change waits for a
translation. A correction that a customer relies on may go into the existing
copies in the same change.

Mintlify's own automatic translation is a paid add-on of its Pro plan with
usage-based AI credits, which is above the documentation budget. The
generation therefore runs as a repository job on kombify's own AI platform;
until that job is merged, the existing locale files stay as they are and new
English pages are reported as pending.

All seven locales (`en`, `de`, `es`, `fr`, `zh-Hans`, `hi`, `ar`) cover the
published tree. Newly added English guides remain pending translation until the
next localization PR arrives.

How the pieces fit:

- Each locale is a language branch in `docs.json` (`navigation.languages`).
  `node scripts/i18n/sync-navigation.mjs <code>` rebuilds a branch from the
  English tree and leaves out pages that have no translated file yet.
- Published locales are listed in `allowedNavigationLanguages` of
  `public-safety-policy.json`, with the localized tab names in
  `allowedNavigationTabs` and `<code>/` in `allowedPagePrefixes`.
- `node scripts/i18n/check.mjs <code>` (part of `mise run check`) validates
  existing translations: required frontmatter, visibility and routing values,
  provenance restrictions, and internal links and anchors. Optional metadata,
  examples and components may differ. Missing counterparts are reported as
  `pending_translation`; presence enforcement via `--strict` is no longer
  supported, and the obsolete `I18N_STRICT` environment variable is ignored
  with a diagnostic. `stale_translation` counts generated reference pages
  whose English source names a newer release or code identifiers the
  translation lacks, and `--list-stale` lists them.
  `node scripts/i18n/gaps.mjs <code>` prints the same queue as Markdown for a
  job summary. Release workflows report it after regenerating their reference.
- Translations retain product names (kombify, StackKits, Homelab, Companion,
  SpeechKit, Paperwork, kombify Cloud, kombify Sites, Simulate, CUE) and point
  internal links to `/<code>/...`.

- Generated English pages (`stackkits/reference/cli/*`,
  `homelab/reference/cli/*`, release pages) are rendered from release data;
  their localized copies arrive with the next translation pull request.

Locale semantics are in `KOMBIFY-DESIGN-SYSTEM-STANDARD.md` §11.

## Runtime

| Concern | Choice |
| --- | --- |
| Site | Mintlify (`docs.json`), hosted at `docs.kombify.io` |
| Toolchain | `mise`, Node 26 default (`Node 24.24.0` for Mint CLI), Mint CLI pinned in `package-lock.json` |
| Validation | PowerShell gates plus `public-safety-policy.json` |
| Analytics | Repository configuration disables Mintlify telemetry; PostHog and PostHog session recording are not configured |

Disabling Mintlify telemetry also disables collection of page feedback. See
[Mintlify's privacy settings](https://www.mintlify.com/docs/integrations/privacy/overview).

## Quick Start

```powershell
mise install
mise run check
mise run ci:bootstrap # networked preparation, before offline acceptance
mise run local:e2e
```

## Common Commands

| Command | Purpose |
| --- | --- |
| `mise run ci:bootstrap` | Frozen npm install of the committed CLI closure, without lifecycle hooks. |
| `mise run dev` | Install the locked CLI and start the local Mintlify preview. |
| `mise run check` | Locale checks, positive scope, navigation, content and local links. |
| `mise run ci:async` / `mise run local:e2e` | Offline policy, navigation, content and internal-link checks, locked `mint validate`, and local HTTP preview smoke. Requires `ci:bootstrap` beforehand. |
| `mise run ci:external-links` | Networked registered-destination checks; writes `.cache/external-links/evidence.json` and fails on any non-pass. Also runs in `delivery.yml` on `workflow_dispatch` for `main`; zero eligible destinations fail. |
| `mise run remote:public-safety` | Deployed route and projection matrix. |
| `mise run postlive:wait-exact-live` | Wait for a successful native `main` deployment at exact `SOURCE_SHA`. |
| `scripts/check-stackkits-release-truth.ps1` | Installer commands on the current public release, no stale lifecycle wording. |
| `scripts/check-stackkits-external-links.ps1` | Registered StackKits destinations offered as publishable literals; owned by `ci:external-links`. |
| `scripts/check-speechkit-release-truth.ps1` | Validate offered SpeechKit claims and mutable download links. |
| `scripts/check-homelab-public-boundary.ps1` | Validate existing generated references against one release and source SHA; reject private API operations. |
| `scripts/check-product-docs-external-links.ps1` | Registered Homelab and SpeechKit destinations offered as publishable literals; owned by `ci:external-links`. |
| `scripts/check-code-example-relevance.ps1` | Executable and structured examples only on pages with a topic-specific workflow or configuration. |
| `scripts/render-api-surface-reference.mjs` | Render a release's OpenAPI and `api-surface.json` into the API and CLI reference; `--check` reports drift. |

The generated reference pages follow the newest published releases once a week: the workspace scheduler Worker starts `delivery.yml` with `release-docs`, which runs `scripts/release-docs.mjs` and opens at most one pull request, so the update costs at most one Mintlify build a week.

| Pages | Source |
| --- | --- |
| StackKits use cases, compatibility, CLI | Release manifests, the CLI reference at the release commit, and the lifecycle feed of that same release; without a matching one every system is `unverified` |
| Homelab API and CLI | `api/surface/` at the newest release tag of `kombifyio/Homelab`; `source_hash` is that public mirror commit |
| Gateway API | `docs/openapi.yaml` at the source commit the live Gateway reports; Gateway makes no GitHub releases. Operations only staff may call are left out: `STAFF_OPERATIONS` in `scripts/render-gateway-api-reference.mjs` lists the reviewed ones, and an unlisted one stops the Gateway update |

A product whose data is missing, rejected or not valid OpenAPI keeps its pages, the others still move, and the run fails with the reason in its summary. To see the result locally in a clean checkout: `node scripts/release-docs.mjs collect --out .tmp/release-data`, then `npm ci --ignore-scripts` and `render --in .tmp/release-data` (`GATEWAY_TOKEN` must read `kombify-Gateway`).

## Telemetry regression journey

Use a deployed PR preview with production analytics initialization in a fresh
private browser context. This public reading flow needs no sign-in. The pinned
development preview is a navigation smoke only: its development mode suppresses
analytics independently of this configuration.

1. Capture network requests from the initial home-page load, then follow the
   published StackKits overview and identity links through the UI.
2. Reload and navigate back. Assert that no request goes to
   `/_mintlify/api/v1/e`, `e.kombify.io` or a PostHog collection endpoint.
3. Assert that `mintlify_anonymous_id` and `mintlify_session_id` are absent
   from browser storage, and that documentation navigation still works.
4. Record the tested source and preview or deployment identity with the
   observations. Page-feedback collection is intentionally disabled with telemetry.

## Documentation

[STATUS.md](STATUS.md) (published and verified now) -
[ROADMAP.md](ROADMAP.md) (milestones) -
[CONTRIBUTING.md](CONTRIBUTING.md) -
[AGENTS.md](AGENTS.md) -
[openwiki/](openwiki/) (generated, non-authoritative agent documentation).

## Standards

- [DOCUMENTATION-STANDARD.md](https://github.com/KombiverseLabs/kombify-workspace/blob/main/DOCUMENTATION-STANDARD.md)
- [KOMBIFY-DESIGN-SYSTEM-STANDARD.md](https://github.com/KombiverseLabs/kombify-workspace/blob/main/KOMBIFY-DESIGN-SYSTEM-STANDARD.md) §11
- [CODE-INTELLIGENCE-STANDARD.md](https://github.com/KombiverseLabs/kombify-workspace/blob/main/platform/standards/CODE-INTELLIGENCE-STANDARD.md) §11

## Issue tracking

```bash
bd ready
bd show <id>
bd update <id> --claim
bd close <id>
```

`ci:bootstrap` installs the locked npm closure and runs `mint:prepare` to fetch
only the v2 client archive pinned in `scripts/mint-client-pin.json` and verify
it against the committed `scripts/mint-version-map.json`. The map is never
fetched at runtime. When updating Mint, match the CLI pin to the lockfile and
refresh the map from `https://releases.mintlify.com/mint-version-map.json`.
Use the maximum client version listed for that CLI. If the maximum is empty,
pin the version in `https://releases.mintlify.com/mint-version.txt` at update
time. Record the SHA-256 and size of the map and the v2 client archive in the
pin. Missing or changed inputs fail closed.

`ci:async` installs from the offline npm cache and uses `scripts/mint-local.mjs`
to run `mint validate` (content, OpenAPI and strict MDX build) and `mint dev`
against the prepared client archive in `~/.mintlify`. Both paths disable CLI
telemetry and auto-updates. The preview runs with a local-only HTTP proxy
configuration so the CLI cannot replace the verified client when a new release
appears. Use `mise run mint:prepare` explicitly before offline work.

`ci:async` never runs external-link probes; it names `ci:external-links` as
the separate coverage owner. External evidence records its source SHA, UTC start
and finish, each destination's final HTTP status or failure class, eligible and
failed counts, and overall result. A failure exits non-zero without retries.
Delivery uploads the evidence even when a destination fails. Its external-links
job fails red independently; publication has no dependency on that job.

The external checks retain their six/nine destination registries as a bounded
coverage scope, not required content. They HEAD only exact registered HTTPS
literals offered in non-ignored MDX or `docs.json` href values; no offered
registered destinations succeeds with `checked: 0`. Fragments are removed;
path case and queries remain significant (a latest-download link is not a
latest-release link). Redirects stay HTTPS without credentials, at most five
hops within the original per-destination timeout; HEAD never downloads assets.
Logs omit query strings and redirect locations.

Literal coverage includes inline/reference Markdown links, autolinks, literal
JSX href attributes (including quoted expressions), and used local default MDX
snippet imports. Comments, frontmatter, inline/fenced code examples, ignored
files and unused snippets are excluded. Discovery and the public-safety MDX
scan include dot-prefixed files because Mintlify serves those pages too; the
privacy scan retains its existing allowlist and forbidden-content checks. A narrow exception retains literal
`curl`/`wget` installer URLs on install/base/cloud.stackkit.cc in shell fences.
Braced MDX expressions are omitted except quoted literal href values. MDX
files declaring exports are reported as unevaluated and skipped, so unused JSX
exports cannot create probes. Per-file diagnostics and aggregate unresolved
expression/exported-module counts are reported separately from offered literals;
values are never logged or evaluated. Dynamic MDX and JavaScript/JSX component
evaluation are outside this scope; this
is not an all-links audit or historical-link crawl. New destinations need an
explicit registry update to receive these network checks.

Remote safety inspects `llms.txt` when present (200), accepts its absence
(404/410), and rejects other statuses or transport failures, as for sitemap.
Private paths and markers still fail when exposed in a present projection.
