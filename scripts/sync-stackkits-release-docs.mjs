import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const CATALOG_SCHEMA = 'stackkits-use-case-catalog/v1'
const COMPATIBILITY_SCHEMA = 'stackkits-compatibility/v1'
const GENERATOR = 'stackkit docs sync-release-manifests'

function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])]))
  }
  return value
}

export function canonicalDigest(document) {
  const clone = structuredClone(document)
  delete clone.contentDigest
  return `sha256:${createHash('sha256').update(JSON.stringify(normalize(clone)), 'utf8').digest('hex')}`
}

function keys(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`)
  const unknown = Object.keys(value).filter(key => !allowed.includes(key))
  if (unknown.length) throw new Error(`${label} has unknown fields: ${unknown.join(', ')}`)
}

function string(value, label, pattern) {
  if (typeof value !== 'string' || value.length === 0 || (pattern && !pattern.test(value))) throw new Error(`${label} is invalid`)
}

function sortedUnique(values, label) {
  const sorted = [...values].sort()
  if (JSON.stringify(values) !== JSON.stringify(sorted)) throw new Error(`${label} must be sorted`)
  if (new Set(values).size !== values.length) throw new Error(`${label} contains duplicates`)
}

function validateRelease(release, tag) {
  keys(release, ['tag', 'version', 'sourceSha', 'publicSourceSha', 'releaseUrl'], 'release')
  if (release.tag !== tag || release.version !== tag.slice(1)) throw new Error('release tag/version mismatch')
  string(release.sourceSha, 'release.sourceSha', /^[0-9a-f]{40}$/)
  string(release.publicSourceSha, 'release.publicSourceSha', /^[0-9a-f]{40}$/)
  if (release.releaseUrl !== `https://github.com/kombifyio/StackKits/releases/tag/${tag}`) throw new Error('release.releaseUrl mismatch')
}

function validateEnvelope(document, schema, tag) {
  keys(document, ['schemaVersion', 'release', 'generatedAt', 'generatorVersion', schema === CATALOG_SCHEMA ? 'catalog' : 'compatibility', 'contentDigest'], schema)
  if (document.schemaVersion !== schema) throw new Error(`expected ${schema}`)
  validateRelease(document.release, tag)
  string(document.generatedAt, 'generatedAt')
  if (Number.isNaN(Date.parse(document.generatedAt))) throw new Error('generatedAt is invalid')
  string(document.generatorVersion, 'generatorVersion')
  if (document.contentDigest !== canonicalDigest(document)) throw new Error(`${schema} contentDigest mismatch`)
}

export function validateCatalog(document, tag) {
  validateEnvelope(document, CATALOG_SCHEMA, tag)
  keys(document.catalog, ['authoring', 'useCases', 'kitCores', 'platformCatalog'], 'catalog')
  if (document.catalog.platformCatalog !== undefined) validatePlatformCatalog(document.catalog.platformCatalog)
  if (document.catalog.authoring !== undefined) {
    keys(document.catalog.authoring, ['retainedRemovalCandidates'], 'catalog.authoring')
    if (typeof document.catalog.authoring.retainedRemovalCandidates !== 'boolean') throw new Error('catalog.authoring.retainedRemovalCandidates must be boolean')
  }
  if (!Array.isArray(document.catalog.useCases)) throw new Error('catalog.useCases must be an array')
  sortedUnique(document.catalog.useCases.map(item => item.id), 'catalog use-case IDs')
  for (const useCase of document.catalog.useCases) {
    keys(useCase, ['id', 'title', 'description', 'components', 'computeTiers', 'settings', 'capabilities', 'docs', 'workloadRef', 'defaultAlternative', 'alternatives', 'addOns', 'bundles', 'mainUseCase', 'templates', 'firstSteps', 'layer'], `useCase ${useCase.id ?? '?'}`)
    // `layer` (v0.67.18) groups use cases as application, platform or
    // foundation; stored snapshots of older releases predate it. Validated,
    // not rendered.
    if (useCase.layer !== undefined && !['application', 'platform', 'foundation'].includes(useCase.layer)) throw new Error(`invalid useCase layer ${useCase.layer}`)
    string(useCase.id, 'useCase.id', /^[a-z][a-z0-9-]+$/)
    string(useCase.title, `${useCase.id}.title`)
    string(useCase.description, `${useCase.id}.description`)
    if (!Array.isArray(useCase.components) || useCase.components.length === 0) throw new Error(`${useCase.id}.components must be non-empty`)
    sortedUnique(useCase.components.map(component => component.id), `${useCase.id} component IDs`)
    for (const component of useCase.components) {
      keys(component, ['id', 'name', 'role', 'kind', 'realization'], `${useCase.id} component`)
      string(component.id, 'component.id', /^[a-z][a-z0-9-]+$/)
      string(component.name, 'component.name')
      if (!['primary', 'alternative', 'supporting', 'connector', 'bridge'].includes(component.role)) throw new Error(`invalid component role ${component.role}`)
      if (!['application', 'module', 'service', 'connector', 'bridge'].includes(component.kind)) throw new Error(`invalid component kind ${component.kind}`)
      if (component.realization !== undefined && !REALIZATIONS.includes(component.realization)) throw new Error(`invalid component realization ${component.realization}`)
    }
    validateComputeTiers(useCase)
    validateSettings(useCase)
    validateCapabilities(useCase)
    if (useCase.addOns !== undefined) validateAddOns(useCase)
    if (useCase.bundles !== undefined) validateBundles(useCase)
    if (useCase.docs !== undefined) string(useCase.docs, `${useCase.id}.docs`, /^\/[a-z0-9/-]+$/)
    if (useCase.workloadRef !== undefined) string(useCase.workloadRef, `${useCase.id}.workloadRef`, CONTRACT_ID)
    if (useCase.defaultAlternative !== undefined || useCase.alternatives !== undefined) validateAlternatives(useCase, `useCase ${useCase.id}`)
    if (useCase.mainUseCase !== undefined) validateMainUseCase(useCase.mainUseCase, `${useCase.id}.mainUseCase`)
    validateStarts(useCase)
  }
  validateKitCores(document.catalog.kitCores)
  return document
}

const CONTRACT_ID = /^[a-z][a-z0-9-]+$/

function validateCopy(value, label) {
  keys(value, ['de', 'en'], label)
  string(value.de, `${label}.de`)
  string(value.en, `${label}.en`)
}

/**
 * StackKits v0.63.9 (internal/usecasecatalog Template and FirstStep, the
 * projections of foundation.#UseCaseTemplate and #UseCaseFirstStep) adds
 * ready-made starts and the first steps after a rollout to a use case. The
 * use-case page renders their English label and summary; settings, kinds,
 * completion predicates and import sources stay unrendered internals.
 */
function validateStarts(useCase) {
  const label = `useCase ${useCase.id}`
  const stepIds = new Set()
  if (useCase.firstSteps !== undefined) {
    if (!Array.isArray(useCase.firstSteps) || useCase.firstSteps.length === 0) throw new Error(`${label}.firstSteps must be non-empty`)
    for (const step of useCase.firstSteps) {
      keys(step, ['id', 'kind', 'label', 'summary', 'alternatives', 'agent', 'optional', 'completion', 'source'], `${label}.firstSteps`)
      string(step.id, `${label}.firstSteps.id`, CONTRACT_ID)
      if (stepIds.has(step.id)) throw new Error(`${label}.firstSteps contains duplicate ${step.id}`)
      stepIds.add(step.id)
      string(step.kind, `${label}.firstSteps.kind`, /^[a-z][a-z0-9_]+$/)
      validateCopy(step.label, `${label}.firstSteps.label`)
      validateCopy(step.summary, `${label}.firstSteps.summary`)
      if (!Array.isArray(step.alternatives) || step.alternatives.length === 0) throw new Error(`${label}.firstSteps.alternatives must be non-empty`)
      for (const alternative of step.alternatives) string(alternative, `${label}.firstSteps.alternatives entry`, CONTRACT_ID)
      if (typeof step.agent !== 'boolean' || typeof step.optional !== 'boolean') throw new Error(`${label}.firstSteps agent and optional must be boolean`)
      string(step.completion, `${label}.firstSteps.completion`, CONTRACT_ID)
      if (step.source !== undefined) string(step.source, `${label}.firstSteps.source`, CONTRACT_ID)
    }
  }
  if (useCase.templates !== undefined) {
    if (!Array.isArray(useCase.templates) || useCase.templates.length === 0) throw new Error(`${label}.templates must be non-empty`)
    const templateIds = new Set()
    for (const template of useCase.templates) {
      keys(template, ['id', 'label', 'summary', 'alternative', 'settings', 'firstSteps', 'recommended'], `${label}.templates`)
      string(template.id, `${label}.templates.id`, CONTRACT_ID)
      if (templateIds.has(template.id)) throw new Error(`${label}.templates contains duplicate ${template.id}`)
      templateIds.add(template.id)
      validateCopy(template.label, `${label}.templates.label`)
      validateCopy(template.summary, `${label}.templates.summary`)
      string(template.alternative, `${label}.templates.alternative`, CONTRACT_ID)
      if (template.settings !== undefined && (!template.settings || typeof template.settings !== 'object' || Array.isArray(template.settings))) throw new Error(`${label}.templates.settings must be an object`)
      if (template.recommended !== undefined && typeof template.recommended !== 'boolean') throw new Error(`${label}.templates.recommended must be boolean`)
      for (const step of template.firstSteps ?? []) {
        if (!stepIds.has(step)) throw new Error(`${label}.templates.firstSteps names undeclared step ${step}`)
      }
    }
  }
}

// `install` is admitted by the Architecture v2 workload; `recorded` is kept as the owner's target preference for a later release.
const REALIZATIONS = ['install', 'recorded']

/**
 * StackKits v0.31.0 (internal/usecasecatalog AuthoringWorkload) projects the
 * authoring workload graph into the public catalog: `catalog.kitCores` lists
 * the service-kind workloads (kit cores), and every use case backed by a
 * workload carries its `defaultAlternative` and `alternatives`, whose modules
 * expose the module-local `computeProfiles` that replaced the computeTiers
 * axis. It is validated against the generator's invariants so the sync binds
 * to the real contract. Since 2026-09-24 the use-case page renders a use
 * case's own `defaultAlternative`/`alternatives` (a Default marker on its
 * component table, and alternative names when there is more than one): that
 * is catalog intent, not installation evidence. `kitCores` and every module
 * id / `computeProfiles` entry stay unrendered install internals.
 */
function validateAlternatives(owner, label) {
  string(owner.defaultAlternative, `${label}.defaultAlternative`, CONTRACT_ID)
  if (!Array.isArray(owner.alternatives) || owner.alternatives.length === 0) throw new Error(`${label}.alternatives must be non-empty`)
  sortedUnique(owner.alternatives.map(alternative => alternative.id), `${label} alternative IDs`)
  for (const alternative of owner.alternatives) {
    keys(alternative, ['id', 'name', 'modules', 'providesRuntimeAdapterRef', 'configuration'], `${label}.alternatives`)
    string(alternative.id, `${label}.alternatives.id`, CONTRACT_ID)
    string(alternative.name, `${label}.alternatives.name`)
    // Optional install internal (the runtime adapter an alternative provides); never rendered.
    if (alternative.providesRuntimeAdapterRef !== undefined) string(alternative.providesRuntimeAdapterRef, `${label}.alternatives.providesRuntimeAdapterRef`, CONTRACT_ID)
    if (alternative.configuration !== undefined) validateConfiguration(alternative.configuration, `${label}.alternatives.configuration`)
    if (!Array.isArray(alternative.modules) || alternative.modules.length === 0) throw new Error(`${label}.alternatives.modules must be non-empty`)
    for (const module of alternative.modules) {
      keys(module, ['id', 'computeProfiles', 'storageProfiles', 'acceleratorProfiles', 'computeProfileFacts', 'acceleratorProfileFacts', 'cloudEligible'], `${label}.alternatives.modules`)
      // `cloudEligible` (v0.67.18) marks a module the Cloud kit may run; an
      // install internal like the profile facts, never rendered here.
      if (module.cloudEligible !== undefined && typeof module.cloudEligible !== 'boolean') throw new Error(`${label}.alternatives.modules.cloudEligible must be boolean`)
      string(module.id, `${label}.alternatives.modules.id`, CONTRACT_ID)
      if (!Array.isArray(module.computeProfiles) || module.computeProfiles.length === 0) throw new Error(`${label}.alternatives.modules.computeProfiles must be non-empty`)
      for (const profile of module.computeProfiles) string(profile, `${label}.alternatives.modules.computeProfiles entry`, CONTRACT_ID)
      sortedUnique(module.computeProfiles, `${label}.alternatives.modules.computeProfiles`)
      for (const field of ['storageProfiles', 'acceleratorProfiles']) {
        if (module[field] === undefined) continue
        if (!Array.isArray(module[field]) || new Set(module[field]).size !== module[field].length) throw new Error(`${label}.alternatives.modules.${field} must be a unique array`)
        for (const profile of module[field]) string(profile, `${label}.alternatives.modules.${field} entry`, CONTRACT_ID)
      }
      validateProfileFacts(module, `${label}.alternatives.modules`)
    }
  }
  if (!owner.alternatives.some(alternative => alternative.id === owner.defaultAlternative)) throw new Error(`${label}.defaultAlternative is not a declared alternative`)
}

function validateConfiguration(value, label) {
  keys(value, ['settings', 'secretRefs'], label)
  if (!Array.isArray(value.settings) || !Array.isArray(value.secretRefs)) throw new Error(`${label}.settings and secretRefs must be arrays`)
  if (new Set(value.secretRefs).size !== value.secretRefs.length || value.secretRefs.some(ref => typeof ref !== 'string')) throw new Error(`${label}.secretRefs must be unique strings`)
  for (const setting of value.settings) {
    keys(setting, ['key', 'type', 'label', 'options'], `${label}.settings`)
    if (typeof setting.key !== 'string') throw new Error(`${label}.settings.key must be a string`)
    string(setting.label, `${label}.settings.label`)
    if (!['string', 'number', 'boolean'].includes(setting.type)) throw new Error(`${label}.settings.type is invalid`)
    if (setting.options !== undefined && (!Array.isArray(setting.options) || setting.options.length === 0 || setting.options.some(option => !['string', 'number', 'boolean'].includes(typeof option)))) throw new Error(`${label}.settings.options must be non-empty scalar values`)
  }
}

// Groups the use-case page: `id` matches one of the fixed MAIN_USE_CASE_ORDER
// entries or an unrecognized main use case yet to be added there.
function validateMainUseCase(value, label) {
  keys(value, ['id', 'title'], label)
  string(value.id, `${label}.id`, /^[a-z][a-z0-9-]*$/)
  string(value.title, `${label}.title`)
}

/**
 * StackKits `AuthoringModule.computeProfileFacts` and `acceleratorProfileFacts`
 * (internal/usecasecatalog) carry the declared numeric footprint Homelab
 * sizes a selection with. They are validated against their real shape but stay
 * unrendered install internals, like every other module-local field.
 */
function validateBudget(value, label, allowed) {
  keys(value, allowed, label)
  for (const [axis, amount] of Object.entries(value)) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) throw new Error(`${label}.${axis} must be a non-negative number`)
  }
}

function validateProfileFacts(module, label) {
  const facts = module.computeProfileFacts
  if (facts !== undefined) {
    keys(facts, module.computeProfiles, `${label}.computeProfileFacts`)
    for (const [profile, fact] of Object.entries(facts)) {
      const factLabel = `${label}.computeProfileFacts.${profile}`
      keys(fact, ['maturity', 'executable', 'realization', 'hostFloor', 'reservation', 'recommended', 'headroom', 'architectures', 'provenance', 'measuredRef'], factLabel)
      string(fact.maturity, `${factLabel}.maturity`, CONTRACT_ID)
      if (typeof fact.executable !== 'boolean') throw new Error(`${factLabel}.executable must be a boolean`)
      if (fact.realization !== undefined) string(fact.realization, `${factLabel}.realization`, CONTRACT_ID)
      if (fact.hostFloor !== undefined) {
        keys(fact.hostFloor, ['minCpuCores', 'minRamGB', 'minStorageGB', 'minAMD64MicroarchitectureLevel', 'allowedArchitectures'], `${factLabel}.hostFloor`)
        const { allowedArchitectures, ...budget } = fact.hostFloor
        validateBudget(budget, `${factLabel}.hostFloor`, ['minCpuCores', 'minRamGB', 'minStorageGB', 'minAMD64MicroarchitectureLevel'])
        if (allowedArchitectures !== undefined && (!Array.isArray(allowedArchitectures) || allowedArchitectures.length === 0 || allowedArchitectures.some(arch => !['amd64', 'arm64'].includes(arch)))) throw new Error(`${factLabel}.hostFloor.allowedArchitectures must name supported architectures`)
      }
      for (const field of ['reservation', 'recommended', 'headroom']) {
        if (fact[field] !== undefined) validateBudget(fact[field], `${factLabel}.${field}`, ['cpuCores', 'ramGB', 'storageGB'])
      }
      if (fact.architectures !== undefined) {
        if (!Array.isArray(fact.architectures)) throw new Error(`${factLabel}.architectures must be an array`)
        for (const arch of fact.architectures) string(arch, `${factLabel}.architectures entry`, /^(amd64|arm64)$/)
      }
      if (fact.provenance !== undefined && (!fact.provenance || typeof fact.provenance !== 'object' || Array.isArray(fact.provenance))) throw new Error(`${factLabel}.provenance must be an object`)
      if (fact.measuredRef !== undefined) string(fact.measuredRef, `${factLabel}.measuredRef`)
    }
  }
  const accelerators = module.acceleratorProfileFacts
  if (accelerators !== undefined) {
    if (!accelerators || typeof accelerators !== 'object' || Array.isArray(accelerators)) throw new Error(`${label}.acceleratorProfileFacts must be an object`)
    for (const [profile, fact] of Object.entries(accelerators)) {
      const factLabel = `${label}.acceleratorProfileFacts.${profile}`
      string(profile, `${factLabel} profile ID`, CONTRACT_ID)
      keys(fact, ['vendor', 'access', 'minVramGiB', 'minDriverMajor', 'maturity', 'reservation'], factLabel)
      for (const field of ['vendor', 'access', 'maturity']) string(fact[field], `${factLabel}.${field}`, CONTRACT_ID)
      for (const field of ['minVramGiB', 'minDriverMajor']) {
        if (fact[field] !== undefined && (typeof fact[field] !== 'number' || !Number.isFinite(fact[field]) || fact[field] < 0)) throw new Error(`${factLabel}.${field} must be a non-negative number`)
      }
      if (fact.reservation !== undefined) validateBudget(fact.reservation, `${factLabel}.reservation`, ['cpuCores', 'ramGB', 'storageGB'])
    }
  }
}

function validateWorkload(workload, label) {
  keys(workload, ['id', 'defaultAlternative', 'alternatives', 'exclusiveNode'], label)
  string(workload.id, `${label}.id`, CONTRACT_ID)
  // `exclusiveNode` (v0.67.18) pins an add-on to its own node; validated, not rendered.
  if (workload.exclusiveNode !== undefined && typeof workload.exclusiveNode !== 'boolean') throw new Error(`${label}.exclusiveNode must be boolean`)
  validateAlternatives(workload, label)
}

/**
 * `addOns` are the application workloads of a use case the owner selects in
 * addition to the primary workload (StackKits UseCase.AddOns): the same
 * authoring workload shape as `kitCores`, unrendered.
 */
function validateAddOns(useCase) {
  const label = `${useCase.id}.addOns`
  if (!Array.isArray(useCase.addOns)) throw new Error(`${label} must be an array`)
  sortedUnique(useCase.addOns.map(addOn => addOn.id), `${label} IDs`)
  for (const addOn of useCase.addOns) validateWorkload(addOn, `${label} ${addOn.id ?? '?'}`)
}

/**
 * `bundles` are the owner-facing groupings of a use case's capabilities
 * (StackKits UseCase.Bundles, first published for `ai` in v0.53.8): validated
 * against their real shape, unrendered like the other module-level facts.
 */
function validateBundles(useCase) {
  const label = `${useCase.id}.bundles`
  if (!Array.isArray(useCase.bundles) || useCase.bundles.length === 0) throw new Error(`${label} must be a non-empty array`)
  const ids = useCase.bundles.map(bundle => bundle.id)
  if (new Set(ids).size !== ids.length) throw new Error(`${label} IDs contain duplicates`)
  for (const bundle of useCase.bundles) {
    const bundleLabel = `${label} ${bundle.id ?? '?'}`
    keys(bundle, ['id', 'name', 'help', 'examples', 'capabilities', 'defaults', 'required', 'enabledByDefault', 'advanced', 'recommendsAccelerator', 'requiresSandbox'], bundleLabel)
    string(bundle.id, `${bundleLabel}.id`, CONTRACT_ID)
    string(bundle.name, `${bundleLabel}.name`)
    string(bundle.help, `${bundleLabel}.help`)
    for (const field of ['examples', 'capabilities', 'defaults']) {
      if (!Array.isArray(bundle[field])) throw new Error(`${bundleLabel}.${field} must be an array`)
    }
    for (const example of bundle.examples) string(example, `${bundleLabel}.examples entry`)
    for (const capability of [...bundle.capabilities, ...bundle.defaults]) string(capability, `${bundleLabel} capability entry`, CONTRACT_ID)
    for (const flag of ['required', 'enabledByDefault', 'advanced', 'recommendsAccelerator', 'requiresSandbox']) {
      if (typeof bundle[flag] !== 'boolean') throw new Error(`${bundleLabel}.${flag} must be a boolean`)
    }
  }
}

function validateCapabilityOption(option, label) {
  keys(option, ['id', 'name', 'note', 'realization', 'pending', 'workloadRef', 'alternativeRef', 'alternativeRefs'], label)
  string(option.id, `${label}.id`, CONTRACT_ID)
  string(option.name, `${label}.name`)
  if (!REALIZATIONS.includes(option.realization)) throw new Error(`${label}.realization is invalid`)
  for (const field of ['note', 'pending']) if (option[field] !== undefined) string(option[field], `${label}.${field}`)
  for (const field of ['workloadRef', 'alternativeRef']) if (option[field] !== undefined) string(option[field], `${label}.${field}`, CONTRACT_ID)
  if (option.alternativeRefs !== undefined) {
    if (!Array.isArray(option.alternativeRefs)) throw new Error(`${label}.alternativeRefs must be an array`)
    for (const ref of option.alternativeRefs) string(ref, `${label}.alternativeRefs entry`, CONTRACT_ID)
  }
}

/**
 * `capabilities` are the independently selectable capability modules of a use
 * case (`stackkit init --use-case-capability`, StackKits UseCase.Capabilities).
 * Validated, not rendered: the use-case page shows no capability wiring.
 */
function validateCapabilities(useCase) {
  if (useCase.capabilities === undefined) return
  const label = `${useCase.id}.capabilities`
  if (!Array.isArray(useCase.capabilities)) throw new Error(`${label} must be an array`)
  // Declaration order is the authoring order, so only uniqueness is a contract.
  if (new Set(useCase.capabilities.map(capability => capability.id)).size !== useCase.capabilities.length) throw new Error(`${label} contains duplicate IDs`)
  for (const capability of useCase.capabilities) {
    const capabilityLabel = `${label} ${capability.id ?? '?'}`
    keys(capability, ['id', 'name', 'help', 'required', 'enabledByDefault', 'requires', 'requiresAccelerator', 'default', 'alternative'], capabilityLabel)
    string(capability.id, `${capabilityLabel}.id`, CONTRACT_ID)
    string(capability.name, `${capabilityLabel}.name`)
    if (capability.help !== undefined) string(capability.help, `${capabilityLabel}.help`)
    for (const field of ['required', 'enabledByDefault', 'requiresAccelerator']) {
      if (typeof capability[field] !== 'boolean') throw new Error(`${capabilityLabel}.${field} must be a boolean`)
    }
    if (!Array.isArray(capability.requires)) throw new Error(`${capabilityLabel}.requires must be an array`)
    for (const ref of capability.requires) string(ref, `${capabilityLabel}.requires entry`, CONTRACT_ID)
    validateCapabilityOption(capability.default, `${capabilityLabel}.default`)
    if (capability.alternative !== undefined) validateCapabilityOption(capability.alternative, `${capabilityLabel}.alternative`)
  }
}

function validateKitCores(kitCores) {
  if (kitCores === undefined) return
  if (!Array.isArray(kitCores)) throw new Error('catalog.kitCores must be an array')
  sortedUnique(kitCores.map(core => core.id), 'catalog kit-core IDs')
  for (const core of kitCores) {
    validateWorkload(core, `kitCore ${core.id ?? '?'}`)
  }
}

/**
 * `platformCatalog` (StackKits `stackkits-platform-catalog/v1`, first projected
 * in v0.67.18) is the cross-kit platform layer: each entry names a foundation
 * or platform concern, the kits it applies to, and its default/alternative
 * options with their realization and install refs. Validated with closed
 * field lists like the capability options, but not rendered: the use-case and
 * compatibility pages show no platform-layer selection.
 */
function validatePlatformOption(option, label) {
  keys(option, ['id', 'name', 'note', 'realization', 'pending', 'workloadRef', 'moduleRef', 'addonRef', 'activation'], label)
  string(option.id, `${label}.id`, CONTRACT_ID)
  string(option.name, `${label}.name`)
  if (!REALIZATIONS.includes(option.realization)) throw new Error(`${label}.realization is invalid`)
  for (const field of ['note', 'pending']) if (option[field] !== undefined) string(option[field], `${label}.${field}`)
  for (const field of ['workloadRef', 'moduleRef', 'addonRef', 'activation']) {
    if (option[field] !== undefined) string(option[field], `${label}.${field}`, CONTRACT_ID)
  }
}

function validatePlatformCatalog(platformCatalog) {
  keys(platformCatalog, ['apiVersion', 'entries'], 'platformCatalog')
  if (platformCatalog.apiVersion !== 'stackkits-platform-catalog/v1') throw new Error('platformCatalog.apiVersion is invalid')
  const entries = platformCatalog.entries
  if (!entries || typeof entries !== 'object' || Array.isArray(entries) || Object.keys(entries).length === 0) throw new Error('platformCatalog.entries must be a non-empty object')
  for (const [key, entry] of Object.entries(entries)) {
    const label = `platformCatalog entry ${key}`
    keys(entry, ['id', 'displayName', 'description', 'layer', 'required', 'enabledByDefault', 'kits', 'default', 'alternatives', 'docs'], label)
    string(entry.id, `${label}.id`, CONTRACT_ID)
    if (entry.id !== key) throw new Error(`${label}.id does not match its entries key`)
    string(entry.displayName, `${label}.displayName`)
    string(entry.description, `${label}.description`)
    if (!['foundation', 'platform'].includes(entry.layer)) throw new Error(`${label}.layer is invalid`)
    for (const field of ['required', 'enabledByDefault']) {
      if (typeof entry[field] !== 'boolean') throw new Error(`${label}.${field} must be boolean`)
    }
    if (!Array.isArray(entry.kits) || entry.kits.length === 0) throw new Error(`${label}.kits must be a non-empty array`)
    for (const kit of entry.kits) string(kit, `${label}.kits entry`, CONTRACT_ID)
    if (new Set(entry.kits).size !== entry.kits.length) throw new Error(`${label}.kits contains duplicates`)
    if (entry.docs !== undefined) string(entry.docs, `${label}.docs`, /^\/[a-z0-9/-]+$/)
    validatePlatformOption(entry.default, `${label}.default`)
    if (!Array.isArray(entry.alternatives)) throw new Error(`${label}.alternatives must be an array`)
    const optionIds = new Set([entry.default.id])
    for (const alternative of entry.alternatives) {
      validatePlatformOption(alternative, `${label}.alternatives`)
      if (optionIds.has(alternative.id)) throw new Error(`${label} contains duplicate option ${alternative.id}`)
      optionIds.add(alternative.id)
    }
  }
}

// Public v0.24.60 foundation/use_case_catalog.cue and internal/usecasecatalog
// project this metadata. Validate it without expanding the use-case page (see
// renderPages: purpose, components, default app, alternatives by name, guide
// link and main-use-case grouping) into a settings UI or treating recorded
// intent as installation support: `settings` stays an unrendered install
// internal alongside computeTiers, kitCores and module ids.
function validateSettings(useCase) {
  if (useCase.settings === undefined) return
  const label = `${useCase.id}.settings`
  if (!Array.isArray(useCase.settings)) throw new Error(`${label} must be an array`)
  for (const setting of useCase.settings) {
    keys(setting, ['id', 'name', 'kind', 'group', 'depth', 'help', 'options', 'default', 'placeholder', 'realization', 'workloadRef', 'acceleratorProfileOf'], label)
    string(setting.id, `${label}.id`, /^[a-z][a-z0-9-]+$/)
    string(setting.name, `${label}.name`)
    for (const [field, allowed] of [
      ['kind', ['choice', 'toggle', 'text']],
      ['group', ['backend', 'profile', 'storage', 'hardware', 'access', 'features']],
      ['depth', ['summary', 'advanced']],
      ['realization', ['install', 'recorded']],
    ]) {
      if (!allowed.includes(setting[field])) throw new Error(`${label}.${field} is invalid`)
    }
    if (setting.help !== undefined) string(setting.help, `${label}.help`)
    for (const field of ['workloadRef', 'acceleratorProfileOf']) if (setting[field] !== undefined) string(setting[field], `${label}.${field}`, CONTRACT_ID)
    const defaultType = setting.kind === 'toggle' ? 'boolean' : 'string'
    if (typeof setting.default !== defaultType) throw new Error(`${label}.default must be ${defaultType}`)
    if (setting.kind === 'choice') {
      if (!Array.isArray(setting.options) || setting.options.length < 2) throw new Error(`${label}.options requires choices`)
      for (const option of setting.options) {
        keys(option, ['id', 'name', 'note', 'realization', 'minMemoryGb', 'needsAccelerator'], `${label}.option`)
        string(option.id, `${label}.option.id`, /^[a-z][a-z0-9-]+$/)
        string(option.name, `${label}.option.name`)
        if (option.note !== undefined) string(option.note, `${label}.option.note`)
        if (option.realization !== undefined && !REALIZATIONS.includes(option.realization)) throw new Error(`${label}.option.realization is invalid`)
        if (option.minMemoryGb !== undefined && (typeof option.minMemoryGb !== 'number' || !Number.isFinite(option.minMemoryGb) || option.minMemoryGb < 0)) throw new Error(`${label}.option.minMemoryGb must be a non-negative number`)
        if (option.needsAccelerator !== undefined && typeof option.needsAccelerator !== 'boolean') throw new Error(`${label}.option.needsAccelerator must be a boolean`)
      }
    } else if (setting.options !== undefined) {
      throw new Error(`${label}.options requires choice kind`)
    }
    if (setting.placeholder !== undefined && (setting.kind !== 'text' || typeof setting.placeholder !== 'string')) {
      throw new Error(`${label}.placeholder requires text kind and string value`)
    }
  }
}

const COMPUTE_TIERS = ['high', 'low', 'standard']

/**
 * `computeTiers` is the Unifier-readable fit of a package on one
 * install.computeTier graph (StackKits internal/usecasecatalog UseCase). It is
 * validated here so the pipeline binds to the real contract rather than
 * allowlisting an opaque key, but it stays deliberately unrendered under the
 * expanded use-case page too (see renderPages): the axis was superseded by
 * module-local profiles on 2026-09-01, and public docs must not publish a
 * concept the product is retiring, or any other install internal (settings,
 * kitCores, module ids/computeProfiles).
 */
function validateComputeTiers(useCase) {
  if (useCase.computeTiers === undefined) return
  const label = `${useCase.id}.computeTiers`
  keys(useCase.computeTiers, COMPUTE_TIERS, label)
  for (const [tier, fit] of Object.entries(useCase.computeTiers)) {
    keys(fit, ['included', 'functions', 'load', 'moduleSlug', 'reason', 'notes'], `${label}.${tier}`)
    if (typeof fit.included !== 'boolean') throw new Error(`${label}.${tier}.included must be a boolean`)
    if (fit.functions !== undefined) {
      if (!Array.isArray(fit.functions)) throw new Error(`${label}.${tier}.functions must be an array`)
      for (const entry of fit.functions) string(entry, `${label}.${tier}.functions entry`)
    }
    if (fit.notes !== undefined) {
      if (!Array.isArray(fit.notes)) throw new Error(`${label}.${tier}.notes must be an array`)
      for (const entry of fit.notes) string(entry, `${label}.${tier}.notes entry`)
    }
    if (fit.moduleSlug !== undefined) string(fit.moduleSlug, `${label}.${tier}.moduleSlug`, /^[a-z][a-z0-9-]+$/)
    if (fit.reason !== undefined) string(fit.reason, `${label}.${tier}.reason`)
    if (fit.load !== undefined) {
      keys(fit.load, ['residency', 'baseline', 'burst'], `${label}.${tier}.load`)
      for (const field of ['residency', 'baseline', 'burst']) string(fit.load[field], `${label}.${tier}.load.${field}`)
    }
  }
}

/**
 * `compatibility.os` stays validated so the sync binds to the release manifest
 * contract, but it is not rendered: operating-system rows come only from the
 * lifecycle evidence document (see renderPages), the single data basis every
 * StackKits compatibility surface shares.
 */
export function validateCompatibility(document, tag, useCaseIDs) {
  validateEnvelope(document, COMPATIBILITY_SCHEMA, tag)
  keys(document.compatibility, ['os', 'applicationDelivery'], 'compatibility')
  const os = document.compatibility.os
  const delivery = document.compatibility.applicationDelivery
  if (!Array.isArray(os) || !Array.isArray(delivery)) throw new Error('compatibility rows must be arrays')
  sortedUnique(os.map(row => row.id), 'OS IDs')
  for (const row of os) {
    keys(row, ['id', 'name', 'version', 'architecture', 'status', 'reason', 'evidenceRef'], `OS ${row.id ?? '?'}`)
    for (const field of ['id', 'name', 'version', 'architecture', 'status']) string(row[field], `OS ${row.id}.${field}`)
    if (!['unverified', 'unsupported', 'supported', 'preview'].includes(row.status)) throw new Error(`invalid OS status ${row.status}`)
    if (['supported', 'preview'].includes(row.status) && !/^https:\/\//.test(row.evidenceRef ?? '')) throw new Error(`positive OS row ${row.id} requires release evidence`)
    if (row.status === 'unsupported' && !row.reason) throw new Error(`unsupported OS row ${row.id} requires a policy reason`)
  }
  // StackKits orders rows by (useCaseRef, adapterRef) field by field, so a
  // use-case ID that prefixes another (mail, mail-server) sorts first. Comparing
  // the joined "a/b/c" string would order them the other way ("-" < "/").
  const deliveryKeys = delivery.map(row => `${row.useCaseRef}/${row.workloadRef}/${row.adapterRef}`)
  if (new Set(deliveryKeys).size !== deliveryKeys.length) throw new Error('application-delivery rows contain duplicates')
  for (let index = 1; index < delivery.length; index++) {
    const [previous, row] = [delivery[index - 1], delivery[index]]
    const order = previous.useCaseRef === row.useCaseRef ? (previous.adapterRef > row.adapterRef ? 1 : 0) : (previous.useCaseRef > row.useCaseRef ? 1 : 0)
    if (order) throw new Error('application-delivery rows must be sorted')
  }
  for (const row of delivery) {
    keys(row, ['useCaseRef', 'workloadRef', 'adapterRef', 'adapterName', 'status', 'capabilities', 'defaultAlternativeRef', 'defaultModuleRef'], 'application-delivery row')
    if (!useCaseIDs.has(row.useCaseRef)) throw new Error(`unknown useCaseRef ${row.useCaseRef}`)
    for (const field of ['useCaseRef', 'workloadRef', 'adapterRef', 'adapterName', 'status']) string(row[field], `applicationDelivery.${field}`)
    // Public v0.24.63 projects optional #ContractID values from the workload
    // default and its module; they are catalog intent, not deployment evidence.
    for (const field of ['defaultAlternativeRef', 'defaultModuleRef']) {
      if (row[field] !== undefined) string(row[field], `applicationDelivery.${field}`, /^[a-z][a-z0-9-]*$/)
    }
    if (!['unsupported', 'supported', 'preview', 'beta'].includes(row.status)) throw new Error(`invalid delivery status ${row.status}`)
    keys(row.capabilities, ['deployment', 'routeTLS', 'statusEvidence', 'backupRestore'], 'delivery capabilities')
    for (const field of ['deployment', 'routeTLS', 'statusEvidence', 'backupRestore']) {
      if (typeof row.capabilities[field] !== 'boolean') throw new Error(`delivery capability ${field} must be boolean`)
    }
  }
  return document
}

// The lifecycle evidence projection (StackKits docs/data/os-compat/latest.json)
// is published as a mutable asset on the release its runs cover. Runs land
// after a release, so that release may be older than the synced tag.
export const EVIDENCE_ASSET = 'stackkits-compatibility-evidence-v3.json'
// StackKits schemas/os-compat-matrix.schema.json $defs/release and $defs/slug.
const EVIDENCE_RELEASE = /^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/
const EVIDENCE_SLUG = /^[a-z0-9][a-z0-9.-]*$/
const EVIDENCE_GRADES = ['supported', 'preview', 'unverified']
// Grade wording shared verbatim with stackkit.cc/compatibility and StackKits
// docs/OS_COMPATIBILITY.md.
const GRADE_MEANINGS = [
  ['supported', 'Every lifecycle phase passed in the newest run on this release.'],
  ['preview', 'Install through verify passed in the newest run; a later phase failed.'],
  ['unverified', 'No completed run on this release yet, or the newest run failed before verify.'],
]
const BEST_ENVIRONMENT = 'Operating-system and hypervisor rows show the best result across the environments tested on this release; Kits by environment lists each environment on its own.'
const EVIDENCE_REASONS = {
  'current-release-receipt-pending': 'No lifecycle receipt for this release yet',
  'no-automated-lane': 'Not covered by the automated lifecycle tests yet',
  'install-failed': 'Install phase failed on this release',
  'init-failed': 'Init phase failed on this release',
  'generate-failed': 'Generate phase failed on this release',
  'apply-failed': 'Apply phase failed on this release',
  'setup-failed': 'Application setup failed on this release',
  'verify-failed': 'Verify phase failed on this release',
  'backup-failed': 'Backup phase failed on this release',
  'restore-failed': 'Restore phase failed on this release',
  'lan-access-failed': 'Local service addresses were not reachable from the home network',
  'cleanup-failed': 'Cleanup after the lifecycle run failed',
}
const EVIDENCE_FIELDS = ['grade', 'reasonCodes', 'verifiedPhases', 'lastVerifiedRelease']
const EVIDENCE_KITS = { 'basement-kit': 'Basement Kit', 'cloud-kit': 'Cloud Kit', 'modern-homelab': 'Modern Homelab' }

function validateEvidenceRow(row, identity, label) {
  keys(row, [...identity, ...EVIDENCE_FIELDS], label)
  if (!EVIDENCE_GRADES.includes(row.grade)) throw new Error(`${label} has invalid grade ${row.grade}`)
  if (!Array.isArray(row.reasonCodes) || row.reasonCodes.some(code => !(code in EVIDENCE_REASONS))) throw new Error(`${label} has unknown reason codes`)
  if (row.grade === 'supported' ? row.reasonCodes.length !== 0 : row.reasonCodes.length === 0) throw new Error(`${label} reason codes do not match its grade`)
  for (const phase of row.verifiedPhases ?? []) string(phase, `${label}.verifiedPhases`, /^(install|init|generate|apply|verify|backup|restore|lan-access|setup-[a-z0-9-]+)$/)
  if (row.lastVerifiedRelease !== undefined) string(row.lastVerifiedRelease, `${label}.lastVerifiedRelease`, EVIDENCE_RELEASE)
}

/**
 * Accepts the projection of any release up to `tag`: stackkitsVersion names
 * the release the runs cover, which trails the newest release until its runs
 * land. A projection bound to a release newer than the synced tag is rejected.
 */
export function validateEvidence(document, tag, authority = {}) {
  keys(document, ['schemaVersion', 'stackkitsVersion', 'generatedAt', 'results', 'virtualization', 'applications', 'environments', 'requestedStackkitsVersion', 'testedStackkitsVersion', 'referenceBinding', 'currentResult', 'currentPassCount', 'runtimeObservations', 'windowCoverage'], 'evidence')
  if (document.schemaVersion !== 3) throw new Error(`evidence schemaVersion=${document.schemaVersion}, want 3`)
  string(document.stackkitsVersion, 'evidence.stackkitsVersion', EVIDENCE_RELEASE)
  if (compareTags(document.stackkitsVersion, tag) > 0) throw new Error(`evidence is bound to ${document.stackkitsVersion}, newer than ${tag}`)
  string(document.generatedAt, 'evidence.generatedAt', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
  for (const field of ['results', 'virtualization', 'applications']) {
    if (!Array.isArray(document[field])) throw new Error(`evidence.${field} must be an array`)
  }
  for (const row of document.results) {
    validateEvidenceRow(row, ['os', 'architectures'], 'evidence OS row')
    keys(row.os, ['family', 'distribution', 'version'], 'evidence OS identity')
    string(row.os.family, 'evidence OS family', EVIDENCE_SLUG)
    string(row.os.distribution, 'evidence OS distribution', EVIDENCE_SLUG)
    string(row.os.version, 'evidence OS version', /^[A-Za-z0-9][A-Za-z0-9._-]*$/)
    for (const arch of row.architectures ?? []) string(arch, 'evidence OS architecture', /^(amd64|arm64)$/)
  }
  for (const row of document.virtualization) {
    validateEvidenceRow(row, ['id', 'name', 'rollout'], 'evidence hypervisor row')
    string(row.id, 'evidence hypervisor id', EVIDENCE_SLUG)
    string(row.name, 'evidence hypervisor name')
    if (row.rollout !== undefined) string(row.rollout, 'evidence hypervisor rollout', /^[^<>|\n]{1,240}$/)
  }
  for (const row of document.applications) {
    validateEvidenceRow(row, ['useCase', 'adapter'], 'evidence application row')
    string(row.useCase, 'evidence use case', EVIDENCE_SLUG)
    string(row.adapter, 'evidence adapter', EVIDENCE_SLUG)
  }
  if (document.environments !== undefined && !Array.isArray(document.environments)) throw new Error('evidence.environments must be an array')
  for (const row of document.environments ?? []) {
    validateEvidenceRow(row, ['kit', 'environment', 'name'], 'evidence environment row')
    if (!(row.kit in EVIDENCE_KITS)) throw new Error(`evidence environment row has unknown kit ${row.kit}`)
    string(row.environment, 'evidence environment id', EVIDENCE_SLUG)
    string(row.name, 'evidence environment name', /^[^<>|\n]{1,80}$/)
  }
  validateRuntimeProjection(document, authority)
  if (document.windowCoverage !== undefined) validateWindowCoverage(document.windowCoverage, authority)
  return document
}

function validateWindowCoverage(value, authority) {
  keys(value, ['reportSha256', 'candidateDigest', 'generatedAt', 'result', 'declared', 'passed', 'pending', 'failed', 'blocked', 'notRun', 'notProjected', 'obligations'], 'window coverage')
  for (const key of ['reportSha256', 'candidateDigest']) string(value[key], 'coverage digest', /^[a-f0-9]{64}$/)
  string(value.generatedAt, 'coverage time', /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/)
  const results = ['passed', 'pending', 'failed', 'blocked', 'not-run']
  if (!results.includes(value.result) || !Array.isArray(value.obligations) || !value.obligations.length) throw new Error('invalid coverage')
  const osIds = (authority.compatibility?.compatibility.os ?? []).map(os => os.id)
  const knownSuites = [
    'stackkits-standalone-core-restore',
    ...osIds.map(id => `stackkits-standalone-core-restore-${id}`),
    'stackkits-beta-public-package', 'stackkits-beta-stranger-browser', 'stackkits-beta-trio-trace', 'stackkits-beta-trio-upgrade',
    ...(authority.catalog?.catalog.useCases.flatMap(useCase => {
      const prefix = `stackkits-standalone-${useCase.id}-restore`
      return [prefix, ...osIds.map(id => `${prefix}-${id}`),
        ...(['files', 'photos'].includes(useCase.id) ? OBSERVATION_PLATFORMS.map(platform => `stackkits-${platform}-${useCase.id}-restore`) : [])]
    }) ?? []),
  ]
  if (authority.catalog?.catalog.useCases.some(useCase => useCase.id === 'files')) knownSuites.push('stackkits-retained-marketplace')
  const suites = new Set()
  for (const row of value.obligations) {
    keys(row, ['suite', 'result'], 'coverage obligation')
    if (!knownSuites.includes(row.suite)) throw new Error('coverage suite not in released catalog')
    if (!results.includes(row.result) || suites.has(row.suite)) throw new Error('invalid coverage obligation')
    suites.add(row.suite)
  }
  if ((value.notProjected !== undefined && (!Number.isSafeInteger(value.notProjected) || value.notProjected <= 0))
    || value.declared !== value.obligations.length + (value.notProjected ?? 0)
    || results.some(result => value[result === 'not-run' ? 'notRun' : result] !== value.obligations.filter(row => row.result === result).length)) throw new Error('coverage count mismatch')
}

const OBSERVATION_FIELDS = ['schemaVersion', 'id', 'subject', 'operationScope', 'originalOutcome', 'receiptSha256', 'operations', 'testedRelease', 'sourceCommit', 'producerCommit', 'controllerSourceCommit', 'artifactSha256', 'producerArtifactSha256', 'indexSha256', 'evidenceIndexSha256', 'catalogSha256', 'scenarioDefinitionsDigest', 'candidateDigest', 'consumerSha', 'suiteBindingSha256', 'suiteCandidateDigest', 'githubNativeArchiveSha256', 'githubSuiteArchiveSha256', 'githubMetadataSha256', 'windowReportSha256', 'suiteBindingState', 'observedAt', 'runtimeIdentity', 'capacity', 'executionState', 'applicability', 'currentResult', 'reasonCodes']
const BINDING_FIELDS = ['scope', 'operationScope', 'platform', 'requestedRelease', 'sourceCommit', 'producerCommit', 'artifactSha256', 'indexSha256', 'catalogSha256', 'scenarioDefinitionsDigest', 'candidateDigest', 'consumerSha', 'runtimeIdentity', 'requiredPhases']
const OBSERVATION_PLATFORMS = ['coolify']
const OBSERVATION_PHASES = ['install', 'init', 'generate', 'apply', 'verify', 'backup', 'restore', 'owner-activation', 'vault-email-verification', 'owner-setup', 'enrollment', 'connected', 'independent-readback', 'cleanup']
// Additive StackKits runtime-observation codec; this is no OS-support grade.
const RETAINED_FILES_SCOPE = 'retained-selective-files-removal'
const RETAINED_FILES_PHASES = ['verify', 'remove', 'retain-data', 'cleanup']
const OBSERVATION_RESULTS = ['PASS', 'FAIL', 'PARTIAL', 'NOT_RUN']

function validateRuntimeIdentity(value, document, authority) {
  keys(value, ['family', 'distribution', 'version', 'arch', 'environment'], 'runtime identity')
  const identities = document.results.map(row => row.os)
  const os = authority.compatibility?.compatibility.os ?? []
  const unknown = value.distribution === 'unknown' && value.version === 'unknown' && value.arch === 'unknown'
  if (!identities.some(identity => identity.family === value.family) ||
      (!unknown && (!['amd64', 'arm64'].includes(value.arch) || !identities.some(identity => identity.family === value.family && identity.distribution === value.distribution && identity.version === value.version) ||
        !os.some(row => row.id === `${value.distribution}-${value.version}` && row.version === value.version)))) throw new Error('runtime OS not in released compatibility inputs')
  const environments = new Set(['depot-vm', 'disposable-vm', 'retained-vm', 'retained-lxd-guest', 'physical-host', ...(document.environments ?? []).map(row => row.environment)])
  if (!environments.has(value.environment)) throw new Error('invalid runtime environment')
}

// This consumer validates the publisher's projection. It never turns observation
// time, an original PASS, or a catalog declaration into current acceptance.
function validateRuntimeProjection(document, authority) {
  const useCases = new Set(authority.catalog?.catalog.useCases.map(row => row.id) ?? [])
  const validPhase = name => OBSERVATION_PHASES.includes(name) || [...useCases].some(id => name === `setup-${id}` || name === `${id}-restart`)
  const fields = ['requestedStackkitsVersion', 'testedStackkitsVersion', 'referenceBinding', 'currentResult', 'currentPassCount', 'runtimeObservations']
  if (fields.every(field => document[field] === undefined)) return
  if (fields.some(field => document[field] === undefined)) throw new Error('incomplete runtime projection')
  string(document.requestedStackkitsVersion, 'requested release', EVIDENCE_RELEASE)
  if (document.testedStackkitsVersion !== null) string(document.testedStackkitsVersion, 'tested release', EVIDENCE_RELEASE)
  const binding = document.referenceBinding
  keys(binding, BINDING_FIELDS, 'reference binding')
  if (binding.operationScope !== undefined && binding.operationScope !== RETAINED_FILES_SCOPE) throw new Error('invalid reference operation scope')
  if (binding.platform !== undefined && (!OBSERVATION_PLATFORMS.includes(binding.platform) || binding.operationScope !== undefined)) throw new Error('invalid reference platform')
  if (!['product-artifact', 'test-window-candidate'].includes(binding.scope)) throw new Error('invalid reference scope')
  if (binding.requestedRelease !== document.requestedStackkitsVersion) throw new Error('reference release mismatch')
  for (const key of ['sourceCommit', 'producerCommit', 'consumerSha']) if (binding[key] !== undefined) string(binding[key], 'reference source', /^[a-f0-9]{40}$/)
  for (const key of ['artifactSha256', 'indexSha256', 'catalogSha256', 'scenarioDefinitionsDigest', 'candidateDigest']) if (binding[key] !== undefined) string(binding[key], 'reference digest', /^[a-f0-9]{64}$/)
  if (binding.runtimeIdentity !== undefined) validateRuntimeIdentity(binding.runtimeIdentity, document, authority)
  if (binding.requiredPhases !== undefined && (!Array.isArray(binding.requiredPhases) || !binding.requiredPhases.length || binding.requiredPhases.some(phase => !(binding.operationScope === RETAINED_FILES_SCOPE ? RETAINED_FILES_PHASES.includes(phase) : validPhase(phase))))) throw new Error('invalid required phases')
  if (!Array.isArray(document.runtimeObservations) || !OBSERVATION_RESULTS.includes(document.currentResult)) throw new Error('invalid runtime projection')
  const ids = new Set()
  for (const row of document.runtimeObservations) {
    keys(row, OBSERVATION_FIELDS, 'runtime observation')
    if (row.schemaVersion !== 'stackkits.runtime-observation/v1') throw new Error('invalid observation schema')
    string(row.receiptSha256, 'receipt digest', /^[a-f0-9]{64}$/)
    const archiveBindings = ['githubNativeArchiveSha256', 'githubSuiteArchiveSha256', 'githubMetadataSha256', 'windowReportSha256']
    const identity = row.suiteBindingState === 'artifact-verified' ? [row.receiptSha256, row.suiteBindingSha256, ...archiveBindings.map(key => row[key])].join(':') : row.suiteBindingSha256 ? `${row.receiptSha256}:${row.suiteBindingSha256}` : null
    const observationDigest = identity ? createHash('sha256').update(identity).digest('hex') : row.receiptSha256
    if (row.id !== `runtime_${observationDigest}` || ids.has(row.id)) throw new Error('invalid observation identity')
    ids.add(row.id)
    keys(row.subject, ['kind', 'product', 'useCase', 'platform'], 'observation subject')
    const native = row.subject.kind === 'StackKitUseCase' && row.subject.product === 'stackkits' && useCases.has(row.subject.useCase)
      && (row.subject.platform === undefined || (['files', 'photos'].includes(row.subject.useCase) && OBSERVATION_PLATFORMS.includes(row.subject.platform)))
    const product = row.subject.kind === 'Product' && row.subject.product === 'guard' && row.subject.useCase === undefined && row.subject.platform === undefined
    if (!native && !product) throw new Error('invalid observation subject')
    const retained = row.operationScope === RETAINED_FILES_SCOPE
    if (row.operationScope !== undefined && !retained) throw new Error('invalid observation operation scope')
    if (retained && (!native || row.subject.useCase !== 'files' || row.subject.platform !== undefined || row.suiteBindingState !== 'artifact-verified'
      || row.runtimeIdentity?.family !== 'linux' || row.runtimeIdentity.distribution !== 'ubuntu'
      || row.runtimeIdentity.version !== '24.04' || row.runtimeIdentity.arch !== 'amd64'
      || row.runtimeIdentity.environment !== 'retained-lxd-guest')) throw new Error('invalid retained Files scope')
    if (!retained && row.runtimeIdentity?.environment === 'retained-lxd-guest') throw new Error('retained runtime requires operation scope')
    for (const key of ['sourceCommit', 'producerCommit', 'controllerSourceCommit', 'consumerSha']) if (row[key] !== undefined) string(row[key], 'observation source', /^[a-f0-9]{40}$/)
    for (const key of ['artifactSha256', 'producerArtifactSha256', 'indexSha256', 'evidenceIndexSha256', 'catalogSha256', 'scenarioDefinitionsDigest', 'candidateDigest', 'suiteBindingSha256', 'suiteCandidateDigest', 'githubNativeArchiveSha256', 'githubSuiteArchiveSha256', 'githubMetadataSha256', 'windowReportSha256']) if (row[key] !== undefined) string(row[key], 'observation digest', /^[a-f0-9]{64}$/)
    if (row.suiteBindingState !== undefined && !['source-only', 'artifact-verified'].includes(row.suiteBindingState)) throw new Error('invalid suite binding')
    if (row.suiteBindingState === 'artifact-verified' && (archiveBindings.some(key => !row[key]) || !row.candidateDigest || row.candidateDigest !== row.suiteCandidateDigest || row.consumerSha !== row.producerCommit)) throw new Error('incomplete artifact binding')
    if (row.testedRelease !== undefined) string(row.testedRelease, 'observation release', EVIDENCE_RELEASE)
    if (row.observedAt !== undefined && !/^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/.test(row.observedAt)) throw new Error('invalid observation time')
    if (row.runtimeIdentity !== undefined) validateRuntimeIdentity(row.runtimeIdentity, document, authority)
    if (row.capacity !== undefined) {
      keys(row.capacity, ['cpus', 'memoryMiB', 'diskGiB'], 'capacity')
      if (Object.values(row.capacity).some(value => !Number.isSafeInteger(value) || value <= 0)) throw new Error('invalid capacity')
    }
    if (!OBSERVATION_RESULTS.includes(row.originalOutcome) || !OBSERVATION_RESULTS.includes(row.currentResult)
      || !['passed', 'failed', 'partial', 'not-run'].includes(row.executionState)
      || !['current', 'historical', 'unbound', 'stale'].includes(row.applicability)
      || !Array.isArray(row.reasonCodes) || row.reasonCodes.some(code => !['release-mismatch', 'exact-bindings-required', 'reference-binding-mismatch', 'required-phases-incomplete'].includes(code))) throw new Error('invalid observation state')
    if (!Array.isArray(row.operations)) throw new Error('invalid observation operations')
    const phases = new Set()
    for (const operation of row.operations) {
      keys(operation, ['name', 'status'], 'observation operation')
      if (!(retained ? RETAINED_FILES_PHASES.includes(operation.name) : validPhase(operation.name)) || phases.has(operation.name) || !['passed', 'failed', 'partial', 'not-run'].includes(operation.status)) throw new Error('invalid observation operation')
      phases.add(operation.name)
    }
    if (retained && phases.size !== RETAINED_FILES_PHASES.length) throw new Error('incomplete retained operations')
    if (row.applicability === 'current') {
      if (binding.operationScope !== row.operationScope || binding.platform !== row.subject.platform || binding.requestedRelease !== row.testedRelease || !binding.runtimeIdentity || !row.runtimeIdentity
        || (retained && ['candidateDigest', 'indexSha256', 'consumerSha'].some(key => !binding[key] || binding[key] !== row[key]))
        || ['sourceCommit', 'producerCommit', 'artifactSha256'].some(key => !binding[key] || binding[key] !== row[key])
        || BINDING_FIELDS.filter(key => !['scope', 'platform', 'requestedRelease', 'runtimeIdentity', 'requiredPhases'].includes(key)).some(key => binding[key] !== undefined && binding[key] !== row[key])
        || (!retained && binding.scope === 'test-window-candidate' && ['indexSha256', 'catalogSha256', 'scenarioDefinitionsDigest', 'candidateDigest', 'consumerSha'].some(key => !binding[key] || binding[key] !== row[key]))
        || JSON.stringify(normalize(binding.runtimeIdentity)) !== JSON.stringify(normalize(row.runtimeIdentity))) throw new Error('unbound current observation')
    } else if (row.currentResult !== 'NOT_RUN') throw new Error('historical observation cannot qualify current release')
    if (row.currentResult === 'PASS') {
      const mandatory = retained ? RETAINED_FILES_PHASES : native ? ['install', 'init', 'generate', 'apply', `setup-${row.subject.useCase}`, 'verify', 'backup', 'restore', 'cleanup'] : ['owner-setup', 'install', 'enrollment', 'connected', 'independent-readback', 'cleanup']
      if (row.originalOutcome !== 'PASS' || row.executionState !== 'passed' || [...mandatory, ...(binding.requiredPhases ?? [])].some(name => !row.operations.some(op => op.name === name && op.status === 'passed'))) throw new Error('incomplete current observation')
    }
  }
  if (document.currentPassCount !== document.runtimeObservations.filter(row => row.currentResult === 'PASS').length || (document.currentResult === 'PASS' && !document.currentPassCount)) throw new Error('invalid current pass count')
}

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

// The recommended release (D-2026-11-10-18): the newest release on which every
// declared test lane passed. The installer installs it, the CLI prints it and
// the site names it; the docs name the same document, so no page names a
// release the install command would not install.
const RECOMMENDED_RELEASE_SCHEMA = 'stackkits.recommended-release/v1'
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/

const RECOMMENDED_DIGEST = /^(sha256:)?[a-f0-9]{64}$/

// `stackkits.recommended-release/v1` grows additively (PB-1): readers that
// know only `recommended_tag` and `newest_tag` keep working, and this one
// validates the additive fields only when they are present and non-null.
function optionalField(document, field, pattern) {
  const value = document[field] ?? null
  if (value !== null) string(value, `recommended release ${field}`, pattern)
  return value
}

export function validateRecommendedRelease(document) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('the recommended release document is not an object')
  if (document.schemaVersion !== RECOMMENDED_RELEASE_SCHEMA) throw new Error(`unexpected recommended release schema ${document.schemaVersion}`)
  const tag = document.recommended_tag ?? null
  if (tag !== null && !RELEASE_TAG.test(tag)) throw new Error(`invalid recommended tag ${tag}`)
  const newest = document.newest_tag ?? null
  if (newest !== null && !RELEASE_TAG.test(newest)) throw new Error(`invalid newest tag ${newest}`)
  return {
    tag,
    newest,
    checksumsSha256: optionalField(document, 'recommended_checksums_sha256', RECOMMENDED_DIGEST),
    osCompatFeedUrl: optionalField(document, 'os_compat_feed_url', /^https:\/\/[^\s]+$/),
    osCompatFeedSha256: optionalField(document, 'os_compat_feed_sha256', RECOMMENDED_DIGEST),
    osCompatMatrixSha256: optionalField(document, 'os_compat_matrix_sha256', RECOMMENDED_DIGEST),
    retainedPredecessorTag: optionalField(document, 'retained_predecessor_tag', RELEASE_TAG),
    evidenceSha: optionalField(document, 'evidence_sha', /^[a-f0-9]{40}$/)
  }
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

function version(tag) { return tag.slice(1).split('.').map(Number) }
function compareTags(a, b) {
  const av = version(a), bv = version(b)
  for (let index = 0; index < 3; index++) if (av[index] !== bv[index]) return av[index] - bv[index]
  return 0
}

function writeExact(target, content) {
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content)
}

// The newest stored projection not newer than `tag`. Each one lives under the
// release it is bound to, so a later sync without an incoming asset renders
// what the last handover delivered even when that release trails `tag`.
function storedEvidence(releases, tag, authority) {
  if (!existsSync(releases)) return null
  const bound = readdirSync(releases)
    .filter(name => EVIDENCE_RELEASE.test(name) && compareTags(name, tag) <= 0 && existsSync(path.join(releases, name, EVIDENCE_ASSET)))
    .sort(compareTags)
    .at(-1)
  if (!bound) return null
  const document = validateEvidence(JSON.parse(readFileSync(path.join(releases, bound, EVIDENCE_ASSET), 'utf8')), tag, authority)
  if (document.stackkitsVersion !== bound) throw new Error(`stored evidence under ${bound} is bound to ${document.stackkitsVersion}`)
  return document
}

const CATALOG_ASSET = 'stackkits-use-case-catalog-v1.json'
const COMPATIBILITY_ASSET = 'stackkits-compatibility-v1.json'

// Reads and validates the immutable release manifests in `dir`: a release
// download or a stored snapshot under data/stackkits/releases/<tag>.
function readManifests(dir, tag) {
  const catalogBytes = readFileSync(path.join(dir, CATALOG_ASSET), 'utf8')
  const compatibilityBytes = readFileSync(path.join(dir, COMPATIBILITY_ASSET), 'utf8')
  const catalog = validateCatalog(JSON.parse(catalogBytes), tag)
  const compatibility = validateCompatibility(JSON.parse(compatibilityBytes), tag, new Set(catalog.catalog.useCases.map(item => item.id)))
  if (JSON.stringify(catalog.release) !== JSON.stringify(compatibility.release)) throw new Error('catalog and compatibility release identity differ')
  if (catalog.generatedAt !== compatibility.generatedAt || catalog.generatorVersion !== compatibility.generatorVersion) throw new Error('manifest generator provenance differs')
  return { catalogBytes, compatibilityBytes, catalog, compatibility }
}

// Snapshots accumulate one directory per synced release. The pages need only
// the release they show and the release the stored lifecycle evidence is bound
// to; a later sync for any other tag re-creates its snapshot from the release.
function pruneSnapshots(releases, keep) {
  for (const name of readdirSync(releases)) {
    if (/^v\d+\.\d+\.\d+$/.test(name) && !keep.has(name)) rmSync(path.join(releases, name), { recursive: true, force: true })
  }
}

function docsRedirects(repoRoot) {
  const docsPath = path.join(repoRoot, 'docs.json')
  if (!existsSync(docsPath)) return new Map()
  const redirects = JSON.parse(readFileSync(docsPath, 'utf8')).redirects ?? []
  return new Map(redirects.map(redirect => [redirect.source, redirect.destination]))
}

export function syncRelease({ repoRoot, inputDir, tag, recommendedFile = null }) {
  string(tag, 'tag', /^v\d+\.\d+\.\d+$/)
  const synced = readManifests(inputDir, tag)
  // The recommended release is read from the release mirror, the same document
  // the installer, the CLI and the site read. It is optional here: without it
  // the page says that it could not be read instead of naming a release.
  const recommended = recommendedFile && existsSync(recommendedFile)
    ? validateRecommendedRelease(JSON.parse(readFileSync(recommendedFile, 'utf8')))
    : null
  const incomingPath = path.join(inputDir, EVIDENCE_ASSET)
  const incomingBytes = existsSync(incomingPath) ? readFileSync(incomingPath, 'utf8') : null
  const incoming = incomingBytes ? validateEvidence(JSON.parse(incomingBytes), tag, synced) : null

  const releases = path.join(repoRoot, 'data', 'stackkits', 'releases')
  for (const [name, bytes] of [[CATALOG_ASSET, synced.catalogBytes], [COMPATIBILITY_ASSET, synced.compatibilityBytes]]) {
    const target = path.join(releases, tag, name)
    if (existsSync(target) && readFileSync(target, 'utf8') !== bytes) throw new Error(`immutable snapshot differs: ${target}`)
    writeExact(target, bytes)
  }
  // Evidence is mutable: the incoming projection is the one StackKits publishes
  // now for its release, so it replaces the stored document of that release.
  if (incoming) writeExact(path.join(releases, incoming.stackkitsVersion, EVIDENCE_ASSET), incomingBytes)

  const latestPath = path.join(repoRoot, 'data', 'stackkits', 'latest.json')
  const current = existsSync(latestPath) ? JSON.parse(readFileSync(latestPath, 'utf8')) : null
  const promoted = !current || compareTags(tag, current.tag) >= 0
  const shown = promoted ? synced : readManifests(path.join(releases, current.tag), current.tag)
  if (current && current.tag === shown.catalog.release.tag && (current.catalogDigest !== shown.catalog.contentDigest || current.compatibilityDigest !== shown.compatibility.contentDigest)) {
    throw new Error(`latest ${current.tag} digest changed`)
  }
  if (promoted) {
    const latest = {
      schemaVersion: 'stackkits-docs-snapshot/v1', tag,
      catalogDigest: synced.catalog.contentDigest, compatibilityDigest: synced.compatibility.contentDigest,
      release: synced.catalog.release, generatedAt: synced.catalog.generatedAt, generatedBy: GENERATOR
    }
    writeExact(latestPath, `${JSON.stringify(latest, null, 2)}\n`)
  }

  // The use-case page shows the latest release. The compatibility pages bind to
  // the recommended release whenever one is named (PB-1), so a routine sync of a
  // newer release neither re-grades its rows to `unverified` nor drops its
  // stored evidence. Without a recommendation, or without the recommended
  // release's stored manifests, they follow the latest release as before.
  const bound = boundRelease(releases, recommended, synced, shown)
  // The pages render from the store, not from the incoming asset, so a sync for
  // an older tag that updates a projection re-renders the pages, and an older
  // incoming projection never displaces a newer stored one.
  const evidence = storedEvidence(releases, bound.manifests.catalog.release.tag, bound.manifests)
  const pageExists = route => {
    if (typeof route !== 'string' || !route.startsWith('/')) return false
    const clean = route.split(/[?#]/, 1)[0].slice(1).replace(/\/+$/, '')
    if (!clean || clean.includes('..')) return false
    return existsSync(path.join(repoRoot, `${clean}.mdx`)) || existsSync(path.join(repoRoot, clean, 'index.mdx'))
  }
  const pages = renderPages(shown.catalog, shown.compatibility, evidence, docsRedirects(repoRoot), recommended, bound.manifests, pageExists)
  writeExact(path.join(repoRoot, 'stackkits', 'reference', 'use-case-catalog.mdx'), pages.useCases)
  writeExact(path.join(repoRoot, 'stackkits', 'reference', 'os-compatibility.mdx'), pages.os)
  writeExact(path.join(repoRoot, 'stackkits', 'reference', 'application-delivery-compatibility.mdx'), pages.delivery)
  // The latest release's own stored projection stays so promoting it later
  // needs no new download.
  const latestEvidence = bound.manifests === shown ? evidence : storedEvidence(releases, shown.catalog.release.tag, shown)
  pruneSnapshots(releases, new Set([shown.catalog.release.tag, bound.manifests.catalog.release.tag, evidence?.stackkitsVersion, latestEvidence?.stackkitsVersion].filter(Boolean)))
  return { promoted, catalog: synced.catalog, compatibility: synced.compatibility, shownTag: shown.catalog.release.tag, boundTag: bound.manifests.catalog.release.tag, evidence }
}

// The release the compatibility pages are bound to: the recommended release
// when its manifests are the incoming ones or a stored snapshot, else the shown
// latest release.
function boundRelease(releases, recommended, synced, shown) {
  const tag = recommended?.tag ?? null
  if (!tag || tag === shown.catalog.release.tag) return { manifests: shown }
  if (tag === synced.catalog.release.tag) return { manifests: synced }
  const dir = path.join(releases, tag)
  if (existsSync(path.join(dir, CATALOG_ASSET)) && existsSync(path.join(dir, COMPATIBILITY_ASSET))) return { manifests: readManifests(dir, tag) }
  return { manifests: shown }
}

function main() {
  const args = process.argv.slice(2)
  const value = name => args[args.indexOf(name) + 1]
  if (!args.includes('--write') || !value('--from-dir') || !value('--tag')) throw new Error('usage: node sync-stackkits-release-docs.mjs --from-dir <dir> --tag <vX.Y.Z> [--recommended <file>] [--repo-root <dir>] --write')
  // `--repo-root` redirects every read and write, so a fixture proves a sync
  // without touching this checkout.
  const repoRoot = args.includes('--repo-root') ? path.resolve(value('--repo-root')) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const recommendedArg = args.includes('--recommended') ? value('--recommended') : null
  const result = syncRelease({ repoRoot, inputDir: path.resolve(value('--from-dir')), tag: value('--tag'), recommendedFile: recommendedArg ? path.resolve(recommendedArg) : null })
  process.stdout.write(`stackkits_docs_sync: ${result.promoted ? 'promoted' : 'stored'} ${result.catalog.release.tag}; catalog shows ${result.shownTag}, compatibility pages bound to ${result.boundTag}, lifecycle evidence ${result.evidence?.stackkitsVersion ?? 'not published'}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() }
  catch {
    // Public workflow logs must not serialize rejected input or private paths.
    process.stderr.write('stackkits_docs_sync: rejected release inputs\n')
    process.exitCode = 1
  }
}
