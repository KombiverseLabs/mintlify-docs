# Write a StackKits use case

Start with the outcome for the household. Show which parts provide it and
where people have a choice. Someone looking for photos may want to connect
a phone, share one album or display it in the living room. Each should
find a next step without knowing the name of the app.

## Before you write

From the component plan, choose one supported combination and one small,
reversible example. Trace it from the first user action to an independent
check. List what comes with the kit, what the owner must select, what each
person connects and what stays optional. Identify which data would be lost
if the server disappeared. Use this same example on the related pages.

Check the published release catalog for choices, the compatibility table for
the tested version and the released client or CLI for each instruction.
These versions may differ. A listing proves neither a working client nor a
successful restore. Keep source-only features, internal identifiers and
operational evidence out of the published pages.

## Choose a page

| Reader's question | Page to copy or extend | Photos example |
| --- | --- | --- |
| Can I do this, and where do I start? | One guide per intent at `guides/stackkits/use-cases/<intent>.mdx` | [Photos](../guides/stackkits/use-cases/photos.mdx) |
| What does this part do? | One reusable reference per independently useful app under `stackkits/apps/` | [Immich](../stackkits/apps/immich.mdx) |
| What do I tap? | [Client setup guide](client-setup-guides.md) under the intent | [Phone backup](../guides/stackkits/use-cases/photos/phone-backup.mdx#immich-phone) |
| Which parts work together? | Name the default, alternatives and optional extensions in the guide. Link the module and its data sources. | [Photo frame](../stackkits/dashboard-modules/photo-frame.mdx) |
| Who can see this? | Show the smallest safe change, a second viewer check and how to undo it. | [Share one album](../guides/stackkits/use-cases/photos/phone-backup.mdx#immich-albums) |
| What can I ask before connecting an account? | Show a planning question, what to compare the answer with and who approves a change. | [Companion for Photos](../guides/stackkits/use-cases/photos/companion.mdx) |
| How can I tell whether my data is safe? | An in-place app task with a link to recovery for the operator | [Check a photo backup](../guides/stackkits/use-cases/photos/phone-backup.mdx#immich-backup) |

The templates below own the public page structure. Use the same URLs when
updating an existing page. Keep linked headings stable, especially
`#set-it-up`, `#first-use` and `#what-is-backed-up` in English. Use each
locale's actual anchors and check incoming links before renaming a heading.
Replace prompts and omit sections that do not apply.

For a separately operated add-on use its own `stackkits/apps/<app>.mdx`.
For a native dashboard module with independent choices or troubleshooting,
use `stackkits/dashboard-modules/<module>.mdx`. Keep one navigation entry
in the main intent. Put tasks before references in `docs.json`. Link to the
same page from other relevant intents and link back. Keep the provider
in the task name if steps differ, preserve existing slugs, and assign each
new interactive guide a distinct progress ID shared by its translations.

### Use-case guide

Draft in English first and publish the German version alongside it. Keep the
other languages and their navigation unchanged until the next localization pass.
Share a verified, hosted Mintlify URL for owner review. Reserve local preview
addresses for internal checks.

Use one word per sidebar entry. Keep the intent root, each
app, **Guides** and the shared **Technology** group accessible in that order.

Use [Guides](../guides/stackkits/use-cases/photos/guides.mdx) as a directory.
Link straight to each task by its panel ID. Keep shared guidance such as
[photo rights and privacy](../guides/stackkits/use-cases/photos/rights.mdx)
and Companion visible under Guides. Also link it where someone makes the
decision, such as sharing an album. Preserve existing task links and
redirects when consolidating navigation.

Lead with the result the household enjoys. The [Photos overview](../guides/stackkits/use-cases/photos.mdx)
shows a family album using synthetic photos from kombify Brand’s Companion
Moments collection. Describe what happens automatically. Keep one-time
permissions and optional checks in the app guide and reserve infrastructure
diagrams for Technology. Let an existing user pick the app
shown at sign-in. Give a new user one recommendation, its advantage and a
reason to prefer the alternative. Check availability against the released
runtime and the lifecycle evidence for that app. Use the status terms in
the [overview](../guides/stackkits/use-cases/overview.mdx). Keep the app
recommendation here. Put detailed comparisons in Technology → Applications. Changing guides never transfers a library.

Give each provider a stable page. Keep its tasks in place, as in
[Immich](../guides/stackkits/use-cases/photos/phone-backup.mdx) and
[Ente](../guides/stackkits/use-cases/photos/ente.mdx). Each task needs an
action, a visible result and help for a likely failure. Use a button for
a local tab. Use an ordinary link for another page. Put store links,
permissions, recovery advice and Companion prompts where readers need them.
Keep the operator handoff at the existing setup anchor.

Use this structure for one app. Give each tab and panel a unique ID.
Start with **Overview**. Explain the app, show one benefit and give the
reader a direct action. Put project credit, voluntary support and project
links here once, inside this panel. Keep task-specific help and screenshot
attribution with the relevant step. Keep native MDX visible without
JavaScript. Nest each client wizard and its progress ID in its task panel.

```mdx
---
title: "[Application]"
description: "[What people can do in this app]"
sidebarTitle: "[App]"
mode: "wide"
---

import { UseCaseGuide } from "/snippets/use-case-guide.jsx";

<div id="example-guide" className="uc not-prose uc-guide">
<UseCaseGuide id="example-guide" />
<div className="uc-taskbar" role="tablist" aria-label="App tasks">
<button type="button" id="tab-overview" role="tab" data-uc-tab="" aria-controls="overview">Overview</button>
<button type="button" id="tab-connect" role="tab" data-uc-tab="" aria-controls="connect">Connect</button>
<button type="button" id="tab-share" role="tab" data-uc-tab="" aria-controls="share">Share</button>
</div>

<div data-uc-panel="" id="overview" role="tabpanel" aria-labelledby="tab-overview" tabIndex="0">
<div className="uc-heading" role="heading" aria-level="2">What is [Application]?</div>
<p>[Example of the outcome and when to choose this app]</p>
<a data-uc-task="" href="#connect" className="uc-go">Connect</a>
<div className="uc-project">[Credit and links to the project and its contributors]</div>
</div>

<div data-uc-panel="" id="connect" role="tabpanel" aria-labelledby="tab-connect" tabIndex="0">
<div className="uc-heading" role="heading" aria-level="2">[First action]</div>
<p>[Official download, illustrated steps and exact control labels]</p>
<div className="uc-ok">[Expected result on a second device]</div>
<div className="uc-disclosure">
<button type="button" className="uc-summary" aria-expanded="true">[Symptom]</button>
<div className="uc-answer"><p>[First safe check and handoff]</p></div>
</div>
</div>

<div data-uc-panel="" id="share" role="tabpanel" aria-labelledby="tab-share" tabIndex="0">
<div className="uc-heading" role="heading" aria-level="2">[Sharing action]</div>
<p>[Illustrate who sees what, verify with another account and explain how to revoke access.]</p>
</div>
</div>
```

Follow the [client image policy](client-setup-guides.md). Use a labelled
process diagram and official instructions when no verified screenshot is
available. Use local project marks next to the services they identify.
The platform marks in the Photos example come from Simple Icons 11.15.0
(CC0). Trademarks belong to the respective projects.

For a Companion example, copy the Kubi quote and copy button from
[Immich Backup](../guides/stackkits/use-cases/photos/phone-backup.mdx#immich-backup).
Say what is sent, who approves a change and how to verify the result.
Link to the provider’s official instructions, support, source and ways to
contribute. Identify voluntary purchases.

Verify both themes on desktop and phone in Mintlify. Check each tab, arrow
keys, browser history and old deep links. Switching tasks must preserve
the current step and choices. Check the zoom, visible failure advice and
copied text. A tab must never open another page or scroll down to a section.

### Technology

Use the same page titles, sidebar labels and order for every use case.
Keep the shared root at `guides/stackkits/use-cases/<intent>/architecture.mdx`.
The title is **Technology**. Put individual references under their component.
Keep provider details, questions and use-case names out of category titles.

Start with a linked map, as in [Photos](../guides/stackkits/use-cases/photos/architecture.mdx).
Show host requirements at L1, StackKit services at L2 and application options
at L3. Separate installed services from possible configurations. Make the
index follow this order. Retain the existing `interfaces` slug for **Clients**.

| Title | Show first |
| --- | --- |
| Applications | Logos, default, alternatives and optional add-ons |
| Runtime | Service dependencies, jobs, databases, workers and resource needs |
| Configuration | Template, plan, installation and first owner |
| Networking | Service addresses, DNS, proxy, TLS, internal ports and remote access |
| Access | Identity, app access, sharing and denial after revocation |
| Agents | Skills, connectors, consent and allowed actions |
| Clients | Supported platforms, app downloads, web access and actual service addresses |
| Dashboard | Modules, sources, visibility, controls and permissions |
| Storage | Data paths, coverage, exclusions and recovery |
| Maintenance | Health, upgrades, migration limits and recovery checks |

Keep **Components** and **Check** on each topic. Choose the visual for the
decision. The Technology map names the actual deployment, clients, frontend,
backend, internal dependencies and persistent data. Show what runs on the
host and what remains external. Link alternate topologies from that map.
Use a dependency graph for startup, a route diagram for distinct
endpoints, or a sequence diagram for an import when those relationships
matter. A comparison or symptom table can stand on its own. Avoid repeating
the same icon strip on every page. Check readability in both themes and on
a phone. Include a text equivalent for each diagram. A local SVG keeps
the diagram visible without a client-side renderer.

In Applications, compare where originals live, host requirements, optional
features and integration limits. Distinguish an installed provider, an
imported copy and a continuously connected source. Link to the actual
entry point and explain which users see it. Give a concrete action,
an observable result and a safe response to failure. Explain any missing capability. Keep commands and their exact
approvals in the relevant operator topic and `scripts/check-code-example-relevance.ps1`.

For [Clients](../guides/stackkits/use-cases/photos/architecture/interfaces.mdx),
put platform marks and provider-specific destinations first. Distinguish
Android, iOS, web, macOS, Windows and Linux. Label browser access separately
from a native download. Verify official stores and installation-specific
endpoints. Show where the service appears in kombify, what a dashboard can
display, and which actions require opening the app. A store listing never
proves rollout on a household’s kit.


For [Dashboard](../guides/stackkits/use-cases/photos/architecture/dashboard.mdx),
compare one and multiple connected sources. Identify what can actually be
combined, the saved selection and permissions, the active viewer and the
effect of a missing selection. Label conditional Companion prompts, require
the viewer to check the source, and include a live refresh check and undo.
Do not present a proposed action as a verified release feature.


### Component reference

```mdx
---
title: "[How the component helps]"
description: "[What it does within the parent use case]"
sidebarTitle: "[Component name]"
---

[Link the parent intent. State what selects the component and who has access.]

## First use

[Explain where to find it and how to verify access. Distinguish an existing
account from first setup. Say what needs consent or a device step.]

## Which parts do I need?

[Compare the default with optional alternatives by outcome. Link the catalog.
For a dashboard, describe sources, combinations, permitted actions and
shared or wall display visibility. Link the technical page for any conditional
Companion request, live refresh and undo.]

## What is backed up

[Name persistent data, default coverage and omissions. Link the check.
Explain update and recovery limits.]

## If something goes wrong

[For each symptom give the first safe check.]

## If you stop using [component]

[Explain how to disconnect, what remains, and when data could be lost.]
```

### Task page

```mdx
---
title: "[Verb and observable result]"
description: "[What the reader will know or be able to do]"
sidebarTitle: "[Short action]"
---

[Name the person, prerequisites and a safe example. Link the preceding task.]

## [First action]

[Give one action with a visible result. Explain when to stop.]

## [Next action or handoff]

[Name who can continue and what they should see. Link shared procedures.]

## [Verify the result]

[Check independently. Explain what remains unverified, how to retry or undo,
and where to go next. Link the parent use case.]
```

For recovery, distinguish a policy check, a completed backup, a staged
extraction and a working application after restore. State which installation
was tested, which other apps activation affects and whether the copy
survives losing the host. For client setup, use the shared client guide
instead of recreating the interactive steps here.

## When a use case changes

- A new app serving the same intent gets a choice on the existing guide
  and a reusable reference if it has separate settings or failure modes.
- A new adapter for an existing module changes its connections and checks.
  Test one, several, missing and revoked sources. Explain whether a selection
  survives a reconnect. Keep related tasks together on the app page.
- A new independent user goal needs an intent entry, a guide and a first
  task. Background services belong in context unless someone operates them.
- Recheck linked pages, search terms, links into headings, navigation and
  the German version together. Verify that navigation sync preserves the other
  locales. Keep generated references intact.
  Try starting from the overview, an app name and a direct task link.
  Check the first useful action and the return path from each. Verify live
  navigation and search after publication.
