import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { canonicalDigest, compareTags, GENERATOR, isQualified, string, validateCompatibility, validateRecommendedRelease } from './lib/sync-stackkits-release-docs/validation.mjs'
import { validateCatalog } from './lib/sync-stackkits-release-docs/catalog.mjs'
import { EVIDENCE_ASSET, validateEvidence } from './lib/sync-stackkits-release-docs/evidence.mjs'
import { renderPages } from './lib/sync-stackkits-release-docs/rendering.mjs'

export { canonicalDigest, EVIDENCE_ASSET, isQualified, renderPages, validateCatalog, validateCompatibility, validateEvidence, validateRecommendedRelease }

function writeExact(target, content) {
  mkdirSync(path.dirname(target), { recursive: true })
  writeFileSync(target, content)
}

const CATALOG_ASSET = 'stackkits-use-case-catalog-v1.json'
const COMPATIBILITY_ASSET = 'stackkits-compatibility-v1.json'

// Reads and validates the immutable release manifests downloaded to `dir`.
function readManifests(dir, tag) {
  const catalogBytes = readFileSync(path.join(dir, CATALOG_ASSET), 'utf8')
  const compatibilityBytes = readFileSync(path.join(dir, COMPATIBILITY_ASSET), 'utf8')
  const catalog = validateCatalog(JSON.parse(catalogBytes), tag)
  const compatibility = validateCompatibility(JSON.parse(compatibilityBytes), tag, new Set(catalog.catalog.useCases.map(item => item.id)))
  if (JSON.stringify(catalog.release) !== JSON.stringify(compatibility.release)) throw new Error('catalog and compatibility release identity differ')
  if (catalog.generatedAt !== compatibility.generatedAt || catalog.generatorVersion !== compatibility.generatorVersion) throw new Error('manifest generator provenance differs')
  return { catalogBytes, compatibilityBytes, catalog, compatibility }
}

// The pages show one release, so only its snapshot stays.
function pruneSnapshots(releases, tag) {
  for (const name of readdirSync(releases)) {
    if (/^v\d+\.\d+\.\d+$/.test(name) && name !== tag) rmSync(path.join(releases, name), { recursive: true, force: true })
  }
}

function docsRedirects(repoRoot) {
  const docsPath = path.join(repoRoot, 'docs.json')
  if (!existsSync(docsPath)) return new Map()
  const redirects = JSON.parse(readFileSync(docsPath, 'utf8')).redirects ?? []
  return new Map(redirects.map(redirect => [redirect.source, redirect.destination]))
}

// `tag` is the current install target. Every page binds to it; lifecycle
// evidence counts only when the release mirror qualifies that same release.
export function syncRelease({ repoRoot, inputDir, tag, recommendedFile }) {
  string(tag, 'tag', /^v\d+\.\d+\.\d+$/)
  const { catalogBytes, compatibilityBytes, catalog, compatibility } = readManifests(inputDir, tag)
  const qualified = isQualified(validateRecommendedRelease(JSON.parse(readFileSync(recommendedFile, 'utf8'))), tag)
  const incomingPath = path.join(inputDir, EVIDENCE_ASSET)
  const evidenceBytes = qualified && existsSync(incomingPath) ? readFileSync(incomingPath, 'utf8') : null
  const evidence = evidenceBytes ? validateEvidence(JSON.parse(evidenceBytes), tag, { catalog, compatibility }) : null

  const latestPath = path.join(repoRoot, 'data', 'stackkits', 'latest.json')
  const current = existsSync(latestPath) ? JSON.parse(readFileSync(latestPath, 'utf8')) : null
  if (current && compareTags(tag, current.tag) < 0) throw new Error(`${tag} is older than the documented ${current.tag}`)
  if (current?.tag === tag && (current.catalogDigest !== catalog.contentDigest || current.compatibilityDigest !== compatibility.contentDigest)) {
    throw new Error(`latest ${tag} digest changed`)
  }

  const releases = path.join(repoRoot, 'data', 'stackkits', 'releases')
  for (const [name, bytes] of [[CATALOG_ASSET, catalogBytes], [COMPATIBILITY_ASSET, compatibilityBytes]]) {
    const target = path.join(releases, tag, name)
    if (existsSync(target) && readFileSync(target, 'utf8') !== bytes) throw new Error(`immutable snapshot differs: ${target}`)
    writeExact(target, bytes)
  }
  // Evidence is mutable: the stored copy is always the one the pages show now.
  const evidencePath = path.join(releases, tag, EVIDENCE_ASSET)
  if (evidence) writeExact(evidencePath, evidenceBytes)
  else rmSync(evidencePath, { force: true })
  writeExact(latestPath, `${JSON.stringify({
    schemaVersion: 'stackkits-docs-snapshot/v1', tag,
    catalogDigest: catalog.contentDigest, compatibilityDigest: compatibility.contentDigest,
    release: catalog.release, generatedAt: catalog.generatedAt, generatedBy: GENERATOR
  }, null, 2)}\n`)

  const pageExists = route => {
    if (typeof route !== 'string' || !route.startsWith('/')) return false
    const clean = route.split(/[?#]/, 1)[0].slice(1).replace(/\/+$/, '')
    if (!clean || clean.includes('..')) return false
    return existsSync(path.join(repoRoot, `${clean}.mdx`)) || existsSync(path.join(repoRoot, clean, 'index.mdx'))
  }
  const pages = renderPages(catalog, compatibility, evidence, docsRedirects(repoRoot), pageExists)
  writeExact(path.join(repoRoot, 'stackkits', 'reference', 'use-case-catalog.mdx'), pages.useCases)
  writeExact(path.join(repoRoot, 'stackkits', 'reference', 'os-compatibility.mdx'), pages.os)
  writeExact(path.join(repoRoot, 'stackkits', 'reference', 'application-delivery-compatibility.mdx'), pages.delivery)
  pruneSnapshots(releases, tag)
  return { catalog, compatibility, evidence }
}

function main() {
  const args = process.argv.slice(2)
  const value = name => args[args.indexOf(name) + 1]
  if (!args.includes('--write') || !value('--from-dir') || !value('--tag') || !args.includes('--recommended') || !value('--recommended')) throw new Error('usage: node sync-stackkits-release-docs.mjs --from-dir <dir> --tag <vX.Y.Z> --recommended <file> [--repo-root <dir>] --write')
  // `--repo-root` redirects every read and write, so a fixture proves a sync
  // without touching this checkout.
  const repoRoot = args.includes('--repo-root') ? path.resolve(value('--repo-root')) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const result = syncRelease({ repoRoot, inputDir: path.resolve(value('--from-dir')), tag: value('--tag'), recommendedFile: path.resolve(value('--recommended')) })
  process.stdout.write(`stackkits_docs_sync: ${result.catalog.release.tag}; lifecycle evidence ${result.evidence ? 'published' : 'not published, every system unverified'}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() }
  catch {
    // Public workflow logs must not serialize rejected input or private paths.
    process.stderr.write('stackkits_docs_sync: rejected release inputs\n')
    process.exitCode = 1
  }
}
