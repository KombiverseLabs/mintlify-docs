import { createHash } from 'node:crypto'
import { compareTags, keys, normalize, string } from './validation.mjs'

// The lifecycle evidence projection (StackKits docs/data/os-compat/latest.json)
// is published as a mutable asset on the release its runs cover. Runs land
// after a release, so that release may be older than the synced tag.
export const EVIDENCE_ASSET = 'stackkits-compatibility-evidence-v3.json'
// StackKits schemas/os-compat-matrix.schema.json $defs/release and $defs/slug.
export const EVIDENCE_RELEASE = /^v(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/
const EVIDENCE_SLUG = /^[a-z0-9][a-z0-9.-]*$/
const EVIDENCE_GRADES = ['supported', 'preview', 'unverified']

export const EVIDENCE_REASONS = {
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
export const EVIDENCE_KITS = { 'basement-kit': 'Basement Kit', 'cloud-kit': 'Cloud Kit', 'modern-homelab': 'Modern Homelab' }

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
export const RETAINED_FILES_SCOPE = 'retained-selective-files-removal'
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
