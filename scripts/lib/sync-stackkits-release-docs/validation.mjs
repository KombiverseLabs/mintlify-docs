import { createHash } from 'node:crypto'

export const CATALOG_SCHEMA = 'stackkits-use-case-catalog/v1'
const COMPATIBILITY_SCHEMA = 'stackkits-compatibility/v1'
export const GENERATOR = 'stackkit docs sync-release-manifests'

export const CONTRACT_ID = /^[a-z][a-z0-9-]+$/

export function normalize(value) {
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

export function keys(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object`)
  const unknown = Object.keys(value).filter(key => !allowed.includes(key))
  if (unknown.length) throw new Error(`${label} has unknown fields: ${unknown.join(', ')}`)
}

export function string(value, label, pattern) {
  if (typeof value !== 'string' || value.length === 0 || (pattern && !pattern.test(value))) throw new Error(`${label} is invalid`)
}

export function sortedUnique(values, label) {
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

export function validateEnvelope(document, schema, tag) {
  keys(document, ['schemaVersion', 'release', 'generatedAt', 'generatorVersion', schema === CATALOG_SCHEMA ? 'catalog' : 'compatibility', 'contentDigest'], schema)
  if (document.schemaVersion !== schema) throw new Error(`expected ${schema}`)
  validateRelease(document.release, tag)
  string(document.generatedAt, 'generatedAt')
  if (Number.isNaN(Date.parse(document.generatedAt))) throw new Error('generatedAt is invalid')
  string(document.generatorVersion, 'generatorVersion')
  if (document.contentDigest !== canonicalDigest(document)) throw new Error(`${schema} contentDigest mismatch`)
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

// The release mirror names one target: `newest_tag`, the newest published
// release, which the install command installs. `recommended_tag` only says
// whether that same release passed every declared test lane; a value for any
// other release is history and never selects a release or supports a claim.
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

// Whether the install target `tag` is qualified. A document that names another
// newest release contradicts the target, so nothing is rendered from it.
export function isQualified(recommended, tag) {
  if (recommended.newest !== tag) throw new Error(`the recommended release document names ${recommended.newest ?? 'no release'} as newest, not ${tag}`)
  return recommended.tag === tag
}

// The matrix of a lifecycle feed, or null unless its bytes have the published
// digest, it covers exactly `tag` and no row takes support from another release.
export function boundFeed(bytes, digest, tag) {
  if (createHash('sha256').update(bytes).digest('hex') !== String(digest).replace(/^sha256:/, '')) return null
  const { latest } = JSON.parse(bytes)
  if (latest?.stackkitsVersion !== tag) return null
  const rows = [latest.results, latest.virtualization, latest.applications, latest.environments].flatMap(list => list ?? [])
  return rows.some(row => row.grade === 'supported' && row.lastVerifiedRelease !== tag) ? null : latest
}

function version(tag) { return tag.slice(1).split('.').map(Number) }
export function compareTags(a, b) {
  const av = version(a), bv = version(b)
  for (let index = 0; index < 3; index++) if (av[index] !== bv[index]) return av[index] - bv[index]
  return 0
}
