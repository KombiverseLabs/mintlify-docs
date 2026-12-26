import { canonicalDigest, GENERATOR } from './validation.mjs'
import { EVIDENCE_KITS, EVIDENCE_REASONS, RETAINED_FILES_SCOPE } from './evidence.mjs'

// Grade wording shared verbatim with stackkit.cc/compatibility and StackKits
// docs/OS_COMPATIBILITY.md.
const GRADE_MEANINGS = [
  ['supported', 'Every lifecycle phase passed in the newest run on this release.'],
  ['preview', 'Install through verify passed in the newest run; a later phase failed.'],
  ['unverified', 'No completed run on this release yet, or the newest run failed before verify.'],
]
const BEST_ENVIRONMENT = 'Operating-system and hypervisor rows show the best result across the environments tested on this release; Kits by environment lists each environment on its own.'

function runtimeObservationsMarkdown(release, evidence) {
  if (!evidence.runtimeObservations?.length) return ''
  let text = '\n## Recorded product journeys\n\nThese observations preserve the original tested artifacts. They do not establish operating-system or hardware-model support. Fresh virtual-machine flows do not prove retained-state modular changes.\n\n'
  text += `Requested release: ${md(release.tag)}. Reference scope: ${md(evidence.referenceBinding.scope)}.\n\n`
  if (evidence.windowCoverage) {
    const coverage = evidence.windowCoverage
    text += `Original test window: ${coverage.declared} declared journeys, ${coverage.passed} passed, ${coverage.pending} pending, ${coverage.failed} failed. These are the original window outcomes; pending obligations do not imply a product execution or operating-system support.\n\n`
    text += '| Original coverage obligation | Original outcome |\n| --- | --- |\n'
    for (const row of coverage.obligations) text += `| ${md(row.suite)} | ${md(row.result)} |\n`
    text += '\n'
  }
  text += '| Subject | Tested release | Execution | Applicability to requested release | Current result | Verified operations |\n| --- | --- | --- | --- | --- | --- |\n'
  for (const row of evidence.runtimeObservations) {
    const requestedMatches = evidence.referenceBinding.requestedRelease === release.tag && evidence.referenceBinding.sourceCommit === release.sourceSha
    const applicability = requestedMatches ? row.applicability : row.testedRelease && row.testedRelease !== release.tag ? 'historical' : 'unbound'
    const current = requestedMatches ? row.currentResult : 'NOT_RUN'
    const subject = row.subject.kind === 'StackKitUseCase'
      ? `${row.subject.useCase}${row.subject.platform ? ` (${row.subject.platform})` : ''}${row.operationScope === RETAINED_FILES_SCOPE ? ' (retained selective removal)' : ''}`
      : 'Selfhost + Guard (virtual machine)'
    text += `| ${md(subject)} | ${md(row.testedRelease ?? 'unbound')} | ${md(row.executionState)} | ${md(applicability)} | ${md(current)} | ${md(row.operations.filter(operation => operation.status === 'passed').map(operation => operation.name).join(', '))} |\n`
  }
  return text
}

function evidenceNote(row) {
  if (row.grade === 'supported' && row.verifiedPhases?.includes('lan-access')) return 'All lifecycle phases passed; local service addresses answered from the home network'
  if (row.grade === 'supported') return 'All lifecycle phases passed'
  return row.reasonCodes.map(code => EVIDENCE_REASONS[code]).join('; ')
}

function withoutLane(row) {
  return row.grade === 'unverified' && row.reasonCodes.includes('no-automated-lane')
}

function md(value) {
  return String(value).replaceAll('|', '\\|').replaceAll('{', '&#123;').replaceAll('}', '&#125;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function provenance(title, description, icon, contentHash, sourceHash) {
  return `---\ntitle: "${title}"\ndescription: "${description}"\nsidebarTitle: "${title}"\nicon: ${icon}\ngenerated: true\ngenerated_by: "${GENERATOR}"\ncontent_hash: "${contentHash}"\nsource_hash: "${sourceHash}"\n---\n\n`
}

function releaseLink(tag) {
  return `[${tag}](https://github.com/kombifyio/StackKits/releases/tag/${tag})`
}

// A null recommendation is a fact, not a gap: no release has passed every
// declared lane yet, so the page says that the install command installs the
// newest release and names no release as recommended.
function recommendedReleaseMarkdown(recommendation) {
  if (!recommendation) return 'The recommended release could not be read when this page was generated; the public install command asks the release mirror itself and prints the release it installs.\n\n'
  if (!recommendation.tag) {
    const newest = recommendation.newest ? releaseLink(recommendation.newest) : 'the newest release'
    return `No release has passed every declared test lane yet, so no release is recommended: the public install command installs ${newest} and says that no release is recommended.\n\n`
  }
  return `The recommended release is ${releaseLink(recommendation.tag)}: the newest release on which every declared test lane passed. The public install command installs it. [stackkit.cc/compatibility](https://stackkit.cc/compatibility) shows the live value with the lane results behind it.\n\n`
}

function gradeMeanings() {
  return GRADE_MEANINGS.map(([grade, meaning]) => `- \`${grade}\`: ${meaning}\n`).join('')
}

// Evidence trails the newest release until its lifecycle runs are projected;
// the pages name the release the rows show instead of re-grading them.
function pendingProjection(release, evidence) {
  if (evidence.stackkitsVersion === release.tag) return ''
  return `<Note>\nLifecycle runs for ${release.tag} are not projected yet; rows show ${evidence.stackkitsVersion}, the newest projected release.\n</Note>\n\n`
}

// The compatibility pages are bound to the recommended release (PB-1), so a
// newer release in the catalog neither re-grades nor replaces their rows.
function boundReleaseNote(release, latestTag) {
  if (!latestTag || latestTag === release.tag) return ''
  return `The rows on this page are bound to the recommended release ${releaseLink(release.tag)}, not to the newer release ${releaseLink(latestTag)} that the use-case catalog shows.\n\n`
}

function renderOperatingSystems(release, compatibility, evidence, recommended = null, latestTag = null) {
  if (!evidence || evidence.stackkitsVersion !== release.tag) {
    let page = provenance('OS compatibility', `Operating systems declared as targets of StackKits ${release.tag}, with the status of the lifecycle evidence for each.`, 'server', compatibility.contentDigest, release.publicSourceSha)
    page += `These operating systems are declared targets of ${releaseLink(release.tag)}. Lifecycle evidence for this release has not been projected yet, so every row is \`unverified\` and no system is advertised as supported.\n\n`
    page += recommendedReleaseMarkdown(recommended)
    page += boundReleaseNote(release, latestTag)
    if (evidence) page += `The newest stored lifecycle projection covers ${releaseLink(evidence.stackkitsVersion)}. Its results do not establish support for ${release.tag}.\n\n`
    page += '| Operating system | Version | Tested architecture | Status | Evidence |\n| --- | --- | --- | --- | --- |\n'
    for (const row of compatibility.compatibility.os) {
      page += `| ${md(row.name)} | ${md(row.version)} | — | \`unverified\` | Not projected |\n`
    }
    page += '\n[stackkit.cc/compatibility](https://stackkit.cc/compatibility) shows the automated lifecycle runs as they are projected. Run `stackkit compat` on a host for non-destructive diagnostics; a diagnostic result alone does not establish lifecycle support.\n'
    if (evidence) page += runtimeObservationsMarkdown(release, evidence)
    return page
  }
  let page = provenance('OS compatibility', `Operating system support for StackKits ${evidence.stackkitsVersion}: the status and lifecycle evidence of each system tested on this release.`, 'server', canonicalDigest(evidence), release.publicSourceSha)
  page += pendingProjection(release, evidence)
  page += recommendedReleaseMarkdown(recommended)
  page += boundReleaseNote(release, latestTag)
  page += `Rows are projected from the automated lifecycle runs of StackKits ${releaseLink(evidence.stackkitsVersion)} on fresh virtual machines: install, init, generate, apply, verify, backup and restore. Last lifecycle run: ${evidence.generatedAt.slice(0, 10)}.\n\n`
  page += `${gradeMeanings()}\n${BEST_ENVIRONMENT}\n\n`
  page += '| Operating system | Version | Tested architecture | Status | Evidence | Last verified |\n| --- | --- | --- | --- | --- | --- |\n'
  for (const row of evidence.results) {
    const name = row.os.distribution.charAt(0).toUpperCase() + row.os.distribution.slice(1)
    page += `| ${md(name)} | ${md(row.os.version)} | ${md((row.architectures ?? []).join(', ') || '—')} | \`${md(row.grade)}\` | ${md(evidenceNote(row))} | ${md(row.lastVerifiedRelease ?? '—')} |\n`
  }
  page += '\nEach run installs the operating system fresh in a virtual machine.\n'
  const environments = evidence.environments ?? []
  if (environments.length) {
    page += '\n## Kits by environment\n\nEach kit is graded in the kind of environment it is built for. A home network run also opens the local service addresses from another machine on that network.\n\n'
    page += '| Kit | Environment | Status | Evidence | Last verified |\n| --- | --- | --- | --- | --- |\n'
    for (const row of environments) {
      page += `| ${md(EVIDENCE_KITS[row.kit])} | ${md(row.name)} | \`${md(row.grade)}\` | ${md(evidenceNote(row))} | ${md(row.lastVerifiedRelease ?? '—')} |\n`
    }
  }
  // The public-safety policy keeps hypervisor names off this site, so the page
  // points to stackkit.cc, which renders them from the same projection. The
  // stored projection under data/ keeps them and .mintignore keeps data/ unpublished.
  page += '\n## Hypervisors\n\nStackKits run inside a guest VM on your hypervisor, never on the hypervisor host itself. A status covers that rollout end to end: the guest is created on the hypervisor and the StackKit lifecycle runs inside it. It does not certify a vendor product or a server provider.\n\n'
  page += 'The hypervisor rollouts and their lifecycle evidence for this release are listed on [stackkit.cc/compatibility](https://stackkit.cc/compatibility). Run `stackkit compat` on a host for non-destructive diagnostics and the evidence published for its operating system and hypervisor.\n'
  page += runtimeObservationsMarkdown(release, evidence)
  return page
}

// StackKits foundation/use_case_catalog.cue mainUseCase enum. Fixes the
// grouping order on the use-case page; a group whose id is not in this list
// (an unrecognized main use case, or a use case without one grouped under its
// own id as a fallback) sorts alphabetically after all of these.
const MAIN_USE_CASE_ORDER = ['photos', 'documents-files', 'vault', 'media', 'smart-home', 'dev', 'mail', 'game', 'network', 'automation', 'ai']

// Groups use cases by their declared `mainUseCase`. A use case without one
// (every release before the field shipped) falls back to being its own
// single-use-case group, titled after itself, so the page still renders
// sensibly against older stored snapshots.
function groupUseCases(useCases) {
  const groups = new Map()
  for (const useCase of useCases) {
    const id = useCase.mainUseCase?.id ?? useCase.id
    const title = useCase.mainUseCase?.title ?? useCase.title
    if (!groups.has(id)) groups.set(id, { id, title, useCases: [] })
    groups.get(id).useCases.push(useCase)
  }
  const known = MAIN_USE_CASE_ORDER.filter(id => groups.has(id)).map(id => groups.get(id))
  const unknown = [...groups.values()].filter(group => !MAIN_USE_CASE_ORDER.includes(group.id)).sort((a, b) => a.id.localeCompare(b.id))
  return [...known, ...unknown]
}

// The component the use case installs by default: the component matching the
// declared default alternative directly, or one of that alternative's
// modules, else the component with the `primary` role. Returns null rather
// than guessing further (for example when no component or role fits).
function defaultComponentId(useCase) {
  if (useCase.defaultAlternative) {
    if (useCase.components.some(component => component.id === useCase.defaultAlternative)) return useCase.defaultAlternative
    const alternative = (useCase.alternatives ?? []).find(candidate => candidate.id === useCase.defaultAlternative)
    if (alternative) {
      const moduleIds = new Set(alternative.modules.map(module => module.id))
      const match = useCase.components.find(component => moduleIds.has(component.id))
      if (match) return match.id
    }
  }
  return useCase.components.find(component => component.role === 'primary')?.id ?? null
}

function renderUseCase(useCase, redirects, pageExists = () => true) {
  let section = `${md(useCase.description)}\n\n`
  // A release keeps the guide path it shipped with; docs.json redirects name where a moved guide lives now.
  // Omit the link when the catalog declares a guide route that is not published in mintlify-docs yet.
  if (useCase.docs) {
    const target = redirects.get(useCase.docs) ?? useCase.docs
    if (pageExists(target)) section += `Guide: [Open the guide](${target})\n\n`
  }
  const defaultId = defaultComponentId(useCase)
  section += '| Component | Role | Kind | Default |\n| --- | --- | --- | --- |\n'
  for (const component of useCase.components) {
    section += `| ${md(component.name)} (\`${md(component.id)}\`) | ${md(component.role)} | ${md(component.kind)} | ${component.id === defaultId ? '✓' : ''} |\n`
  }
  section += '\n'
  if ((useCase.alternatives ?? []).length > 1) {
    // A release may carry no display name (name === id); show those as the StackSpec IDs they are.
    const label = alternative => (alternative.name === alternative.id ? `\`${md(alternative.id)}\`` : md(alternative.name))
    section += `Alternatives: ${useCase.alternatives.map(label).join(', ')}\n\n`
  }
  if ((useCase.templates ?? []).length > 0) {
    section += 'Ready-made starts:\n\n'
    for (const template of useCase.templates) {
      section += `- **${md(template.label.en)}**${template.recommended ? ' (recommended)' : ''}: ${md(template.summary.en)}\n`
    }
    section += '\n'
  }
  if ((useCase.firstSteps ?? []).length > 0) {
    section += 'First steps after the rollout:\n\n'
    for (const step of useCase.firstSteps) {
      section += `- **${md(step.label.en)}**: ${md(step.summary.en)}\n`
    }
    section += '\n'
  }
  return section
}

/**
 * `binding` ({ catalog, compatibility }) names the release the two
 * compatibility pages are rendered for. Without it they follow `catalog`; with
 * the recommended release it keeps them on that release while the use-case
 * catalog page shows the newest one.
 */
export function renderPages(catalog, compatibility, evidence = null, redirects = new Map(), recommended = null, binding = null, pageExists = () => true) {
  const release = catalog.release
  let useCases = provenance('Use-case catalog', `Use cases and components declared by StackKits ${release.tag}`, 'diagram-project', catalog.contentDigest, release.publicSourceSha)
  useCases += `This page is generated from the published [${release.tag} release](${release.releaseUrl}). It lists every use case that release declares, grouped by main use case, with its purpose, components and default app. A declared component is not evidence of an installation or a verified run on a host; [OS compatibility](/stackkits/reference/os-compatibility) has the verified lifecycle grades. [Use cases](/guides/stackkits/use-cases/overview) has the setup guides overview.\n\n`
  for (const group of groupUseCases(catalog.catalog.useCases)) {
    useCases += `## ${md(group.title)}\n\n`
    if (group.useCases.length > 1) {
      for (const useCase of group.useCases) {
        useCases += `### ${md(useCase.title)}\n\n${renderUseCase(useCase, redirects, pageExists)}`
      }
    } else {
      useCases += renderUseCase(group.useCases[0], redirects, pageExists)
    }
  }

  const bound = binding ?? { catalog, compatibility }
  const boundRelease = bound.catalog.release
  const os = renderOperatingSystems(boundRelease, bound.compatibility, evidence, recommended, release.tag)

  let delivery = provenance('Application delivery compatibility', `Declared workload adapter capabilities in StackKits ${boundRelease.tag}`, 'route', bound.compatibility.contentDigest, boundRelease.publicSourceSha)
  delivery += boundReleaseNote(boundRelease, release.tag)
  const yes = value => value ? 'yes' : 'no'
  if (evidence) {
    delivery += pendingProjection(release, evidence)
    delivery += `Status and capabilities are declared by [${boundRelease.tag}](${boundRelease.releaseUrl}). The **Lifecycle test** column is projected from the automated lifecycle runs of StackKits ${releaseLink(evidence.stackkitsVersion)}:\n\n`
    delivery += gradeMeanings()
    delivery += '- `not tested`: No automated lifecycle run covers this use case on this adapter yet.\n\n'
    delivery += '| Use case | Workload | Adapter | Status | Deploy | Route/TLS | Status evidence | Backup/restore | Lifecycle test |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n'
  } else {
    delivery += `This is the product capability declared by [${boundRelease.tag}](${boundRelease.releaseUrl}); it is not evidence that an adapter was deployed on a real host.\n\n`
    delivery += '| Use case | Workload | Adapter | Status | Deploy | Route/TLS | Status evidence | Backup/restore |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n'
  }
  for (const row of bound.compatibility.compatibility.applicationDelivery) {
    let line = `| \`${md(row.useCaseRef)}\` | \`${md(row.workloadRef)}\` | ${md(row.adapterName)} (\`${md(row.adapterRef)}\`) | \`${md(row.status)}\` | ${yes(row.capabilities.deployment)} | ${yes(row.capabilities.routeTLS)} | ${yes(row.capabilities.statusEvidence)} | ${yes(row.capabilities.backupRestore)} |`
    if (evidence) {
      const tested = evidence.applications.find(candidate => candidate.useCase === row.useCaseRef && candidate.adapter === row.adapterRef)
      let cell = 'not tested'
      if (tested && !withoutLane(tested)) {
        cell = `\`${md(tested.grade)}\` (${md(evidence.stackkitsVersion)})`
        if (tested.grade !== 'supported') cell += ` ${md(evidenceNote(tested))}${tested.lastVerifiedRelease ? `; last verified ${md(tested.lastVerifiedRelease)}` : ''}`
      }
      line += ` ${cell} |`
    }
    delivery += `${line}\n`
  }
  return { useCases, os, delivery }
}
