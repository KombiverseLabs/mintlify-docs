// Project the canonical Gateway contract at a release or explicit source snapshot.
// Gateway has no product CLI surface, so this projection emits API pages only.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openApiPaths, withoutAliasPaths } from './render-api-surface-reference.mjs'
import { LOCALES, sync as syncNavigation } from './i18n/sync-navigation.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = 'identity/reference/api/openapi.yaml'
const directory = 'identity/reference/api'
const generator = 'render-gateway-api-reference'

function requireValue(condition, message) {
  if (!condition) throw new Error(message)
}

// Operations only staff may call stay in the Gateway contract, which its own tools read, and out of the public
// reference. Each one is listed after a review; an unlisted one that names itself staff-only stops the render.
const STAFF_OPERATIONS = new Set([
  'GET /v1/supply-dock/admin/directory',
  'PATCH /v1/supply-dock/admin/directory',
  'GET /v1/supply-dock/admin/resources',
  'PATCH /v1/supply-dock/admin/resources/{productId}',
  'GET /v1/supply-dock/staff-bundles',
  'PUT /v1/supply-dock/staff-bundles/{bundleId}',
])

// How an operation names itself staff-only: its route, its operation id, or a sentence that limits its callers to a
// staff role. A customer operation may mention staff (impersonation, display lag) or administrative state.
const STAFF_ROUTE = /\/(?:admin|administration|operators?|staff)(?:[-/]|$)/i
const STAFF_ID = /(?:^s|S)taff(?![a-z])|(?:^a|A)dmin(?:istrat(?:ion|ive|or))?(?![a-z])|(?:^o|O)perator(?![a-z])/
const STAFF_ROLE = String.raw`(?:staff(?![ -](?:impersonation|change))|admins?|administrators?|operators?)`
const STAFF_CALLERS = new RegExp([
  String.raw`\bglobal_admin\b`,
  String.raw`\bdirect human ${STAFF_ROLE}\b`,
  String.raw`\bstaff[ -](?:only|roles?|person|members?|accounts?)\b`,
  String.raw`\b${STAFF_ROLE}(?:[ -]only| roles?)\b`,
  String.raw`\b(?:only|requires?|restricted to|limited to|reserved for)(?: (?:for|by|to|an?|the|kombify|signed-in|platform))* ${STAFF_ROLE}\b`,
].join('|'), 'i')

// The blocks of a YAML map at `indent`: [key, first line, line after the last]. Blank lines and comments that
// precede the next key stay with the block above it.
function blocks(lines, start, end, indent) {
  const found = []
  const key = new RegExp(`^ {${indent}}(['"]?)([^\\s'"#][^'"]*?)\\1:(?:\\s|$)`)
  for (let index = start; index < end; index++) {
    const match = key.exec(lines[index])
    if (match) found.push([match[2], index, end])
    if (match && found.length > 1) found.at(-2)[2] = index
  }
  return found
}

const references = (lines) => [...lines.join('\n').matchAll(/#\/components\/([A-Za-z]+)\/([A-Za-z0-9._-]+)/g)].map((match) => `${match[1]}/${match[2]}`)

export function withoutStaffOperations(yaml) {
  let lines = yaml.split('\n')
  const top = (name) => blocks(lines, 0, lines.length, 0).find(([key]) => key === name)
  const drop = (from, to) => { const removed = lines.slice(from, to); lines = [...lines.slice(0, from), ...lines.slice(to)]; return removed }
  const matched = [], unreviewed = [], cuts = []
  const [, pathsStart, pathsEnd] = top('paths')
  for (const [route, from, to] of blocks(lines, pathsStart + 1, pathsEnd, 2)) {
    const operations = blocks(lines, from + 1, to, 4).filter(([key]) => /^(?:get|put|post|delete|options|head|patch|trace)$/.test(key))
    requireValue(operations.length, `Gateway path ${route} has no readable operation`)
    const staff = operations.filter(([method, first, last]) => {
      const name = `${method.toUpperCase()} ${route}`
      const body = lines.slice(first, last)
      const id = /^ {6}operationId:\s*['"]?([\w.-]+)/m.exec(body.join('\n'))?.[1] ?? ''
      const reviewed = STAFF_OPERATIONS.has(name)
      const named = STAFF_ROUTE.test(route) || STAFF_ID.test(id) || STAFF_CALLERS.test(body.join(' ').replace(/\s+/g, ' '))
      if (named) matched.push(name)
      if (named && !reviewed) unreviewed.push(name)
      return reviewed
    })
    if (staff.length === operations.length) cuts.push([from, to])
    else for (const [, first, last] of staff) cuts.push([first, last])
  }
  requireValue(!unreviewed.length, `The Gateway contract has staff-only operations nobody reviewed: ${unreviewed.join(', ')}. List them in STAFF_OPERATIONS of ${generator}.mjs, or correct their wording if customers may call them`)
  const removed = cuts.reverse().flatMap(([from, to]) => drop(from, to))
  // A component goes only when a removed part used it and nothing that stays does.
  const dropped = []
  const queue = references(removed)
  while (queue.length) {
    const [kind, name] = queue.shift().split('/')
    const [, componentsStart, componentsEnd] = top('components')
    const group = blocks(lines, componentsStart + 1, componentsEnd, 2).find(([key]) => key === kind)
    const component = group && blocks(lines, group[1] + 1, group[2], 4).find(([key]) => key === name)
    if (!component) continue
    const [, from, to] = component
    if (references([...lines.slice(0, from), ...lines.slice(to)]).includes(`${kind}/${name}`)) continue
    queue.push(...references(drop(from, to)))
    dropped.push(`${kind}/${name}`)
  }
  return { yaml: lines.join('\n'), matched, dropped }
}

/**
 * A documented response header may be named `x-kombify-*`, which every check of this site reads as an internal
 * annotation. Header names ignore case, so the reference writes them `X-Kombify-*` and the checks stay strict.
 */
function withHeaderNames(yaml) {
  const lines = yaml.split('\n')
  const indent = (line) => line.length - line.trimStart().length
  return lines.map((line, index) => {
    if (!/^\s+['"]?x-kombify-[a-z-]+['"]?\s*:/.test(line)) return line
    const parent = lines.slice(0, index).findLast((above) => above.trim() && indent(above) < indent(line))
    if (!/^\s*headers:\s*$/.test(parent ?? '')) return line
    return line.replace(/x-kombify-[a-z-]+/, (name) => name.replace(/(^|-)[a-z]/g, (start) => start.toUpperCase()))
  }).join('\n')
}

export function renderGatewayReference({ openapi, release, sourceSha, sourceSnapshot = false }) {
  requireValue(sourceSnapshot ? release === undefined : /^v\d+\.\d+\.\d+$/.test(release), 'Choose a published Gateway release or a source snapshot, never both')
  requireValue(/^[a-f0-9]{40}$/.test(sourceSha), 'Use the full immutable release source SHA')
  const normalized = openapi.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  requireValue(/^openapi:\s*['"]?3\.1\./m.test(normalized), 'Gateway contract must be OpenAPI 3.1')
  requireValue(/^  title:\s*['"]?kombify Gateway API['"]?\s*$/m.test(normalized), 'Expected the canonical Gateway API contract')
  requireValue(!/^\s*(?:-\s+)?['"]?x-kombify-[a-z-]+['"]?\s*:/m.test(withHeaderNames(normalized)), 'Public contract must not contain internal x-kombify annotations')
  const paths = openApiPaths(normalized)
  requireValue(paths.length > 0 && paths.includes('/gateway/health'), 'Gateway contract needs its public edge paths')
  requireValue(paths.every(route => !/(^|\/)internal(\/|$)/i.test(route)), 'Public contract contains an internal route')
  const contentHash = `sha256:${createHash('sha256').update(normalized).digest('hex')}`
  const header = [
    `# Generated by ${generator}; do not edit.`,
    sourceSnapshot ? '# Gateway source snapshot (not a published release)' : `# Gateway release: ${release}`,
    `# Source: ${sourceSha}:docs/openapi.yaml`,
    `# Content hash: ${contentHash}`,
    sourceSnapshot
      ? '# This reference describes the source revision above; deployed availability is not asserted.'
      : '# This reference describes that published release, not an unqualified newer runtime.',
    '',
  ].join('\n')
  // A colon followed by a space cannot occur in a plain YAML description, and
  // an unquoted comma inside a flow-mapping description splits the mapping.
  const reference = withoutStaffOperations(withoutAliasPaths(withHeaderNames(normalized)))
  const publicContract = reference.yaml
    .replace(
      /^(\s+description: )(?!["'|>{\[])(.*: .*)$/gm,
      (_, prefix, value) => prefix + JSON.stringify(value),
    )
    .replace(
      /^(\s+["'][0-9]{3}["']: \{ description: )(?!["'])(.*,.*)( \})$/gm,
      (_, prefix, value, suffix) => prefix + JSON.stringify(value) + suffix,
    )
  return { content: header + publicContract.replace(/\s*$/, '\n'), contentHash, paths: openApiPaths(publicContract).length, staffOperations: reference.matched, staffComponents: reference.dropped }
}

function requireAdvance(held, { release, sourceSha, contentHash }) {
  const previous = /^# Gateway release: (v\d+\.\d+\.\d+)$/m.exec(held)?.[1]
  const previousSnapshot = /^# Gateway source snapshot \(not a published release\)$/m.test(held)
  const previousSource = /^# Source: ([a-f0-9]{40}):docs\/openapi\.yaml$/m.exec(held)?.[1]
  const previousHash = /^# Content hash: (sha256:[a-f0-9]{64})$/m.exec(held)?.[1]
  requireValue((previous || previousSnapshot) && previousSource && previousHash, 'Existing Gateway reference has no qualified source identity')
  requireValue(sourceSha !== previousSource || contentHash === previousHash, 'Immutable Gateway source content changed')
  if (!previous || release === undefined) return
  const oldVersion = previous.slice(1).split('.').map(BigInt)
  const nextVersion = release.slice(1).split('.').map(BigInt)
  const differing = nextVersion.findIndex((number, index) => number !== oldVersion[index])
  requireValue(differing < 0 || nextVersion[differing] > oldVersion[differing], `Refusing Gateway reference downgrade from ${previous} to ${release}`)
  requireValue(release !== previous || (sourceSha === previousSource && contentHash === previousHash), 'Published Gateway release identity changed; inspect its source before any write')
}

export function syncGatewayReference({ repoRoot = root, openapi, release, sourceSha, sourceSnapshot = false, mode, previous }) {
  requireValue(mode === 'write' || mode === 'check', 'Choose write or check')
  const rendered = renderGatewayReference({ openapi, release, sourceSha, sourceSnapshot })
  const specPath = path.join(repoRoot, source)
  const identity = { release, sourceSha, contentHash: rendered.contentHash }
  if (existsSync(specPath)) requireAdvance(readFileSync(specPath, 'utf8'), identity)
  if (previous !== undefined) requireAdvance(previous, identity)
  const docsPath = path.join(repoRoot, 'docs.json')
  const original = readFileSync(docsPath, 'utf8')
  const docs = JSON.parse(original)
  const english = docs.navigation?.languages?.find(branch => branch.language === 'en')
  const tab = english?.tabs?.find(candidate => candidate.tab === 'Identity & Access')
  requireValue(Array.isArray(tab?.groups), 'Missing public Identity & Access navigation')
  const group = { group: 'Gateway API', icon: 'code', openapi: { source, directory } }
  const existing = tab.groups.findIndex(candidate => candidate.openapi?.source === source)
  const navigationChanged = existing < 0 || JSON.stringify(tab.groups[existing]) !== JSON.stringify(group)
  if (existing < 0) tab.groups.push(group)
  else tab.groups[existing] = group
  const nextDocs = navigationChanged ? `${JSON.stringify(syncNavigation(docs, Object.keys(LOCALES)), null, 2)}\n` : original
  const drift = []
  if (!existsSync(specPath) || readFileSync(specPath, 'utf8') !== rendered.content) drift.push(source)
  if (original !== nextDocs) drift.push('docs.json')
  if (mode === 'write') {
    mkdirSync(path.dirname(specPath), { recursive: true })
    writeFileSync(specPath, rendered.content)
    writeFileSync(docsPath, nextDocs)
  }
  return { release, sourceSha, contentHash: rendered.contentHash, paths: rendered.paths, staffOperations: rendered.staffOperations, staffComponents: rendered.staffComponents, locales: 1 + Object.keys(LOCALES).length, drift: mode === 'check' ? drift : [] }
}

function main() {
  const args = process.argv.slice(2)
  const options = {}
  for (let index = 0; index < args.length; index++) {
    const name = args[index]
    if (name === '--write' || name === '--check') {
      requireValue(!options.mode, 'Choose exactly one mode')
      options.mode = name.slice(2)
    } else if (name === '--source-snapshot') {
      requireValue(!options.sourceSnapshot, 'Duplicate --source-snapshot')
      options.sourceSnapshot = true
    } else {
      requireValue(['--openapi', '--release', '--source-sha', '--previous'].includes(name), `Unknown option ${name}`)
      requireValue(!Object.hasOwn(options, name) && typeof args[index + 1] === 'string', `Missing or duplicate ${name}`)
      options[name] = args[++index]
    }
  }
  requireValue(options.mode && options['--openapi'] && (options['--release'] || options.sourceSnapshot) && options['--source-sha'], 'Usage: render-gateway-api-reference.mjs --openapi <contract> (--release <tag> | --source-snapshot) --source-sha <sha> (--write | --check)')
  const result = syncGatewayReference({ openapi: readFileSync(path.resolve(options['--openapi']), 'utf8'), release: options['--release'], sourceSha: options['--source-sha'], sourceSnapshot: options.sourceSnapshot, mode: options.mode,
    ...(options['--previous'] ? { previous: readFileSync(path.resolve(options['--previous']), 'utf8') } : {}) })
  console.log(JSON.stringify(result))
  if (result.drift.length) process.exitCode = 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main()
