---
title: mintlify-docs Status
last_verified: 2026-12-30
maturity: alpha
---

# mintlify-docs Status

Cloud, Paperwork, Sites, AI Guide and Workbench, and Companion are published as
the Apps tab (`apps/`). All seven locales (`en`, `de`, `es`, `fr`, `zh-Hans`,
`hi`, `ar`) carry the published tree, including Paperwork and French; newly
added English guides remain pending translation until the next locale sync.

## Public surface

- Published at `docs.kombify.io` from this repository via Mintlify.
- Seven tabs (the `docs.json` navigation is the page inventory): Start,
  StackKits (largest; CLI reference generated), Homelab, SpeechKit, Apps,
  Identity & Access, Changelog.
- StackKits: Get started, thirteen use-case guides each nesting the applications that provide them,
  Guides, Platform services, Reference. Use-case, OS-compatibility and
  application-delivery pages come from a strict release-manifest consumer
  (published release assets only, matching schema, tag, source SHAs, digests and
  release URL; internal gate fields and positive OS rows without public receipt
  evidence are rejected). A repository dispatch and a weekly reconciliation open a
  generated-only PR; a release missing either asset shows `DocsSyncPending`.
- Homelab: product and operating boundary including the public, signed
  Windows Beta (`homelab/install-windows`, `homelab/availability`); no
  general-availability claim.
- SpeechKit: generated release block and `releases/latest` download links.
- Identity: one concise concept page plus the generated Gateway API reference,
  bound to a Gateway source snapshot; no internal architecture or runbooks.
- No dependency on the retired legacy documentation repository.

## Safety and delivery

- `public-safety-policy.json` is a positive page-scope allowlist; every MDX
  page must be in the approved scope and in `docs.json`.
- Simulate-as-product, Proxmox, excluded products, internal paths, secret
  material and restricted-content markers fail closed.
- Local E2E with the pinned Mint CLI checks every navigation page and every
  forbidden route over real HTTP; remote checks verify removed direct routes,
  `llms.txt` and sitemap projections after deployment.
- Release-truth gate: the `stackkit.cc` website, installer endpoints, commands
  bound to the synced release snapshot, local-domain wording, and one-line
  installers never perform Apply; a bounded external-link gate covers website,
  installer and immutable release destinations.
- Example relevance: executable and structured blocks only on pages with a
  topic-specific workflow or configuration.
- Promotion waits for a successful Mintlify deployment bound to the exact full
  source commit before the live smoke counts.

## Verified dependencies

| Dependency | State |
| --- | --- |
| StackKits | `data/stackkits/latest.json` names the documented release (`v0.72.54`): the install target the release mirror served at the last sync. Its lifecycle grades appear only while the mirror qualifies that same release. The weekly generated pull request moves it forward, never back. |
| Homelab | Public signed Windows Beta; API and CLI reference synced from release `v0.65.0` (source `2d114fd1f7bf`); `homelab/availability` states the current public boundary. |
| SpeechKit | No version on the pages; they link `releases/latest` (including `kombifyio/Box` for kombify Box). |
| Mintlify CLI / Node | Mint CLI from `package-lock.json` / Node 26 default (`Node 24.24.0` for Mint CLI) through `mise`. |
| Hosting / analytics | Mintlify at `docs.kombify.io`; repository configuration disables telemetry and page-feedback collection. PostHog and session recording are not configured. Anonymous hosted verification on 2026-11-26 found no PostHog or other analytics vendor script in the delivered configuration, the delivered Mintlify analytics feature variants disabled, and no session recording on the sampled pages; `mise run remote:public-safety` passed against the live surface. This is bounded runtime evidence, not a full privacy or accessibility certification. |

## Known issues

- The Homelab Windows installer is a signed Beta (Windows SmartScreen may
  still ask on a new release with few downloads; check the signature and
  published checksums).
- Additional products stay excluded until an explicit public decision and an
  evidence-backed content audit expand the allowlist.
- Newly authored English customer guides may wait for the next localization PR;
  a missing locale counterpart is reported as pending translation, not a
  publication failure.
- The Gateway API reference describes source snapshot `a0e209edbcb1`, not a
  published release; deployed availability is not asserted.

## Verification

`mise run check` (policy, navigation, content, links), `mise run local:e2e` (local
Mintlify runtime), `mise run remote:public-safety` (deployed surface).
