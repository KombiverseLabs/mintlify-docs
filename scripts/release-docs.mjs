#!/usr/bin/env node
// Brings the generated reference pages to the newest published release of their product, and the customer changelogs
// (scripts/release-changelog.mjs) to every stable release published since the last hand-written entries.
//
//   node scripts/release-docs.mjs collect --out <dir>                  read published release data (network, read-only)
//   node scripts/release-docs.mjs render --in <dir> [--export <dir>]   run the generators on that data (no network)
//
// The two halves run in separate jobs of .github/workflows/delivery.yml, so the generators never share a machine with
// a credential. `collect` reads public data with GH_TOKEN (optional) and the Gateway contract with GATEWAY_TOKEN.
// `render` needs a clean checkout with the locked Mintlify CLI (npm ci --ignore-scripts), and leaves its result staged; `--export` writes the patch and the manifest that the
// workspace publisher (scripts/mintlify-generated-publication.mjs, producer `releases`) admits as data.
//
// A product that fails keeps its committed pages and is reported; the other products still move. A changelog is its own
// entry, so release notes that must not become public text do not hold back the reference pages of the product.
// SpeechKit has only a changelog: since #743 its pages link `releases/latest` and carry no generated content.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { addReleases, CHANGELOGS, publishedReleases } from './release-changelog.mjs'
import { renderGatewayReference } from './render-gateway-api-reference.mjs'
import { unexpectedStackkitsReleasePaths } from './stackkits-generated-only-paths.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const changelogOf = (product) => `${product}-changelog`
const PRODUCTS = ['stackkits', 'homelab', 'gateway', ...Object.keys(CHANGELOGS).map(changelogOf)]
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/
const SHA = /^[0-9a-f]{40}$/
const MIRROR = 'https://assets.kombify.io/stackkits/releases/'
const GATEWAY_HEALTH = 'https://api.kombify.io/gateway/health'
const HOMELAB_PAGE = 'homelab/reference/api/openapi.yaml'
const GATEWAY_PAGE = 'identity/reference/api/openapi.yaml'
const GENERATED = ['data/stackkits', 'stackkits', 'ar', 'de', 'es', 'hi', 'zh-Hans', 'homelab/reference', 'identity/reference', 'changelog', 'docs.json']

function requireValue(condition, message) {
  if (!condition) throw new Error(message)
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function read(url, { token, accept } = {}) {
  const response = await fetch(url, {
    headers: { 'user-agent': 'kombify-release-docs', 'cache-control': 'no-cache', ...(accept ? { accept } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(60_000),
  })
  requireValue(response.ok, `${url} answered HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

const api = async (resource, token = process.env.GH_TOKEN) =>
  JSON.parse(await read(`https://api.github.com/${resource}`, { token, accept: 'application/vnd.github+json' }))
const content = (repo, file, ref, token = process.env.GH_TOKEN) =>
  read(`https://api.github.com/repos/${repo}/contents/${file}?ref=${ref}`, { token, accept: 'application/vnd.github.raw+json' })

async function commitOf(repo, tag) {
  const { sha } = await api(`repos/${repo}/commits/${tag}`)
  requireValue(SHA.test(sha ?? ''), `${repo} ${tag} has no commit`)
  return sha
}

const save = (directory, name, bytes) => {
  mkdirSync(directory, { recursive: true })
  writeFileSync(path.join(directory, name), bytes)
}

async function stackkitsManifests(release, directory) {
  requireValue(RELEASE_TAG.test(release.tag_name) && !release.draft && !release.prerelease, `StackKits ${release.tag_name} is not a published release`)
  for (const name of ['stackkits-use-case-catalog-v1.json', 'stackkits-compatibility-v1.json']) {
    const asset = release.assets.find((candidate) => candidate.name === name)
    requireValue(asset, `StackKits ${release.tag_name} does not carry ${name}`)
    save(directory, name, await read(asset.browser_download_url))
  }
}

// Every source names its own release: the manifests are assets of the release, the command reference is the file of
// the release commit, and the lifecycle evidence is the feed whose digest the recommended-release document names.
async function collectStackkits(directory) {
  const repo = 'kombifyio/StackKits'
  const newest = await api(`repos/${repo}/releases/latest`)
  const tag = newest.tag_name
  await stackkitsManifests(newest, path.join(directory, 'newest'))
  const sourceSha = await commitOf(repo, tag)
  save(directory, 'cli-reference.json', await content(repo, 'docs/data/cli-reference/latest.json', sourceSha))

  const recommendedBytes = await read(`${MIRROR}recommended.json`)
  const recommended = JSON.parse(recommendedBytes)
  requireValue(recommended.schemaVersion === 'stackkits.recommended-release/v1', 'The recommended-release document has an unknown schema')
  save(directory, 'recommended.json', recommendedBytes)
  const recommendedTag = recommended.recommended_tag
  if (!recommendedTag) return { tag, sourceSha }
  requireValue(RELEASE_TAG.test(recommendedTag), 'The recommended-release document names no release tag')
  const bound = path.join(directory, recommendedTag === tag ? 'newest' : 'recommended')
  if (recommendedTag !== tag) await stackkitsManifests(await api(`repos/${repo}/releases/tags/${recommendedTag}`), bound)
  // Without the feed the compatibility pages would call every tested system unverified, so a missing one is an error.
  requireValue(String(recommended.os_compat_feed_url).startsWith(MIRROR), 'The recommended release names no lifecycle feed on the release mirror')
  const feed = await read(recommended.os_compat_feed_url)
  requireValue(sha256(feed) === String(recommended.os_compat_feed_sha256).replace(/^sha256:/, ''), 'The lifecycle feed differs from the digest of the recommended release')
  const { latest } = JSON.parse(feed)
  requireValue(latest?.stackkitsVersion === recommendedTag, `The lifecycle feed is not bound to ${recommendedTag}`)
  save(bound, 'stackkits-compatibility-evidence-v3.json', `${JSON.stringify(latest, null, 2)}\n`)
  return { tag, sourceSha, recommendedTag }
}

async function collectHomelab(directory) {
  const repo = 'kombifyio/Homelab'
  // The repository also publishes component releases, and Alpha builds as prereleases: the product's own tags count.
  const tags = (await api(`repos/${repo}/releases?per_page=100`))
    .filter((release) => !release.draft && release.published_at && RELEASE_TAG.test(release.tag_name)).map((release) => release.tag_name)
  const tag = tags.sort((left, right) => left.localeCompare(right, 'en', { numeric: true })).at(-1)
  requireValue(tag, 'Homelab has no published release')
  const sourceSha = await commitOf(repo, tag)
  for (const name of ['api-surface.json', 'openapi.public.yaml']) save(directory, name, await content(repo, `api/surface/${name}`, sourceSha))
  return { tag, sourceSha }
}

// Gateway has made no GitHub release since v0.68.5 (2026-10-12). What it published is what answers at the public
// address, and the health document there names the exact source commit.
async function collectGateway(directory) {
  const health = JSON.parse(await read(GATEWAY_HEALTH))
  const sourceSha = health.release?.sha
  requireValue(SHA.test(sourceSha ?? '') && health.release.exact === true && health.release_channel === 'stable' &&
    health.deployment?.exact_sha_bound === true && health.deployment.sha === sourceSha, 'The live Gateway does not name one exact stable source commit')
  requireValue(process.env.GATEWAY_TOKEN, 'GATEWAY_TOKEN is missing: the Gateway contract needs a read token for kombify-Gateway')
  save(directory, 'openapi.yaml', await content('KombiverseLabs/kombify-Gateway', 'docs/openapi.yaml', sourceSha, process.env.GATEWAY_TOKEN))
  return { tag: `live ${sourceSha.slice(0, 12)}`, sourceSha }
}

async function collectChangelog(product, directory) {
  const { repo } = CHANGELOGS[product]
  const releases = publishedReleases(await api(`repos/${repo}/releases?per_page=100`))
  requireValue(releases.length, `${repo} answered without a published stable release`)
  save(directory, 'releases.json', `${JSON.stringify(releases, null, 2)}\n`)
  return { tag: releases[0].tag }
}

async function collect(out) {
  requireValue(!existsSync(out), `${out} exists; collect writes a new directory`)
  const collectors = { stackkits: collectStackkits, homelab: collectHomelab, gateway: collectGateway }
  for (const product of Object.keys(CHANGELOGS)) collectors[changelogOf(product)] = (directory) => collectChangelog(product, directory)
  const products = {}
  for (const product of PRODUCTS) {
    try { products[product] = await collectors[product](path.join(out, product)) }
    catch (error) { products[product] = { error: error.message } }
    console.log(`release_docs_collect: ${product} ${products[product].error ? `FAILED ${products[product].error}` : products[product].tag}`)
  }
  save(out, 'products.json', `${JSON.stringify(products, null, 2)}\n`)
}

function git(args, options = {}) {
  const run = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options })
  requireValue(run.status === 0, `git ${args[0]} failed: ${String(run.stderr).trim()}`)
  return run.stdout
}

function generator(script, args) {
  const run = spawnSync(process.execPath, [path.join(root, 'scripts', script), ...args], { cwd: root, encoding: 'utf8' })
  process.stdout.write(run.stdout ?? '')
  process.stderr.write(run.stderr ?? '')
  requireValue(run.status === 0, `${script} rejected the release data`)
}

// The site's own validator refuses the whole site for one invalid contract, so each product's contract meets it alone
// first: an invalid one costs its product the update, not the others.
function validContract(product, file) {
  const run = spawnSync(process.execPath, [path.join(root, 'scripts/mint-local.mjs'), 'openapi', file], { cwd: root, encoding: 'utf8', timeout: 60_000 })
  if (run.status === 0) return
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
  process.stderr.write(output)
  // The CLI wraps at 80 columns: a full line broke inside a word, a shorter one at a space.
  const text = output.split(/\r?\n/).reduce((joined, line) => joined + line.trim() + (line.length >= 80 ? '' : ' '), '')
  const problems = (text.split('OpenAPI schema:')[1] ?? '').split(/ (?=\/\S+: )/).map((problem) => problem.trim())
    .filter((problem) => problem && !problem.endsWith('if must match "else" schema'))
  throw new Error(problems.length
    ? `the ${product} contract is not valid OpenAPI. ${problems.join('; ').slice(0, 600)}`
    : `the ${product} contract did not pass the site's OpenAPI check; the step log has its output`)
}

const RENDERERS = {
  stackkits(directory, { tag, sourceSha, recommendedTag }) {
    const recommended = ['--recommended', path.join(directory, 'recommended.json'), '--write']
    // The recommended release first: the compatibility pages bind to its stored manifests once the newest one lands.
    if (recommendedTag && recommendedTag !== tag)
      generator('sync-stackkits-release-docs.mjs', ['--from-dir', path.join(directory, 'recommended'), '--tag', recommendedTag, ...recommended])
    generator('sync-stackkits-release-docs.mjs', ['--from-dir', path.join(directory, 'newest'), '--tag', tag, ...recommended])
    generator('render-stackkits-cli-reference.mjs', ['--from', path.join(directory, 'cli-reference.json'), '--source-sha', sourceSha, '--write'])
    const unexpected = unexpectedStackkitsReleasePaths(git(['status', '--porcelain', '--untracked-files=all']))
    requireValue(!unexpected.length, `StackKits changed paths outside its generated pages: ${unexpected.join(', ')}`)
  },
  homelab(directory, { tag, sourceSha }) {
    const args = ['--product', 'homelab', '--surface', path.join(directory, 'api-surface.json'), '--openapi', path.join(directory, 'openapi.public.yaml'), '--release', tag, '--source-sha', sourceSha]
    generator('render-api-surface-reference.mjs', [...args, '--write'])
    generator('render-api-surface-reference.mjs', [...args, '--check'])
    validContract('Homelab', HOMELAB_PAGE)
  },
  gateway(directory, { sourceSha }) {
    const file = path.join(directory, 'openapi.yaml')
    // Gateway deploys several times a day; a page that reads the same is no reason for a pull request and a site build.
    // Only the header names the source commit and the contract digest.
    const page = (text) => text.replace(/^(?:#.*\n)+/, '')
    const { content } = renderGatewayReference({ openapi: readFileSync(file, 'utf8'), sourceSha, sourceSnapshot: true })
    if (page(readFileSync(path.join(root, GATEWAY_PAGE), 'utf8')) === page(content)) return
    const args = ['--openapi', file, '--source-snapshot', '--source-sha', sourceSha]
    generator('render-gateway-api-reference.mjs', [...args, '--write'])
    generator('render-gateway-api-reference.mjs', [...args, '--check'])
    validContract('Gateway', GATEWAY_PAGE)
  },
}

for (const product of Object.keys(CHANGELOGS)) {
  RENDERERS[changelogOf(product)] = (directory) => {
    const file = path.join(root, 'changelog', `${product}.mdx`)
    const { page, skipped } = addReleases(readFileSync(file, 'utf8'), product, JSON.parse(readFileSync(path.join(directory, 'releases.json'), 'utf8')))
    writeFileSync(file, page)
    generator('assert-public-safety.mjs', [])
    if (skipped.length) return `no customer text, no entry: ${skipped.join(', ')}`
  }
}

function render(input, exportTo) {
  requireValue(!git(['status', '--porcelain']).trim(), 'render needs a clean checkout')
  requireValue(existsSync(path.join(root, 'node_modules/mint')), 'render needs the locked Mintlify CLI: npm ci --ignore-scripts')
  const products = JSON.parse(readFileSync(path.join(input, 'products.json'), 'utf8'))
  const failed = []
  const lines = ['## Release docs', '', '| Product | Release | Result |', '| --- | --- | --- |']
  for (const product of PRODUCTS) {
    const release = products[product] ?? { error: 'no collected data' }
    const before = git(['write-tree']).trim()
    let result
    try {
      requireValue(!release.error, release.error)
      const note = RENDERERS[product](path.join(input, product), release)
      git(['add', '--all'])
      const stat = git(['diff', '--cached', '--shortstat', before]).trim()
      result = [stat || 'already current', note].filter(Boolean).join('; ')
    } catch (error) {
      // Back to the state the previous product left; the checkout was clean, so every untracked file here is ours.
      git(['reset', '--quiet'])
      git(['read-tree', before])
      git(['checkout-index', '--all', '--force'])
      git(['clean', '-fdq', '--', ...GENERATED])
      failed.push(product)
      result = `FAILED, committed pages kept: ${error.message}`
    }
    lines.push(`| ${product} | ${release.tag ?? '-'} | ${result.replaceAll('|', '/')} |`)
  }
  lines.push('| speechkit | - | left out: its pages link `releases/latest` and carry no generated content (#743) |',
    '| cloud-changelog | - | left out: the releases are private and no identity here reads them |', '')
  console.log(lines.join('\n'))
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`)
  const patch = git(['diff', '--cached', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD'], { encoding: 'buffer' })
  if (exportTo) {
    save(exportTo, 'candidate.patch', patch)
    save(exportTo, 'manifest.json', `${JSON.stringify({
      schema: 'kombify.mintlify-generated.v1', producer: 'releases', source_sha: git(['rev-parse', 'HEAD']).trim(),
      run_id: process.env.GITHUB_RUN_ID, run_attempt: process.env.GITHUB_RUN_ATTEMPT, patch_sha256: sha256(patch),
    })}\n`)
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${patch.length > 0}\nfailed=${failed.join(' ')}\n`)
}

const [mode, ...args] = process.argv.slice(2)
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
try {
  if (mode === 'collect' && option('--out')) await collect(path.resolve(option('--out')))
  else if (mode === 'render' && option('--in')) render(path.resolve(option('--in')), option('--export') && path.resolve(option('--export')))
  else throw new Error('usage: release-docs.mjs collect --out <dir> | render --in <dir> [--export <dir>]')
} catch (error) {
  console.error(`release_docs: ${error.message}`)
  process.exitCode = 1
}
