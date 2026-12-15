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
| What do I tap? | [Client setup guide](client-setup-guides.md) under the intent | [Phone backup](../guides/stackkits/use-cases/photos/phone-backup.mdx) |
| Which parts work together? | Name the default, alternatives and optional extensions in the guide. Link the module and its data sources. | [Photo frame](../stackkits/dashboard-modules/photo-frame.mdx) |
| Who can see this? | Show the smallest safe change, a second viewer check and how to undo it. | [Share one album](../guides/stackkits/use-cases/photos/share-album.mdx) |
| What can I ask before connecting an account? | Show a planning question, what to compare the answer with and who approves a change. | [Companion for Photos](../guides/stackkits/use-cases/photos/companion.mdx) |
| How can I tell whether my data is safe? | A task page under the intent for a distinct decision or failure | [Check a photo backup](../guides/stackkits/use-cases/photos/check-backup.mdx) |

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

Use **one word** per group and sidebar label in the use-case branch, including
the use case itself. Localize the label, keep slugs stable and write descriptive
page titles. Put everyday tasks first. Reserve the last nested group for
**Technology** (**Technik** in German). Keep the landing page short enough
to find the first action and its check together. Keep the existing setup
anchor as the handoff to the operator.

Copy [Photos](../guides/stackkits/use-cases/photos.mdx) for the responsive
layout. The checkboxes are a local self-check. They read no account data,
save no state and make no claim about the server.

```mdx
---
title: "[What the reader wants to do]"
description: "[Everyday result and who controls it]"
sidebarTitle: "[Intent]"
mode: "wide"
keywords: ["[Goal]", "[App]", "[Search term]"]
---

<div className="sk-case not-prose">
<div className="sk-grid">
<div className="sk-box">
<div className="sk-head"><strong>[Try one item]</strong><a href="/client-task">[Connect a device]</a></div>
<label><input type="checkbox" /><span>[Check access.]</span></label>
<label><input type="checkbox" /><span>[Try a small reversible action.]</span></label>
<label><input type="checkbox" /><span>[Confirm the result independently.]</span></label>
<div className="sk-hint">Mark each step yourself. This page cannot read your data.</div>
<div className="sk-done" role="status">[What to check next.]</div>
</div>
<div className="sk-box">
<div className="sk-head"><strong>What would you like to do?</strong></div>
<div className="sk-task"><a href="/task">[Share one item]</a></div>
<div className="sk-task"><a href="/check">[Check a backup]</a></div>
</div>
</div>
</div>

[Give one limit or precaution before the next action.]

## Set it up

[What an existing user needs and where to find the app.]

[Set up the server](/configuration) · [Technology](/architecture)
```

### Technology

Use `guides/stackkits/use-cases/<intent>/architecture.mdx` as the group
root. Like [Photos](../guides/stackkits/use-cases/photos/architecture.mdx),
show the user goal, success test and limits, the layer responsibilities
and a linked component index. L1 supplies host prerequisites. Identify what
the selection binds in L2 and installs in L3. Name any actual host changes.

Create one page per applicable subject under `<intent>/architecture/`.
Use the following checklist to choose the pages. A row is a reader's
decision or check. Keep reusable app and module references in their original
location and link them from the relevant page.

| Sidebar | Question for the page |
| --- | --- |
| Applications | Which app is selected, which alternatives replace it and which extensions are optional? |
| Runtime | Which containers, jobs, databases, caches and workers run, and with what resources? |
| Configuration | Which template, defaults, settings, first owner, secret handling and plan checks apply? |
| Networking | Which address, DNS, proxy, TLS, internal port and remote access rule apply? |
| Access | What enforces identity, SSO, isolation, sharing and denial after revocation? |
| Agents | Which skill, connector, API or automation is available, who consents and what can it change? |
| Interfaces | What do the client, browser, display and widgets show on first use? |
| Dashboard | Which module, adapters, binding and authorized agent actions work for this viewer? |
| Storage | Which volumes survive removal, what is excluded and what proves recovery? |
| Maintenance | How are monitoring, upgrades, migration limits, rollback and retests checked? |

Use a short role table or data path and a **Check** section. Show one action,
an observable result and the first safe response to failure. Link the task
and the index. Keep commands on the page where the operator needs them.
Check the released flags and keep each inline example approval scoped to
that exact command and path in `scripts/check-code-example-relevance.ps1`.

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
  survives a reconnect. A new task needs its own page only if the actions differ.
- A new independent user goal needs an intent entry, a guide and a first
  task. Background services belong in context unless someone operates them.
- Recheck linked pages, search terms, links into headings, navigation and
  translated copies in every served locale. Keep generated references intact.
  Try starting from the overview, an app name and a direct task link.
  Check the first useful action and the return path from each. Verify live
  navigation and search after publication.
