import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { canonicalDigest, compareTags, GENERATOR, string, validateCompatibility, validateRecommendedRelease } from './lib/sync-stackkits-release-docs/validation.mjs'
import { validateCatalog } from './lib/sync-stackkits-release-docs/catalog.mjs'
import { EVIDENCE_ASSET, EVIDENCE_RELEASE, validateEvidence } from './lib/sync-stackkits-release-docs/evidence.mjs'
import { renderPages } from './lib/sync-stackkits-release-docs/rendering.mjs'

export { canonicalDigest, EVIDENCE_ASSET, renderPages, validateCatalog, validateCompatibility, validateEvidence, validateRecommendedRelease }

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
