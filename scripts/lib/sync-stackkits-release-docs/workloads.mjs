import { CONTRACT_ID, keys, sortedUnique, string } from './validation.mjs'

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
export function validateAlternatives(owner, label) {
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
      keys(module, ['id', 'computeProfiles', 'storageProfiles', 'acceleratorProfiles', 'computeProfileFacts', 'acceleratorProfileFacts', 'cloudEligible', 'memoryLimits'], `${label}.alternatives.modules`)
      // `cloudEligible` (v0.67.18) marks a module the Cloud kit may run; an
      // install internal like the profile facts, never rendered here.
      if (module.cloudEligible !== undefined && typeof module.cloudEligible !== 'boolean') throw new Error(`${label}.alternatives.modules.cloudEligible must be boolean`)
      if (module.memoryLimits !== undefined) {
        if (!Array.isArray(module.memoryLimits)) throw new Error(`${label}.alternatives.modules.memoryLimits must be an array`)
        for (const limit of module.memoryLimits) {
          keys(limit, ['componentId', 'default', 'maximum'], `${label}.alternatives.modules.memoryLimits`)
          string(limit.componentId, `${label}.alternatives.modules.memoryLimits.componentId`, CONTRACT_ID)
          string(limit.default, `${label}.alternatives.modules.memoryLimits.default`)
          string(limit.maximum, `${label}.alternatives.modules.memoryLimits.maximum`)
        }
      }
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
  keys(value, ['settings', 'secretRefs', 'notApplicable'], label)
  if (!Array.isArray(value.settings) || !Array.isArray(value.secretRefs)) throw new Error(`${label}.settings and secretRefs must be arrays`)
  if (new Set(value.secretRefs).size !== value.secretRefs.length || value.secretRefs.some(ref => typeof ref !== 'string')) throw new Error(`${label}.secretRefs must be unique strings`)
  if (value.notApplicable !== undefined) {
    keys(value.notApplicable, ['reason'], `${label}.notApplicable`)
    string(value.notApplicable.reason, `${label}.notApplicable.reason`)
  }
  for (const setting of value.settings) {
    keys(setting, ['key', 'type', 'label', 'help', 'default', 'options', 'optionLabels', 'min', 'max', 'step', 'unit', 'maxLength', 'pattern', 'format', 'widens'], `${label}.settings`)
    if (typeof setting.key !== 'string') throw new Error(`${label}.settings.key must be a string`)
    string(setting.label, `${label}.settings.label`)
    if (!['string', 'number', 'boolean'].includes(setting.type)) throw new Error(`${label}.settings.type is invalid`)
    for (const field of ['help', 'unit', 'pattern', 'format', 'widens']) {
      if (setting[field] !== undefined) string(setting[field], `${label}.settings.${field}`)
    }
    if (setting.default !== undefined && !['string', 'number', 'boolean'].includes(typeof setting.default)) throw new Error(`${label}.settings.default must be scalar`)
    for (const field of ['min', 'max', 'step', 'maxLength']) {
      if (setting[field] !== undefined && (typeof setting[field] !== 'number' || !Number.isFinite(setting[field]))) throw new Error(`${label}.settings.${field} must be a finite number`)
    }
    if (setting.options !== undefined && (!Array.isArray(setting.options) || setting.options.length === 0 || setting.options.some(option => !['string', 'number', 'boolean'].includes(typeof option)))) throw new Error(`${label}.settings.options must be non-empty scalar values`)
    if (setting.optionLabels !== undefined) {
      if (!setting.optionLabels || typeof setting.optionLabels !== 'object' || Array.isArray(setting.optionLabels)) throw new Error(`${label}.settings.optionLabels must be an object`)
      for (const [optKey, optLabel] of Object.entries(setting.optionLabels)) string(optLabel, `${label}.settings.optionLabels.${optKey}`)
    }
  }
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
export function validateAddOns(useCase) {
  const label = `${useCase.id}.addOns`
  if (!Array.isArray(useCase.addOns)) throw new Error(`${label} must be an array`)
  sortedUnique(useCase.addOns.map(addOn => addOn.id), `${label} IDs`)
  for (const addOn of useCase.addOns) validateWorkload(addOn, `${label} ${addOn.id ?? '?'}`)
}

export function validateKitCores(kitCores) {
  if (kitCores === undefined) return
  if (!Array.isArray(kitCores)) throw new Error('catalog.kitCores must be an array')
  sortedUnique(kitCores.map(core => core.id), 'catalog kit-core IDs')
  for (const core of kitCores) {
    validateWorkload(core, `kitCore ${core.id ?? '?'}`)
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
export function validateComputeTiers(useCase) {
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
