import { CATALOG_SCHEMA, CONTRACT_ID, keys, sortedUnique, string, validateEnvelope } from './validation.mjs'
import { validateAddOns, validateAlternatives, validateComputeTiers, validateKitCores } from './workloads.mjs'

export function validateCatalog(document, tag) {
  validateEnvelope(document, CATALOG_SCHEMA, tag)
  keys(document.catalog, ['authoring', 'useCases', 'kitCores', 'platformCatalog', 'blueprintProfiles'], 'catalog')
  if (document.catalog.platformCatalog !== undefined) validatePlatformCatalog(document.catalog.platformCatalog)
  if (document.catalog.blueprintProfiles !== undefined) validateBlueprintProfiles(document.catalog.blueprintProfiles)
  if (document.catalog.authoring !== undefined) {
    keys(document.catalog.authoring, ['retainedRemovalCandidates'], 'catalog.authoring')
    if (typeof document.catalog.authoring.retainedRemovalCandidates !== 'boolean') throw new Error('catalog.authoring.retainedRemovalCandidates must be boolean')
  }
  if (!Array.isArray(document.catalog.useCases)) throw new Error('catalog.useCases must be an array')
  sortedUnique(document.catalog.useCases.map(item => item.id), 'catalog use-case IDs')
  for (const useCase of document.catalog.useCases) {
    keys(useCase, ['id', 'title', 'description', 'components', 'computeTiers', 'settings', 'capabilities', 'docs', 'workloadRef', 'defaultAlternative', 'alternatives', 'addOns', 'bundles', 'mainUseCase', 'templates', 'firstSteps', 'layer', 'planned'], `useCase ${useCase.id ?? '?'}`)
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
    if (useCase.planned !== undefined) {
      keys(useCase.planned, ['reason', 'candidates'], `${useCase.id}.planned`)
      string(useCase.planned.reason, `${useCase.id}.planned.reason`)
      if (!Array.isArray(useCase.planned.candidates) || useCase.planned.candidates.length === 0) throw new Error(`${useCase.id}.planned.candidates must be a non-empty array`)
      for (const candidate of useCase.planned.candidates) string(candidate, `${useCase.id}.planned.candidates entry`, CONTRACT_ID)
    }
    validateStarts(useCase)
  }
  validateKitCores(document.catalog.kitCores)
  return document
}

/**
 * `blueprintProfiles` (StackKits internal/usecasecatalog BlueprintProfile,
 * projection of foundation.#UseCaseBlueprintProfile) are named multi-goal
 * starting sets. Validated with closed field lists, not rendered.
 */
function validateBlueprintProfiles(profiles) {
  if (!Array.isArray(profiles) || profiles.length === 0) throw new Error('catalog.blueprintProfiles must be a non-empty array')
  const ids = new Set()
  for (const profile of profiles) {
    const label = `blueprintProfile ${profile?.id ?? '?'}`
    keys(profile, ['id', 'goals', 'allGoals', 'standardGoals', 'expansion', 'allowedExpansion', 'blueprintGoals', 'optionalWorkloads'], label)
    string(profile.id, `${label}.id`, CONTRACT_ID)
    if (ids.has(profile.id)) throw new Error(`catalog.blueprintProfiles contains duplicate ${profile.id}`)
    ids.add(profile.id)
    if (profile.allGoals !== undefined && typeof profile.allGoals !== 'boolean') throw new Error(`${label}.allGoals must be boolean`)
    for (const field of ['goals', 'standardGoals', 'expansion', 'allowedExpansion', 'blueprintGoals']) {
      if (!Array.isArray(profile[field])) throw new Error(`${label}.${field} must be an array`)
      for (const entry of profile[field]) string(entry, `${label}.${field} entry`, CONTRACT_ID)
    }
    if (profile.optionalWorkloads !== undefined) {
      if (!Array.isArray(profile.optionalWorkloads)) throw new Error(`${label}.optionalWorkloads must be an array`)
      for (const entry of profile.optionalWorkloads) string(entry, `${label}.optionalWorkloads entry`, CONTRACT_ID)
    }
  }
}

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

// Groups the use-case page: `id` matches one of the fixed MAIN_USE_CASE_ORDER
// entries or an unrecognized main use case yet to be added there.
function validateMainUseCase(value, label) {
  keys(value, ['id', 'title'], label)
  string(value.id, `${label}.id`, /^[a-z][a-z0-9-]*$/)
  string(value.title, `${label}.title`)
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
