---
type: Documentation Architecture
title: Mintlify site and publication model
description: How this repository turns MDX content and docs.json navigation into the public Mintlify documentation surface, with checkout-backed local validation guidance.
resource: docs.json
tags: [mintlify, publication, docs-json, validation, public-documentation]
---

# Mintlify site and publication model

> **Generated against:** `fc905e821407cc6f74f0252d7724a9a4dcd7cf81`
>
> **Corrected by hand:** 2026-09-17 against `eab170f6ca19c5b135b794d5b8043233cded9ca4`: the generated service-guide pipeline is retired.

## Content model

The repository stores public documentation as `.mdx` files. [`docs.json`](../docs.json) configures the Mintlify site and maps its navigation groups to page identifiers; `scripts/run-local-e2e.ps1` resolves each identifier as `<repository>/<identifier>.mdx`. That means a new public page needs both a valid MDX file and a matching navigation entry when it is intended to be part of the published navigation.

`README.md` calls `docs.json` the public-content allowlist and states that content not ready for anonymous readers should stay outside this repository. This site-delivery rule **publishes the documented product concepts in** [StackKits documentation map](stackkits.md) and [Identity & Access map](identity-access.md), but does not replace the product repositories as their implementation authority.

### Published navigation

| `docs.json` tab | Page family | Current role |
| --- | --- | --- |
| Guides | `index.mdx` | Public landing page and initial StackKits entry points. |
| Identity & Access | `identity/*.mdx` | Three audience layers: overview, technical architecture, and trust/security framing. |
| Changelog | `changelog/overview.mdx` | Dated public product updates. |
| StackKits | `stackkits/**` and `guides/stackkits/**` | Product overview, kits, user journeys, application pages, explanation, and reference material. |

The StackKits tab is broadest and includes kit pages, decision/rollout guides, use cases, application pages, and reference material. [StackKits documentation map](stackkits.md) explains how these pages fit together rather than duplicating the file list.

## Site configuration

`docs.json` contains the Mintlify schema reference, brand properties, visual configuration, navigation, logo/assets, navbar, contextual actions, and footer links. It also contains external destinations such as the dashboard and community links. Treat these as site configuration—not proof that a linked external service has a particular runtime capability.

[`mise.toml`](../mise.toml) supplies the task interface. `package.json` and
`package-lock.json` commit the exact Mint CLI dependency closure; Mint uses Node 24.

## Local checks

| Command | Current checkout-backed behavior |
| --- | --- |
| `mise run ci:bootstrap` | Networked frozen install of the locked Mint CLI, without lifecycle hooks. |
| `mise run dev` | Starts the installed, locked Mintlify local preview. |
| `mise run check` | Locale, public-safety, navigation, content and internal-link checks, without preview. |
| `mise run ci:async` / `mise run local:e2e` | Offline docs gate, locked `mint validate`, and local HTTP preview smoke; requires bootstrap before confinement. |
| `mise run ci:external-links` | Separate networked registered-destination checks with JSON evidence; any non-pass fails. Runs in `delivery.yml` for candidates. |

The offline gate prints the external coverage owner, `ci:external-links`. It
performs no external link requests. The external task retains its bounded
registered-literal coverage and writes `.cache/external-links/evidence.json`;
Delivery uploads that evidence, including failures.

## Change workflow

1. Determine whether the content is anonymous-reader-safe and belongs in this repository (`README.md`).
2. Update or add MDX in the appropriate public domain.
3. Add or adjust its `docs.json` navigation reference if it should be navigable.
4. Run `mise run check`; run `mise run local:e2e` before publication as required by `README.md`.
5. If editing a generated StackKits release page, follow the distinct ownership controls in [content operations](content-operations.md#generated-stackkits-release-pages).

The validation process **is maintained through** [content operations](content-operations.md): scheduled refresh and pull-request workflows separate authored docs from generated StackKits release-page refreshes.

## Where to investigate next

- For MDX content purpose and reader flow, use [StackKits documentation map](stackkits.md) or [Identity & Access map](identity-access.md).
- For changelog context, generated docs, and Git signals, use [content operations](content-operations.md).
- For repository scope, current state, and planned work, return to [OpenWiki quickstart](quickstart.md).
