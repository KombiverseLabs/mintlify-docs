// The customer changelog pages changelog/{stackkits,homelab,speechkit}.mdx: one entry per published stable release.
// scripts/release-docs.mjs collects the releases (`publishedReleases`, network) and renders them (`addReleases`, no network).
//
// A release body is written by its product's release job, mostly as a list of change subjects. What reads as customer
// text goes on the page, everything else stays on the linked GitHub release:
// - text that must never be public (credential shapes, tracker ids, internal hosts) stops the page of its product;
// - a change whose scope has no customer label, or whose words are about building kombify, is left out;
// - a release without any customer text gets no entry and is reported.
// An entry that is on the page is never touched: a curated text always wins.
//
// kombify Cloud is not here: its releases are private, and the collect job has no identity that reads them. Its page is
// written from the highlights of the release.

/** Older releases were left out of the pages by hand; the weekly run continues after the last curated entries. */
const SINCE = '2026-12-11'
const VERSION_TAG = /^v?(\d+\.\d+\.\d+)$/
const HIGHLIGHTS_END = /^Changelog entry: https:\/\/docs\.kombify\.io\/changelog\/\S*$/m
const CHANGES = /^(?:Added|Features|Changed|Performance Improvements|Fixed|Bug Fixes)$/

/** Scope of a change subject -> its label on the page; an empty label shows the change without one. */
export const CHANGELOGS = {
  stackkits: {
    repo: 'kombifyio/StackKits',
    scopes: {
      '': '', stackkits: '', stackkit: '', homelab: '', cli: '', access: 'Access', apps: 'Applications', backup: 'Backup', coolify: 'Coolify', dokploy: 'Dokploy',
      'home-assistant': 'Home Assistant', household: 'Household', identity: 'Sign-in', install: 'Installation', installer: 'Installation', lifecycle: 'Updates and repairs',
      marketplace: 'Marketplace', 'modern-homelab': 'Modern Homelab', 'own-app': 'Own applications', photos: 'Photos', reach: 'Access from anywhere', remove: 'Removal',
      runtipi: 'Runtipi', upgrade: 'Upgrades', vault: 'Vault', vpn: 'VPN',
    },
  },
  homelab: { repo: 'kombifyio/Homelab', scopes: { '': '', homelab: '' } },
  speechkit: {
    repo: 'kombifyio/SpeechKit',
    scopes: { '': '', speechkit: '', voice: 'Voice', box: 'Box', 'speechkit-android': 'Android', 'companion-desktop': 'Companion for Windows', a11y: 'Accessibility' },
  },
}

const PRIVATE = [
  ['a credential', /\b(?:gh[oprsu]_|github_pat_|dp\.[a-z]+\.|sk-|xox[a-z]-)[\w.-]{16,}|\bAKIA[0-9A-Z]{16}\b|\beyJ[\w-]{10,}\.[\w-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY/],
  ['a tracker id', /(?<![\w-])(?:platform|workbench|github)-(?!(?:arm|amd|x)\d+\b)(?=[a-z]*\d)[a-z0-9]{3,8}(?:\.\d+)*(?![\w-])/],
  ['a decision id', /\bD-\d{4}-\d{2}-\d{2}-\d{2}\b/],
  ['a private repository', /github\.com\/KombiverseLabs\b|\bKombiverseLabs\/\w/i],
  ['an internal host', /\b[\w-]+\.(?:onrender\.com|workers\.dev|pages\.dev|run\.app|internal)\b|\b(?!(?:www|docs|api|app|login|ai|studio|workbench|homelab|status|blog|assets|paperwork)\.)[\w-]+\.kombify\.io\b/i],
  ['a private address', /\b(?:10(?:\.\d{1,3}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|192\.168(?:\.\d{1,3}){2})\b/],
  ['a local path', /\b[A-Z]:[\\/]Users\b|\/(?:home\/runner|Users)\//],
]

// Words and shapes of building, testing and shipping kombify.
const ENGINEERING = [
  /\b(?:admission|admit(?:s|ted)?|allowlist|artifact|attest\w*|audit|authority|baseline|bundle|CAS|catalog|checkpoint|checks?|CI|commit(?:s|ted)?|compile[sd]?|contract|CUE|custody|delegat\w+|delivery|deploy\w*|digest|dispatch\w*|DPoP|drift|durable|endpoint|evidence|export|fail-closed|findings|fixture|gate[sd]?|Go|harness|idempotent|internal|journeys?|lanes?|ledger|legacy|lint\w*|manifest|migrations?|mirror|OIDC|origin|parity|pilot|pin(?:s|ned)?|pnpm|preflight|probe|producer|projection|proof|qualif\w+|receipts?|Render|repin|route|runner|scaffold|schema|seam|snapshot|SQL|staging|telemetry|tests?|toolchain|transaction|unit|upstream|warm\w*|wire[sd]?|workflow|workspace)\b/i,
  /\b\w+_\w+|\b(?!macOS\b|iOS\b)[a-z]+[A-Z]\w*|\b(?:[A-Z][a-z]+){3,}\b|\w\/\w|[#@{}=\\]/,
  /\b(?=[a-f]*\d)[0-9a-f]{7,40}\b|\b(?:ADR|AP|P|PB|RFC|GHSA|Phase|Tier)[- ]?\d/i,
  /\bbe released\b/i,
  /\(\s*[,/ ]*\)|\b(?:from|per|of|and|by|for|in|to|with)$/, // what the redaction of a private reference leaves behind
]
// A subject that orders a change in code ("bind observe sessions to …") says nothing about the product; one that adds
// something, or that states how the product behaves now, does.
const ORDER = /^(?:account|adopt|align|allow|authorize|bind|bound|bump|canonical|capture|carry|classify|clear|close|complete|consume|cut|declare|decouple|derive|drop|enforce|explain|expose|fail|feed|find|generalize|guard|guide|hand|harden|hold|ignore|implement|isolate|keep|let|link|lock|log|make|measure|meter|mid-stream|move|name|observe|pass|preserve|prove|publish|read|record|recover|refactor|refresh|regenerate|release|remove|rename|render|repair|report|resolve|restore|retire|retry|reuse|run|scope|select|serve|sign|skip|split|start|stop|store|strip|switch|sync|take|treat|tunnel|update|use|verify|wait)\b/i

const text = (value) => String(value ?? '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '')
const parts = (version) => version.split('.').map(Number)
const compare = (left, right) => left.date.localeCompare(right.date) ||
  parts(left.version).reduce((order, part, index) => order || part - parts(right.version)[index], 0)

/** The published stable releases of the product itself, as data for the render job. */
export function publishedReleases(releases) {
  return releases.flatMap(({ tag_name: tag, draft, prerelease, published_at: published, html_url: url, body }) => {
    const version = VERSION_TAG.exec(tag)?.[1]
    if (!version || draft || prerelease || !published || published.slice(0, 10) < SINCE) return []
    return [{ version, tag, date: published.slice(0, 10), url, body: text(body).replace(/^(?:Source commit:|\*\*Full Changelog\*\*:).*$/gm, '').trim() }]
  })
}

function change(line, scopes) {
  // Links to pull requests and commits close a subject; they are references, not text.
  const subject = line.replace(/\s*\(\[[^\]]*\]\([^)]*\)\)/g, '').trim()
  const [, scope = '', words] = /^(?:\*\*([^*]+):\*\*\s*)?(.*)$/.exec(subject)
  const names = scope.split(',').map((name) => name.trim())
  if (!names.every((name) => Object.hasOwn(scopes, name))) return
  if (!words || ORDER.test(words) || ENGINEERING.some((pattern) => pattern.test(words))) return
  const label = names.map((name) => scopes[name]).find(Boolean)
  const sentence = `${words}${/[.!?]$/.test(words) ? '' : '.'}`
  const first = /^kombify\b/.test(sentence) ? 'k' : sentence[0].toUpperCase()
  return { sentence: sentence.slice(1), line: label ? `- **${label}:** ${sentence}` : `- ${first}${sentence.slice(1)}` }
}

/** The customer text of one release body, without the changes the page already has. */
function customerText({ body, url, tag }, scopes, page) {
  const end = HIGHLIGHTS_END.exec(body)
  if (end) return body.slice(0, end.index).trim()
  const lead = []
  const changes = []
  const closing = []
  let heading = ''
  for (const paragraph of body.split(/\n{2,}/).filter(Boolean)) {
    const title = /^#{1,6} +(.*)/.exec(paragraph)?.[1].trim()
    if (title !== undefined) {
      heading = title
      if (/^Update from \d/.test(title)) closing.push(`- **${title}:** follow the [steps in the release notes](${url}).`)
    } else if (!heading) lead.push(paragraph.replaceAll('as described below', 'as described in the release notes'))
    else if (heading === 'Upgrading') closing.push(paragraph)
    else if (CHANGES.test(heading)) {
      for (const [, line] of paragraph.matchAll(/^[*-] +(.*)$/gm)) {
        const entry = change(line, scopes)
        if (entry && !page.includes(entry.sentence) && !changes.includes(entry.line)) changes.push(entry.line)
      }
    }
  }
  if (!changes.length && !lead.length && !closing.some((line) => line.startsWith('- '))) return ''
  const more = closing.some((line) => line.includes(url)) ? [] : [`All changes are in the [${tag} release notes](${url}).`]
  return [...lead, changes.join('\n'), ...closing, ...more].filter(Boolean).join('\n\n')
}

/** Markdown to MDX: braces and angle brackets are text, docs links are relative to the site. */
function mdx(markdown) {
  return markdown.split(/(```[\s\S]*?```|`[^`\n]*`)/).map((part, index) => index % 2 ? part : part
    .replaceAll('](https://docs.kombify.io/', '](/').replace(/\\[\s\S]|[{}]/g, (match) => (match.length === 2 ? match : `\\${match}`)).replace(/</g, '&lt;')).join('')
}

const BLOCK = /^\{\/\* release-notes:begin release (\S+) (\d{4}-\d{2}-\d{2}) \*\/\}\n[\s\S]*?^\{\/\* release-notes:end release \1 \*\/\}\n/gm

function insert(page, { version, date }, content) {
  const block = `{/* release-notes:begin release ${version} ${date} */}\n<Update label="v${version}" description="${date}" tags={["Stable"]}>\n\n${mdx(content)}\n\n</Update>\n{/* release-notes:end release ${version} */}\n`
  const blocks = [...page.matchAll(BLOCK)]
  if (!blocks.length) throw new Error('the changelog page has no release entry to continue from')
  const older = blocks.find((entry) => compare({ version: entry[1], date: entry[2] }, { version, date }) < 0)
  if (older) return `${page.slice(0, older.index)}${block}\n${page.slice(older.index)}`
  const last = blocks.at(-1).index + blocks.at(-1)[0].length
  return `${page.slice(0, last)}\n${block}${page.slice(last)}`
}

/** The page with an entry for every release it does not have; throws when a release body must not become public text. */
export function addReleases(source, product, releases) {
  const crlf = source.includes('\r\n')
  let page = source.replaceAll('\r\n', '\n')
  const skipped = []
  for (const release of [...releases].sort(compare)) { // oldest first: a change stands at the release that brought it
    if (page.includes(`<Update label="v${release.version}"`)) continue
    for (const [name, pattern] of PRIVATE)
      if (pattern.test(release.body)) throw new Error(`the release notes of ${release.tag} contain ${name}; correct the GitHub release`)
    const content = customerText(release, CHANGELOGS[product].scopes, page)
    if (content) page = insert(page, release, content)
    else skipped.push(release.tag)
  }
  return { page: crlf ? page.replaceAll('\n', '\r\n') : page, skipped }
}
